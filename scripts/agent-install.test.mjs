// 本地助手与桌面客户端安装链路单元测试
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
  const EXPECTED_LEGACY_JSON_BATCH_MAX_BYTES = 4 * 1024 * 1024;
  const { zipBytes, originalFiles } = await buildSampleAddonZip(10, 600 * 1024);
  assert.ok(zipBytes.byteLength > EXPECTED_LEGACY_JSON_BATCH_MAX_BYTES);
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
            bytes.byteLength <= EXPECTED_LEGACY_JSON_BATCH_MAX_BYTES,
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

    const invokedCountBeforeReject = invokedBatches.length;
    await assert.rejects(
      () =>
        agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', fullZip, {
          maxBatchBytes: 8000,
          maxSingleRequestBytes: 10000,
        }),
      /Big\/big_entry\.bin.*单次请求上限/
    );
    assert.equal(
      invokedBatches.length,
      invokedCountBeforeReject,
      '超过单次请求硬上限时不应发送任何新批次'
    );
  } finally {
    console.warn = origWarn;
  }
});

test('新版桌面端 (supportsRawInstallZip) 探测确认支持 Raw IPC 后直接通过二进制 Raw IPC 安装中文路径且不走 24642 端口', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const chinesePath = 'C:\\Users\\玩家\\games\\网络游戏\\World of Warcraft\\_forever_\\Interface\\AddOns';
  const extracted = new Map();
  const batchEntryNamesLog = [];
  const seenBatchIds = new Set();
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
        if (cmd === 'probe_raw_ipc') {
          assert.ok(args instanceof Uint8Array);
          return true;
        }
        if (cmd === 'install_zip_raw') {
          rawCalls++;
          assert.ok(args instanceof Uint8Array, 'Raw IPC 载荷应为 Uint8Array');
          assert.ok(options?.headers?.['x-addons-path-encoded']);
          const batchId = options?.headers?.['x-install-batch-id'];
          assert.equal(typeof batchId, 'string');
          assert.ok(batchId.length > 0 && !seenBatchIds.has(batchId), '每批应携带唯一 x-install-batch-id');
          seenBatchIds.add(batchId);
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

test('新版桌面端若被 WebView 降级为 postMessage（probe_raw_ipc 返回 false），自动转入 <=4 MiB 分批 JSON IPC 且不走 HTTP', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(8, 5000);
  const extracted = new Map();
  const batchEntryNamesLog = [];
  let rawCalls = 0;
  let jsonCalls = 0;
  let fetchCalled = false;

  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd, args) {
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
        if (cmd === 'probe_raw_ipc') {
          return false;
        }
        if (cmd === 'install_zip_raw') {
          rawCalls++;
          throw new Error('should not call install_zip_raw when raw transport degraded');
        }
        if (cmd === 'install_zip') {
          jsonCalls++;
          const bytes = new Uint8Array(args.zipBytes);
          assert.ok(bytes.byteLength <= 14000);
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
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

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    zipBytes,
    { maxBatchBytes: 14000 }
  );

  assert.equal(fetchCalled, false);
  assert.equal(rawCalls, 0);
  assert.ok(jsonCalls >= 3);
  assert.equal(totalCount, originalFiles.size);
  assertTocsOnlyInFinalBatch(batchEntryNamesLog);
  assertExtractedMatches(extracted, originalFiles);
});

test('旧版 JSON IPC 遇到无法拆分的 ZIP64 多条目整包时，在发送前直接拒绝，绝不绕过上限', async () => {
  const { zipBytes } = await buildSampleAddonZip(6, 5000);
  // 伪造 ZIP64 EOCD totalEntries = 0xffff，触发 planZipBatches 返回 null
  const zip64Bytes = new Uint8Array(zipBytes);
  const view = new DataView(zip64Bytes.buffer);
  view.setUint16(zip64Bytes.byteLength - 12, 0xffff, true);

  let installZipCalled = false;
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
          installZipCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zip64Bytes, {
        maxBatchBytes: 14000,
      }),
    /无法按.*上限拆分/
  );
  assert.equal(installZipCalled, false, '无法拆分的超限 ZIP64 包不应调用 install_zip');

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zip64Bytes, {
        maxBatchBytes: 100000,
        maxSingleRequestBytes: 10000,
      }),
    /无法按.*上限拆分/
  );
  assert.equal(
    installZipCalled,
    false,
    'maxSingleRequestBytes 小于 maxBatchBytes 时，无法拆分的超限 ZIP64 包也不应绕过 hardLimit 调用 install_zip'
  );

  // 多个 .toc 组合超过单批上限时不再中止安装，而是切成多个尾部批次（见下方独立用例）
});

test('旧版 JSON IPC 遇到多个 .toc 合计超过单批上限时，切成多个尾部批次安装成功（Questie 回归）', async () => {
  // 复现 Questie 真实包形态：QuestieDB_Forever.toc / QuestieDB_Camelot.toc 各约 7.7 MiB，
  // 合计 15.4 MiB，远超旧版 JSON IPC 的 4 MiB；此前会抛「所有 .toc 文件总计约 15.4 MB，
  // 超过单批上限（4.0 MB），无法放入同一末批，已中止安装」导致更新失败。
  const multiTocZip = new JSZip();
  const originalFiles = new Map();
  const tocPayloads = [
    ['BigToc/A.toc', 3000, 'A'],
    ['BigToc/B.toc', 3000, 'B'],
  ];
  multiTocZip.file('BigToc/a.bin', makeBytes(1000, 5), { compression: 'STORE' });
  originalFiles.set('BigToc/a.bin', makeBytes(1000, 5));
  for (const [name, size, ch] of tocPayloads) {
    const content = '## Version: 1.0\n' + ch.repeat(size);
    multiTocZip.file(name, content, { compression: 'STORE' });
    originalFiles.set(name, Buffer.from(content, 'utf8'));
  }
  const multiTocBytes = await multiTocZip.generateAsync({
    type: 'uint8array',
    compression: 'STORE',
  });

  const extracted = new Map();
  const batchEntryNamesLog = [];
  let installZipCalls = 0;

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
          installZipCalls += 1;
          const bytes = new Uint8Array(args.zipBytes);
          assert.ok(bytes.byteLength <= 4500, `单批 ${bytes.byteLength} 超出 4500 B 上限`);
          const count = await extractEntriesInto(bytes, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  const totalCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    multiTocBytes,
    { maxBatchBytes: 4500, maxSingleRequestBytes: 10000 }
  );

  assert.ok(installZipCalls >= 2, '超限的 .toc 组应拆成多批发送，而不是直接中止');
  assert.equal(totalCount, originalFiles.size);
  assertExtractedMatches(extracted, originalFiles);

  // 数据文件批次必须先于任何 .toc 批次
  const firstTocBatch = batchEntryNamesLog.findIndex((names) =>
    names.some((n) => n.toLowerCase().endsWith('.toc'))
  );
  assert.ok(firstTocBatch > 0);
  for (let i = 0; i < firstTocBatch; i++) {
    assert.ok(
      batchEntryNamesLog[i].every((n) => !n.toLowerCase().endsWith('.toc')),
      `第 ${i + 1} 批不应包含 .toc`
    );
  }
});

test('新版桌面端 Raw IPC 遇到无法拆分的超限 ZIP64 整包时，在发送前直接拒绝', async () => {
  const { zipBytes } = await buildSampleAddonZip(6, 5000);
  const zip64Bytes = new Uint8Array(zipBytes);
  const view = new DataView(zip64Bytes.buffer);
  view.setUint16(zip64Bytes.byteLength - 12, 0xffff, true);

  let rawCalled = false;
  let rawCallCount = 0;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd) {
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
        if (cmd === 'probe_raw_ipc') {
          return true;
        }
        if (cmd === 'install_zip_raw') {
          rawCalled = true;
          rawCallCount++;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zip64Bytes, {
        maxBatchBytes: 100000,
        maxSingleRequestBytes: 10000,
      }),
    /单次请求硬上限/
  );
  assert.equal(rawCalled, false, '超过 hardLimit 且无法拆分的 ZIP64 包不应调用 install_zip_raw');

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zip64Bytes, {
        maxBatchBytes: 14000,
        maxSingleRequestBytes: 100000,
      }),
    /显式配置的批次上限/
  );
  assert.equal(
    rawCalled,
    false,
    '超过显式 maxBatchBytes 且无法拆分的 ZIP64 包不应绕过批次上限调用 install_zip_raw'
  );

  // 例外 1：已确认不可再拆分的合法单条目 ZIP，即使超过显式 maxBatchBytes 但在 hardLimit 内仍允许发送
  const singleEntryZip = new JSZip();
  singleEntryZip.file('only_big.bin', makeBytes(18000, 88), { compression: 'STORE' });
  const singleEntryBytes = await singleEntryZip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  const singleCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    singleEntryBytes,
    {
      maxBatchBytes: 8000,
      maxSingleRequestBytes: 30000,
    }
  );
  assert.equal(singleCount, 1);
  assert.equal(rawCalled, true, '合法单条目例外应允许通过 install_zip_raw 发送');

  // 例外 2：未显式指定 maxBatchBytes 时，超过默认 96 MiB 拆批目标但 <= hardLimit 的无法规划 ZIP64 包仍允许整包直传一次
  const overDefaultZip64 = new Uint8Array(96 * 1024 * 1024 + 22);
  const overView = new DataView(overDefaultZip64.buffer);
  const eocdPos = overDefaultZip64.byteLength - 22;
  overView.setUint32(eocdPos, 0x06054b50, true);
  overView.setUint16(eocdPos + 10, 0xffff, true);

  rawCallCount = 0;
  const zip64DefaultCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    overDefaultZip64,
    {
      maxSingleRequestBytes: 128 * 1024 * 1024,
    }
  );
  assert.equal(zip64DefaultCount, 1);
  assert.equal(rawCallCount, 1, '超过默认 96 MiB 拆批目标、无法规划但 <= hardLimit 时应通过 install_zip_raw 单次发送');
});

test('旧版 JSON IPC 遇到后续批次含加密条目的 ZIP 时，在发送首批前直接拒绝，绝不覆盖本地文件', async () => {
  const { zipBytes } = await buildSampleAddonZip(4, 3000);
  const encryptedZip = new Uint8Array(zipBytes);
  const view = new DataView(encryptedZip.buffer);
  const eocdPos = encryptedZip.byteLength - 22;
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const cdTarget = (() => {
    const decoder = new TextDecoder();
    for (let cursor = cdOffset; view.getUint32(cursor, true) === 0x02014b50; ) {
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const name = decoder.decode(encryptedZip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'OpenMap/Media/Textures/tile_2.tga') return cursor;
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error('未找到 OpenMap/Media/Textures/tile_2.tga 的中央目录记录');
  })();
  view.setUint16(cdTarget + 8, view.getUint16(cdTarget + 8, true) | 0x0001, true);

  let installZipCalled = false;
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
          installZipCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', encryptedZip, {
        maxBatchBytes: 6000,
      }),
    /加密条目/
  );
  assert.equal(installZipCalled, false, '发现加密条目时不应发出任何 install_zip 批次');
});

test('新版桌面端 Raw IPC 在规划生成唯一批次时发送重建后的批次而非带归档注释的原包', async () => {
  const zip = new JSZip();
  zip.file('Small/a.lua', 'print(1)\n', { compression: 'STORE' });
  zip.file('Small/Small.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const largeCommentZip = await zip.generateAsync({
    type: 'uint8array',
    compression: 'STORE',
    comment: 'C'.repeat(10000),
  });
  assert.ok(largeCommentZip.byteLength > 10000);

  const rawPayloads = [];
  const extracted = new Map();
  const batchEntryNamesLog = [];
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd, args) {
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
        if (cmd === 'probe_raw_ipc') {
          return true;
        }
        if (cmd === 'install_zip_raw') {
          rawPayloads.push(args.byteLength);
          const count = await extractEntriesInto(args, extracted, batchEntryNamesLog);
          return { success: true, fileCount: count };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  const count1 = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    largeCommentZip,
    { maxBatchBytes: 6000, maxSingleRequestBytes: 32000 }
  );
  assert.equal(count1, 2);
  assert.equal(rawPayloads.length, 1);
  assert.ok(rawPayloads[0] <= 6000, `应发送重建后 <= 6000 B 的单批，实际为 ${rawPayloads[0]} B`);
  assert.deepEqual([...extracted.keys()].sort(), ['Small/Small.toc', 'Small/a.lua']);

  extracted.clear();
  const count2 = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    largeCommentZip,
    { maxBatchBytes: 6000, maxSingleRequestBytes: 6000 }
  );
  assert.equal(count2, 2);
  assert.equal(rawPayloads.length, 2);
  assert.ok(rawPayloads[1] <= 6000, `应按重建后大小校验 hardLimit 并成功发送，实际为 ${rawPayloads[1]} B`);
});

test('多批次安装遇后续批次含不安全路径（Zip Slip）时，旧版 JSON IPC 与新版 Raw IPC 均零调用并直接拒绝', async () => {
  const z = new JSZip();
  z.file('Addon/part0.bin', makeBytes(4500, 11), { compression: 'STORE' });
  z.file('Addon/part1.bin', makeBytes(4500, 22), { compression: 'STORE' });
  z.file('../escape.bin', makeBytes(3000, 33), { compression: 'STORE' });
  z.file('Addon/Addon.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const evilZip = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 1) 旧版 JSON IPC (install_zip)
  let jsonCalled = false;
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
          jsonCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', evilZip, {
        maxBatchBytes: 6000,
      }),
    /不安全的相对路径/
  );
  assert.equal(jsonCalled, false, 'JSON IPC 不应在发现不安全路径后调用 install_zip');

  // 2) 新版 Raw IPC (install_zip_raw)
  resetAgentStateForTests();
  let rawCalled = false;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(cmd) {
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
        if (cmd === 'probe_raw_ipc') {
          return true;
        }
        if (cmd === 'install_zip_raw') {
          rawCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', evilZip, {
        maxBatchBytes: 6000,
      }),
    /不安全的相对路径/
  );
  assert.equal(rawCalled, false, 'Raw IPC 不应在发现不安全路径后调用 install_zip_raw');
});

function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildUnicodePathTlv(
  rawBytes,
  unicodeText,
  { headerId = 0x7075, version = 1, corruptCrc = false } = {}
) {
  const unicodeBytes = new TextEncoder().encode(unicodeText);
  const tlv = new Uint8Array(9 + unicodeBytes.byteLength);
  const tlvView = new DataView(tlv.buffer);
  tlvView.setUint16(0, headerId, true);
  tlvView.setUint16(2, 5 + unicodeBytes.byteLength, true);
  tlv[4] = version;
  const crc = crc32Bytes(rawBytes) ^ (corruptCrc ? 1 : 0);
  tlvView.setUint32(5, crc >>> 0, true);
  tlv.set(unicodeBytes, 9);
  return tlv;
}

function injectCdUnicodePaths(rawZipBytes, targetEntryName, specs) {
  const view = new DataView(rawZipBytes.buffer, rawZipBytes.byteOffset, rawZipBytes.byteLength);
  const eocdPos = rawZipBytes.byteLength - 22;
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const decoder = new TextDecoder('utf-8');

  const cdParts = [];
  let cursor = cdOffset;
  let injected = false;
  for (let i = 0; i < totalEntries; i++) {
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const entrySize = 46 + nameLen + extraLen + commentLen;
    const nameBytes = rawZipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const commentBytes = rawZipBytes.subarray(cursor + 46 + nameLen + extraLen, cursor + entrySize);
    if (decoder.decode(nameBytes) === targetEntryName) {
      const rawComment = specs.rawCommentOverride ?? commentBytes;
      const flagsMaskAnd = specs.flagsMaskAnd ?? 0xffff;
      const tlvs = specs.map((spec) => {
        if (spec.rawTlv) return spec.rawTlv;
        const crcInput = spec.headerId === 0x6375 ? rawComment : nameBytes;
        return buildUnicodePathTlv(crcInput, spec.unicodePath, spec);
      });
      const addedLen = tlvs.reduce((s, t) => s + t.byteLength, 0);
      const newEntry = new Uint8Array(46 + nameLen + extraLen + addedLen + rawComment.byteLength);
      newEntry.set(rawZipBytes.subarray(cursor, cursor + 46 + nameLen + extraLen), 0);
      let tlvPos = 46 + nameLen + extraLen;
      for (const tlv of tlvs) {
        newEntry.set(tlv, tlvPos);
        tlvPos += tlv.byteLength;
      }
      newEntry.set(rawComment, tlvPos);
      const ev = new DataView(newEntry.buffer);
      ev.setUint16(8, ev.getUint16(8, true) & flagsMaskAnd, true);
      ev.setUint16(30, extraLen + addedLen, true);
      ev.setUint16(32, rawComment.byteLength, true);
      cdParts.push(newEntry);
      injected = true;
    } else {
      cdParts.push(rawZipBytes.subarray(cursor, cursor + entrySize));
    }
    cursor += entrySize;
  }
  assert.equal(injected, true);
  const newCdLen = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(cdOffset + newCdLen + 22);
  out.set(rawZipBytes.subarray(0, cdOffset), 0);
  let pos = cdOffset;
  for (const part of cdParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  out.set(rawZipBytes.subarray(eocdPos), pos);
  new DataView(out.buffer).setUint32(pos + 12, newCdLen, true);
  return out;
}

test('后续批次原始名合法但 Info-ZIP 0x7075 扩展字段异常或含逃逸路径时，JSON IPC 与 Raw IPC 均零调用拒绝', async () => {
  const z = new JSZip();
  z.file('Addon/part0.bin', makeBytes(4500, 11), { compression: 'STORE' });
  z.file('Addon/part1.bin', makeBytes(4500, 22), { compression: 'STORE' });
  z.file('Addon/safe_later.bin', makeBytes(3000, 33), { compression: 'STORE' });
  z.file('Addon/Addon.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const baseZip = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const malformedCases = [
    {
      label: '单个有效 0x7075 逃逸',
      specs: [{ unicodePath: '../escape.bin' }],
      pattern: /不安全的相对路径/,
    },
    {
      label: 'version=2 的 0x7075 逃逸',
      specs: [{ unicodePath: '../escape.bin', version: 2 }],
      pattern: /0x7075.*版本/,
    },
    {
      label: '重复 0x7075 字段',
      specs: [{ unicodePath: 'Addon/ok_first.lua' }, { unicodePath: 'Addon/ok_second.lua' }],
      pattern: /0x7075.*重复/,
    },
    {
      label: 'CRC 不匹配的 0x7075',
      specs: [{ unicodePath: '../escape.bin', corruptCrc: true }],
      pattern: /0x7075.*CRC/,
    },
    {
      label: 'CRC 不匹配的 0x6375',
      specs: [{ headerId: 0x6375, unicodePath: '中文备注', corruptCrc: true }],
      pattern: /0x6375.*CRC/,
    },
    {
      label: '关闭 UTF-8 位且非 ASCII CP437 注释按原始字节计算 CRC 的 0x6375',
      specs: Object.assign(
        [{ headerId: 0x6375, unicodePath: 'CP437备注' }],
        { rawCommentOverride: new Uint8Array([0x82]), flagsMaskAnd: ~0x0800 }
      ),
      pattern: /0x6375.*CRC/,
    },
    {
      label: '长度与标志不匹配的 0x5455 扩展时间戳',
      specs: [
        {
          rawTlv: new Uint8Array([
            0x55, 0x54, 0x09, 0x00, 0x01,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
          ]),
        },
      ],
      pattern: /0x5455/,
    },
    {
      label: '长度异常的 0x000a NTFS 扩展字段',
      specs: [
        {
          rawTlv: new Uint8Array([
            0x0a, 0x00, 0x04, 0x00,
            0x00, 0x00, 0x00, 0x00,
          ]),
        },
      ],
      pattern: /0x000a/,
    },
  ];

  for (const c of malformedCases) {
    const zipPayload = injectCdUnicodePaths(baseZip, 'Addon/safe_later.bin', c.specs);

    resetAgentStateForTests();
    let jsonCalled = false;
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
            jsonCalled = true;
            return { success: true, fileCount: 1 };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        },
      },
    };

    await assert.rejects(
      () =>
        agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipPayload, {
          maxBatchBytes: 6000,
        }),
      c.pattern,
      `JSON IPC [${c.label}] 应拒绝`
    );
    assert.equal(jsonCalled, false, `JSON IPC [${c.label}] 不应调用 install_zip`);

    resetAgentStateForTests();
    let rawCalled = false;
    globalThis.window = {
      __TAURI_INTERNALS__: {
        async invoke(cmd) {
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
          if (cmd === 'probe_raw_ipc') {
            return true;
          }
          if (cmd === 'install_zip_raw') {
            rawCalled = true;
            return { success: true, fileCount: 1 };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        },
      },
    };

    await assert.rejects(
      () =>
        agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipPayload, {
          maxBatchBytes: 6000,
        }),
      c.pattern,
      `Raw IPC [${c.label}] 应拒绝`
    );
    assert.equal(rawCalled, false, `Raw IPC [${c.label}] 不应调用 install_zip_raw`);
  }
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

function buildLargeSingleStoreZip(entryName, dataSize) {
  const nameBytes = new TextEncoder().encode(entryName);
  const lfhSize = 30 + nameBytes.byteLength;
  const cdOffset = lfhSize + dataSize;
  const cdSize = 46 + nameBytes.byteLength;
  const eocdOffset = cdOffset + cdSize;
  const buf = new Uint8Array(eocdOffset + 22);
  const view = new DataView(buf.buffer);

  // Local File Header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint32(18, dataSize, true);
  view.setUint32(22, dataSize, true);
  view.setUint16(26, nameBytes.byteLength, true);
  buf.set(nameBytes, 30);

  // Central Directory Header
  view.setUint32(cdOffset, 0x02014b50, true);
  view.setUint16(cdOffset + 4, 20, true);
  view.setUint16(cdOffset + 6, 20, true);
  view.setUint32(cdOffset + 20, dataSize, true);
  view.setUint32(cdOffset + 24, dataSize, true);
  view.setUint16(cdOffset + 28, nameBytes.byteLength, true);
  buf.set(nameBytes, cdOffset + 46);

  // EOCD
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 8, 1, true);
  view.setUint16(eocdOffset + 10, 1, true);
  view.setUint32(eocdOffset + 12, cdSize, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);
  return buf;
}

test('旧版 JSON IPC 传入 NaN、0 或负的 maxSingleRequestBytes 时不取消 32 MiB 硬上限，超限包零调用拒绝', async () => {
  const over32MibZip = buildLargeSingleStoreZip('Big/only_big.bin', 33 * 1024 * 1024);

  for (const invalidLimit of [Number.NaN, 0, -1024]) {
    resetAgentStateForTests();
    let installZipCalled = false;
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
            installZipCalled = true;
            return { success: true, fileCount: 1 };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        },
      },
    };

    await assert.rejects(
      () =>
        agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', over32MibZip, {
          maxSingleRequestBytes: invalidLimit,
        }),
      /单次请求上限/,
      `invalidLimit=${String(invalidLimit)} 不应取消 32 MiB 硬上限`
    );
    assert.equal(installZipCalled, false, `invalidLimit=${String(invalidLimit)} 不应调用 install_zip`);
  }
});

function buildRawStoreZipForAgentTests(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32Bytes(dataBuf);
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    localParts.push(lfh, dataBuf);
    cdParts.push(cdh);
    offset += lfh.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

test('probe_raw_ipc 通过后若 install_zip_raw 运行时降级为 postMessage，不序列化大包数字数组且安全回退 4 MiB 分批与去重重试', async () => {
  const { zipBytes, originalFiles } = await buildSampleAddonZip(4, 1500 * 1024); // ~6 MiB > 4 MiB

  // 1) 运行时自定义协议失败并降级到 postMessage（原批次尚未写入，返回 RAW_IPC_DEGRADED）
  resetAgentStateForTests();
  const serializedLengths = [];
  const extracted = new Map();
  const jsonBatchSizes = [];
  let rawInstallCalls = 0;

  // 按 Tauri 2.12.5 `process-ipc-message-fn.js` 行为模拟 postMessage 路径的 JSON.stringify 逻辑
  const simulateTauriPostMessageJson = (payload) =>
    JSON.stringify({ payload }, (_k, val) => (val instanceof Uint8Array ? Array.from(val) : val));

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
        if (cmd === 'probe_raw_ipc') {
          return true;
        }
        if (cmd === 'install_zip_raw') {
          rawInstallCalls++;
          assert.ok(options?.headers?.['x-install-batch-id']);
          const jsonText = simulateTauriPostMessageJson(args);
          serializedLengths.push(jsonText.length);
          const parsed = JSON.parse(jsonText);
          assert.deepEqual(parsed.payload, { __rawIpcDegraded: true });
          throw 'RAW_IPC_DEGRADED: Raw IPC 通道已降级为 postMessage，已阻止大包整包 JSON 序列化';
        }
        if (cmd === 'install_zip') {
          const batchBytes = Uint8Array.from(args.zipBytes);
          jsonBatchSizes.push(batchBytes.byteLength);
          assert.ok(batchBytes.byteLength <= 4 * 1024 * 1024);
          return { success: true, fileCount: await extractEntriesInto(batchBytes, extracted, []) };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  const count = await agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipBytes);
  assert.equal(rawInstallCalls, 1);
  assert.ok(serializedLengths[0] < 512, `postMessage 降级载荷不应展开为数字数组，实际 ${serializedLengths[0]} B`);
  assert.ok(jsonBatchSizes.length >= 2);
  assert.equal(count, originalFiles.size);
  for (const [name, expected] of originalFiles) {
    assert.ok(Buffer.from(extracted.get(name)).equals(expected));
  }

  // 2) 若原请求已在后端完成解压（仅响应丢失），postMessage 携带同一 x-install-batch-id 命中去重缓存后零二次写入与零 install_zip 重试直接成功
  resetAgentStateForTests();
  let jsonFallbackCalls = 0;
  let backendWriteCount = 0;
  const completedBatches = new Map();
  const seenBatchIds = [];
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
        if (cmd === 'probe_raw_ipc') return true;
        if (cmd === 'install_zip_raw') {
          const batchId = options?.headers?.['x-install-batch-id'];
          seenBatchIds.push(batchId);
          // 模拟首次自定义协议写入成功但响应丢失，随后同一批次 ID 触发 postMessage 哨兵重发
          if (!completedBatches.has(batchId)) {
            backendWriteCount++;
            completedBatches.set(batchId, originalFiles.size);
          }
          const parsed = JSON.parse(simulateTauriPostMessageJson(args));
          assert.deepEqual(parsed.payload, { __rawIpcDegraded: true });
          if (completedBatches.has(batchId)) {
            return { success: true, fileCount: completedBatches.get(batchId) };
          }
          throw 'RAW_IPC_DEGRADED';
        }
        if (cmd === 'install_zip') {
          jsonFallbackCalls++;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };
  const dedupCount = await agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', zipBytes);
  assert.equal(dedupCount, originalFiles.size);
  assert.equal(backendWriteCount, 1);
  assert.equal(jsonFallbackCalls, 0);
  assert.ok(seenBatchIds[0]);
});

test('旧版 JSON IPC 遇到超过 4 MiB 且含重复冲突路径的 ZIP 时，在发送首批前直接拒绝', async () => {
  const dupConflictZip = buildRawStoreZipForAgentTests([
    { name: 'Addon/Core.lua', data: makeBytes(2 * 1024 * 1024, 1) },
    { name: 'Addon/./Core.lua', data: makeBytes(2 * 1024 * 1024, 2) },
    { name: 'Addon/Core.lua', data: makeBytes(1 * 1024 * 1024, 3) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  assert.ok(dupConflictZip.byteLength > 4 * 1024 * 1024);

  let installZipCalled = false;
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
          installZipCalled = true;
          return { success: true, fileCount: 1 };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    },
  };

  await assert.rejects(
    () => agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', dupConflictZip),
    /无法按 4\.0 MB 上限拆分为旧版桌面端兼容小包/
  );
  assert.equal(installZipCalled, false);
});

test('纯浏览器环境遇到不可拆分（如重复路径）的大包时，超限则 POST 前拒绝，未超单请求上限时直接整包上传', async () => {
  const dupZip = buildRawStoreZipForAgentTests([
    { name: 'Addon/Core.lua', data: makeBytes(2200, 1) },
    { name: 'Addon/./Core.lua', data: makeBytes(2200, 2) },
    { name: 'Addon/Core.lua', data: makeBytes(2200, 3) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  assert.ok(dupZip.byteLength > 6000);

  let uploadCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/install-zip')) {
      uploadCalls++;
      return {
        ok: true,
        status: 200,
        async json() {
          return { success: true, fileCount: 4, uploadedSize: init.body.size };
        },
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  // 1) 原包超过单请求上限 3000 B 且 planZipBatches 返回 null：必须在 POST 前直接拒绝
  await assert.rejects(
    () =>
      agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', dupZip, {
        maxBatchBytes: 2500,
        maxSingleRequestBytes: 3000,
      }),
    /单次请求上限/
  );
  assert.equal(uploadCalls, 0);

  // 2) 原包虽大于 maxBatchBytes (2500 B)，但仍在 maxSingleRequestBytes (20000 B) 内：允许直接整包上传一次
  const okCount = await agentInstallZip('C:\\Games\\WoW\\_forever_\\Interface\\AddOns', dupZip, {
    maxBatchBytes: 2500,
    maxSingleRequestBytes: 20000,
  });
  assert.equal(okCount, 4);
  assert.equal(uploadCalls, 1);

  // 3) 带有 10,000 B 归档注释的小 ZIP 在 maxBatchBytes/maxSingleRequestBytes 均为 6000 B 时，应发出重建后的唯一小批次（<= 6000 B）
  const commentZip = new JSZip();
  commentZip.file('Small/a.lua', 'print(1)\n', { compression: 'STORE' });
  commentZip.file('Small/Small.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const largeCommentZip = await commentZip.generateAsync({
    type: 'uint8array',
    compression: 'STORE',
    comment: 'C'.repeat(10000),
  });
  assert.ok(largeCommentZip.byteLength > 10000);

  let rebuiltUploads = 0;
  let uploadedSize = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/api/install-zip')) {
      rebuiltUploads++;
      uploadedSize = init.body.size;
      return {
        ok: true,
        status: 200,
        async json() {
          return { success: true, fileCount: 3 };
        },
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const rebuiltCount = await agentInstallZip(
    'C:\\Games\\WoW\\_forever_\\Interface\\AddOns',
    largeCommentZip,
    {
      maxBatchBytes: 6000,
      maxSingleRequestBytes: 6000,
    }
  );
  assert.equal(rebuiltCount, 3);
  assert.equal(rebuiltUploads, 1);
  assert.ok(uploadedSize > 0 && uploadedSize <= 6000, `期望发送 <= 6000 B 的重建单批，实际 ${uploadedSize} B`);
});
