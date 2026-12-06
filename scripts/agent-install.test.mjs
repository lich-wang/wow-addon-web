// 本地助手与桌面客户端安装链路单元测试
// 运行：node --experimental-strip-types --test scripts/agent-install.test.mjs
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  agentInstallZip,
  resetAgentStateForTests,
  TAURI_JSON_IPC_BATCH_MAX_BYTES,
} from '../src/services/agentService.ts';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
  resetAgentStateForTests();
});

function makeBytes(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let state = (seed ^ 0x9e3779b9) >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    buf[i] = state & 0xff;
  }
  return buf;
}

async function buildSampleAddonZip(fileCount = 8, payloadSize = 5000) {
  const zip = new JSZip();
  const originalFiles = new Map();

  const tocMain = '## Interface: 11503\n## Version: v0.8.16\nCore.lua\n';
  const tocCamelot = '## Interface: 11503\n## Version: v0.8.16\nCore.lua\n';
  zip.file('OpenMap/OpenMap.toc', tocMain);
  originalFiles.set('OpenMap/OpenMap.toc', Buffer.from(tocMain, 'utf8'));

  // 故意把另一个 .toc 放在最前面，验证拆分后仍放在最后一批
  zip.file('OpenMap/OpenMap_Camelot.toc', tocCamelot);
  originalFiles.set('OpenMap/OpenMap_Camelot.toc', Buffer.from(tocCamelot, 'utf8'));

  for (let i = 0; i < fileCount; i++) {
    const name =
      i % 2 === 0
        ? `OpenMap/Media/Textures/tile_${i}.tga`
        : `OpenMap/中文目录/说明_${i}.dat`;
    const payload = makeBytes(payloadSize, i + 100);
    zip.file(name, payload, { compression: 'STORE' });
    originalFiles.set(name, payload);
  }

  const zipBytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  return { zipBytes, originalFiles };
}

async function extractEntriesInto(zipBytes, extractedMap, batchEntryNamesLog) {
  const parsed = await JSZip.loadAsync(zipBytes, { checkCRC32: true });
  const entryNames = Object.keys(parsed.files).filter((name) => !parsed.files[name].dir);
  batchEntryNamesLog.push(entryNames);
  for (const name of entryNames) {
    const content = Buffer.from(await parsed.file(name).async('uint8array'));
    extractedMap.set(name, content);
  }
  return entryNames.length;
}

function assertExtractedMatches(extracted, originalFiles) {
  assert.equal(extracted.size, originalFiles.size);
  for (const [name, expected] of originalFiles) {
    assert.ok(extracted.has(name), `缺少文件 ${name}`);
    assert.ok(extracted.get(name).equals(expected), `文件内容不一致: ${name}`);
  }
}

function assertTocsOnlyInFinalBatch(batchEntryNamesLog) {
  assert.ok(batchEntryNamesLog.length >= 2, '应当至少拆成 2 批');
  for (let i = 0; i < batchEntryNamesLog.length - 1; i++) {
    assert.ok(
      batchEntryNamesLog[i].every((name) => !name.toLowerCase().endsWith('.toc')),
      `非末尾批次不应包含 .toc: ${batchEntryNamesLog[i].join(', ')}`
    );
  }
  const last = batchEntryNamesLog[batchEntryNamesLog.length - 1];
  assert.ok(last.includes('OpenMap/OpenMap.toc'));
  assert.ok(last.includes('OpenMap/OpenMap_Camelot.toc'));
}

test('旧版桌面端直接走分批 Tauri JSON IPC（完全不经过 24642 端口）且 .toc 置于末批', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  const invokeCalls = [];
  let fetchCalled = false;

  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd, args) {
        invokeCalls.push(cmd);
        if (cmd === 'ping') {
          return {
            status: 'ok',
            version: '1.0.9',
            maxBodyBytes: 256 * 1024 * 1024,
            platform: 'windows',
            installations: [],
          };
        }
        if (cmd === 'install_zip') {
          assert.equal(args.addonsPath, 'C:\\Games\\WoW\\_forever_\\Interface\\AddOns');
          assert.ok(Array.isArray(args.zipBytes));
          const bytes = new Uint8Array(args.zipBytes);
          assert.ok(bytes.byteLength <= 14000, `单批 ${bytes.byteLength} 超出上限`);
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new TypeError('Failed to fetch');
  };

  const progressUpdates = [];
  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes,
    {
      maxBatchBytes: 14000,
      onBatchProgress: (current, total, batchBytes) => {
        progressUpdates.push({ current, total, batchBytes });
      },
    }
  );

  assert.equal(fetchCalled, false, '桌面端不应访问 127.0.0.1:24642');
  assert.equal(totalCount, originalFiles.size);
  assert.ok(invokeCalls.filter((c) => c === 'install_zip').length >= 3);
  assert.ok(progressUpdates.length >= 3);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('旧版桌面端使用默认参数更新超过 4 MiB 的大包时，自动按 <=4 MiB 拆批并全量走 IPC 成功', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(10, 600 * 1024);
  assert.ok(zipBytes.byteLength > TAURI_JSON_IPC_BATCH_MAX_BYTES);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  const batchSizes = [];
  let fetchCalled = false;

  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd, args) {
        if (cmd === 'ping') {
          return {
            status: 'ok',
            version: '1.0.9',
            maxBodyBytes: 256 * 1024 * 1024,
            platform: 'windows',
            installations: [],
          };
        }
        if (cmd === 'install_zip') {
          const bytes = new Uint8Array(args.zipBytes);
          batchSizes.push(bytes.byteLength);
          assert.ok(
            bytes.byteLength <= TAURI_JSON_IPC_BATCH_MAX_BYTES,
            `默认拆批大小 ${bytes.byteLength} 不应超过 4 MiB`
          );
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new TypeError('Failed to fetch');
  };

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes
  );

  assert.equal(fetchCalled, false);
  assert.ok(batchSizes.length >= 2);
  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('旧版 JSON IPC 遇到大于单批上限但小于硬上限的单文件时，独立隔离成单条目批次并告警；超过硬上限时直接拒绝', async () => {
  const zip = new JSZip();
  zip.file('Big/small.lua', 'print(1)\n');
  zip.file('Big/big_entry.bin', makeBytes(18000, 77), { compression: 'STORE' });
  zip.file('Big/Big.toc', '## Version: 1.0\n');
  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const invokedBatches = [];
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));

  try {
    globalThis.window = {
      __TAURI_INTERNALS__: {
        async invoke(cmd, args) {
          if (cmd === 'ping') {
            return {
              status: 'ok',
              version: '1.0.9',
              maxBodyBytes: 256 * 1024 * 1024,
              platform: 'windows',
              installations: [],
            };
          }
          if (cmd === 'install_zip') {
            const bytes = new Uint8Array(args.zipBytes);
            const parsed = await JSZip.loadAsync(bytes);
            const names = Object.keys(parsed.files).filter((n) => !parsed.files[n].dir);
            invokedBatches.push({ byteLength: bytes.byteLength, names });
            return { success: true, fileCount: names.length };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        },
      },
    };
    globalThis.fetch = async () => {
      throw new Error('should not call fetch');
    };

    const count = await agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', fullZip, {
      maxBatchBytes: 8000,
      maxSingleRequestBytes: 25000,
    });
    assert.equal(count, 3);
    const bigBatch = invokedBatches.find((b) => b.names.includes('Big/big_entry.bin'));
    assert.ok(bigBatch);
    assert.deepEqual(bigBatch.names, ['Big/big_entry.bin']);
    assert.ok(warnings.some((w) => w.includes('Big/big_entry.bin')));

    await assert.rejects(
      () =>
        agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', fullZip, {
          maxBatchBytes: 8000,
          maxSingleRequestBytes: 10000,
        }),
      /Big\/big_entry\.bin.*单次请求上限/
    );
  } finally {
    console.warn = origWarn;
  }
});

test('新版桌面端 (supportsRawInstallZip) 直接通过二进制 Raw IPC 安装中文路径且完全不走 24642 端口', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const chinesePath = 'C:\\Users\\玩家\\games\\网络游戏\\World of Warcraft\\_forever_\\Interface\\AddOns';
  const extracted = new Map();
  const batchEntryNamesLog = [];
  let fetchCalled = false;
  let rawCalls = 0;

  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd, args, options) {
        if (cmd === 'ping') {
          return {
            status: 'ok',
            version: '1.0.10',
            maxBodyBytes: 256 * 1024 * 1024,
            supportsRawInstallZip: true,
            platform: 'windows',
            installations: [],
          };
        }
        if (cmd === 'install_zip_raw') {
          rawCalls++;
          assert.ok(args instanceof Uint8Array, 'Raw IPC 载荷应为 Uint8Array');
          assert.ok(options?.headers?.['x-addons-path-encoded']);
          const decodedPath = decodeURIComponent(options.headers['x-addons-path-encoded']);
          assert.equal(decodedPath, chinesePath);
          const count = await extractEntriesInto(args, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error('should not call fetch');
  };

  const totalCount = await agentInstallZip(chinesePath, zipBytes, { maxBatchBytes: 14000 });

  assert.equal(fetchCalled, false);
  assert.ok(rawCalls >= 3);
  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('纯浏览器环境连接本地助手时按批次上传且 .toc 置于末批', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  delete globalThis.window;

  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/ping')) {
      return new Response(
        JSON.stringify({
          status: 'ok',
          version: '1.0.9',
          maxBodyBytes: 256 * 1024 * 1024,
          platform: 'windows',
          installations: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (String(url).includes('/api/install-zip?path=') && init?.method === 'POST') {
      const bytes = new Uint8Array(await init.body.arrayBuffer());
      const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
      return new Response(JSON.stringify({ success: true, fileCount: count }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes,
    { maxBatchBytes: 14000 }
  );

  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('纯浏览器环境收到本地助手 HTTP 500 业务错误时直接透传错误信息', async () => {
  const { zipBytes } = await buildSampleAddonZip(2, 1000);
  delete globalThis.window;

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/install-zip?path=')) {
      return new Response(JSON.stringify({ error: 'Extract error: disk full' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  await assert.rejects(
    () => agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipBytes),
    /Extract error: disk full/
  );
});

test('纯浏览器环境在本地助手不可达时保留原有连接失败提示', async () => {
  const { zipBytes } = await buildSampleAddonZip(2, 1000);
  delete globalThis.window;

  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };

  await assert.rejects(
    () => agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipBytes),
    /无法连接到本地助手 \(127\.0\.0\.1:24642\)/
  );
});
