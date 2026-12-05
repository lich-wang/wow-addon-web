// 本地助手与桌面客户端安装回退链路单元测试
// 运行：node --experimental-strip-types --test scripts/agent-install.test.mjs
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  agentInstallZip,
  resetAgentStateForTests,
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

test('旧版桌面端在本地 bridge 不可达时自动分批回退到 Tauri JSON IPC 且 .toc 置于末批', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  const invokeCalls = [];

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

  assert.equal(totalCount, originalFiles.size);
  assert.ok(invokeCalls.filter((c) => c === 'install_zip').length >= 3);
  assert.ok(progressUpdates.length >= 3);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('旧版桌面端 ping 成功但 POST /api/install-zip 被 PNA 预检拦截时，第 0 批直接回退 Tauri IPC', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  let postAttempts = 0;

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
          assert.ok(bytes.byteLength <= 14000);
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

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
    if (String(url).includes('/api/install-zip') && init?.method === 'POST') {
      postAttempts++;
      throw new TypeError('Failed to fetch');
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes,
    { maxBatchBytes: 14000 }
  );

  assert.equal(postAttempts, 1);
  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('旧版桌面端在 HTTP 分批上传中途断连时，剩余批次自动无缝切换至 Tauri IPC 完成安装', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  let httpInstallCount = 0;
  let ipcInstallCount = 0;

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
          ipcInstallCount++;
          const bytes = new Uint8Array(args.zipBytes);
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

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
    if (String(url).includes('/api/install-zip') && init?.method === 'POST') {
      httpInstallCount++;
      if (httpInstallCount === 1) {
        const bytes = new Uint8Array(await init.body.arrayBuffer());
        const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
        return new Response(JSON.stringify({ success: true, fileCount: count }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new TypeError('Failed to fetch');
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes,
    { maxBatchBytes: 14000 }
  );

  assert.equal(httpInstallCount, 2, '第 1 批成功，第 2 批断连后不应继续打 HTTP');
  assert.ok(ipcInstallCount >= 2, '剩余批次应当全部通过 Tauri IPC 完成');
  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('桌面端收到本地 bridge 返回的 HTTP 500 业务错误时直接报错，不重复触发 IPC', async () => {
  const { zipBytes } = await buildSampleAddonZip(4, 3000);
  let ipcInstallCalled = false;

  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd) {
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
          ipcInstallCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  globalThis.fetch = async (url) => {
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
    if (String(url).includes('/api/install-zip')) {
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
  assert.equal(ipcInstallCalled, false);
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
