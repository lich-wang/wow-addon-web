// 零重压缩 ZIP 分批拆分单元测试
// 运行：node --experimental-strip-types --test scripts/zip-splitter.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import {
  buildZipBatch,
  planZipBatches,
} from '../src/services/zipSplitter.ts';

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

/**
 * 构造一个携带 bit 3 (Data Descriptor) 且 LFH 中 crc/sizes 为 0 的标准 ZIP，
 * 用于验证拆分器能否正确从 Central Directory 回填 LFH 并清除 bit 3。
 */
function buildBit3Zip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data) >>> 0;

    // LFH (30 bytes + name) with bit 3 set and crc/sizes = 0
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0808, 6); // UTF-8 + bit 3 (data descriptor)
    lfh.writeUInt16LE(8, 8); // DEFLATE
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(0, 14); // crc32 = 0 in LFH
    lfh.writeUInt32LE(0, 18); // compressedSize = 0 in LFH
    lfh.writeUInt32LE(0, 22); // uncompressedSize = 0 in LFH
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    // 16-byte Data Descriptor after compressed data
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    dd.writeUInt32LE(compressed.length, 8);
    dd.writeUInt32LE(data.length, 12);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0808, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    localParts.push(lfh, compressed, dd);
    cdParts.push(cdh);
    offset += lfh.length + compressed.length + dd.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('planZipBatches 与 buildZipBatch 将大包按上限拆分并把 *.toc 置于最后一批且逐字节一致', async () => {
  const zip = new JSZip();
  const originalFiles = new Map();

  const tocMain = '## Interface: 11503\n## Version: v0.8.14\nCore.lua\n';
  const tocCamelot = '## Interface: 11503\n## Version: v0.8.14\nCore.lua\n';
  zip.file('OpenMap/OpenMap.toc', tocMain);
  originalFiles.set('OpenMap/OpenMap.toc', Buffer.from(tocMain, 'utf8'));

  // 故意把另一个 .toc 放在最前面，验证拆分后仍被挪到最后一批
  zip.file('OpenMap/OpenMap_Camelot.toc', tocCamelot);
  originalFiles.set('OpenMap/OpenMap_Camelot.toc', Buffer.from(tocCamelot, 'utf8'));

  for (let i = 0; i < 8; i++) {
    const name = i % 2 === 0 ? `OpenMap/Media/Textures/tile_${i}.tga` : `OpenMap/中文目录/说明_${i}.dat`;
    const payload = makeBytes(6000, i + 1);
    zip.file(name, payload, { compression: i % 3 === 0 ? 'STORE' : 'DEFLATE' });
    originalFiles.set(name, payload);
  }

  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const maxBatchBytes = 14000;
  const plan = planZipBatches(fullZip, maxBatchBytes);

  assert.ok(plan, '应当生成拆分计划');
  assert.ok(plan.batches.length >= 3, `应当至少拆成 3 批，实际为 ${plan.batches.length}`);

  const extracted = new Map();
  for (let bIdx = 0; bIdx < plan.batches.length; bIdx++) {
    const batch = plan.batches[bIdx];
    assert.ok(batch.estimatedBytes <= maxBatchBytes, `第 ${bIdx + 1} 批超出上限`);

    const batchBytes = buildZipBatch(fullZip, batch);
    assert.equal(batchBytes.byteLength, batch.estimatedBytes);
    assert.ok(batchBytes.buffer instanceof ArrayBuffer);

    const parsed = await JSZip.loadAsync(batchBytes, { checkCRC32: true });
    const entryNames = Object.keys(parsed.files).filter((p) => !parsed.files[p].dir);
    if (bIdx < plan.batches.length - 1) {
      assert.ok(
        entryNames.every((n) => !n.toLowerCase().endsWith('.toc')),
        `非末尾批次不应包含 .toc：${entryNames.join(', ')}`
      );
    } else {
      assert.ok(entryNames.includes('OpenMap/OpenMap.toc'));
      assert.ok(entryNames.includes('OpenMap/OpenMap_Camelot.toc'));
    }

    for (const entryName of entryNames) {
      const content = Buffer.from(await parsed.file(entryName).async('uint8array'));
      extracted.set(entryName, content);
    }
  }

  assert.equal(extracted.size, originalFiles.size);
  for (const [name, expected] of originalFiles) {
    assert.ok(extracted.has(name), `缺少文件 ${name}`);
    assert.ok(extracted.get(name).equals(expected), `文件内容不一致: ${name}`);
  }
});

test('buildZipBatch 正确处理携带 bit 3 Data Descriptor 的 ZIP 条目', async () => {
  const files = [
    { name: 'Addon/DataA.bin', data: makeBytes(5000, 11) },
    { name: 'Addon/DataB.bin', data: makeBytes(5000, 29) },
    { name: 'Addon/Addon.toc', data: Buffer.from('## Version: v1.2.3\n', 'utf8') },
  ];
  const rawZip = new Uint8Array(buildBit3Zip(files));
  const plan = planZipBatches(rawZip, 6200);
  assert.ok(plan);
  assert.ok(plan.batches.length >= 2);

  const recovered = new Map();
  for (const batch of plan.batches) {
    const batchBytes = buildZipBatch(rawZip, batch);
    const view = new DataView(batchBytes.buffer, batchBytes.byteOffset, batchBytes.byteLength);
    // 验证第一条 LFH 的 bit 3 已被清除
    assert.equal(view.getUint16(6, true) & 0x08, 0);

    const zip = await JSZip.loadAsync(batchBytes, { checkCRC32: true });
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      recovered.set(name, Buffer.from(await entry.async('uint8array')));
    }
  }

  assert.equal(recovered.size, files.length);
  for (const f of files) {
    assert.ok(recovered.get(f.name).equals(f.data));
  }
});

test('planZipBatches 对单个超大条目、小包、ZIP64 与损坏输入表现符合预期', async () => {
  const zip = new JSZip();
  zip.file('Big/big.bin', makeBytes(12000, 7));
  zip.file('Big/Big.toc', '## Version: 1.0\n');
  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // maxBatchBytes 小于单个 Big/big.bin 时，单个超大条目仍应独立成批而不死循环（只要未超过单请求硬上限）
  // JSZip 默认会生成目录条目 "Big/"，因此共 3 批：Big/ -> Big/big.bin -> Big/Big.toc
  const oversizedPlan = planZipBatches(fullZip, 4096, 16384);
  assert.ok(oversizedPlan);
  const allBatchNames = oversizedPlan.batches.map((b) => b.entries.map((e) => e.fileName));
  assert.ok(oversizedPlan.batches.some((b) => b.entries.length === 1 && b.entries[0].fileName === 'Big/big.bin'));
  assert.deepEqual(allBatchNames[allBatchNames.length - 1], ['Big/Big.toc']);

  // 单个条目超出目标助手单请求硬上限时，必须在规划阶段直接抛错拒绝（避免前序批次写入后才失败）
  assert.throws(
    () => planZipBatches(fullZip, 4096, 8192),
    /Big\/big\.bin.*单次请求上限/
  );

  // 无效输入返回 null
  assert.equal(planZipBatches(new Uint8Array(0)), null);
  assert.equal(planZipBatches(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(planZipBatches(fullZip.subarray(0, fullZip.byteLength - 10)), null);

  // 伪造 ZIP64 sentinel (totalEntries = 0xffff) 应拒绝拆分并返回 null
  const zip64Mock = new Uint8Array(fullZip);
  const view = new DataView(zip64Mock.buffer);
  view.setUint16(zip64Mock.byteLength - 12, 0xffff, true);
  assert.equal(planZipBatches(zip64Mock, 4096), null);
});

test('planZipBatches 在最后一个普通批次仅能容纳部分 .toc 时将全部 .toc 整体置入独立末批', async () => {
  const zip = new JSZip();
  zip.file('Multi/data.bin', makeBytes(3500, 3), { compression: 'STORE' });
  zip.file('Multi/Multi_Forever.toc', '## Version: 1.0\n' + '#'.repeat(300));
  zip.file('Multi/Multi_Camelot.toc', '## Version: 1.0\n' + '#'.repeat(300));

  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  const planAll = planZipBatches(fullZip, 100000);
  assert.ok(planAll);
  const entries = planAll.batches[0].entries;
  const dataEntry = entries.find((e) => e.fileName === 'Multi/data.bin');
  const toc1 = entries.find((e) => e.fileName === 'Multi/Multi_Forever.toc');
  const toc2 = entries.find((e) => e.fileName === 'Multi/Multi_Camelot.toc');
  assert.ok(dataEntry && toc1 && toc2);

  const regularBytes =
    22 +
    entries
      .filter((e) => !e.fileName.toLowerCase().endsWith('.toc'))
      .reduce((sum, e) => sum + e.lfhSize + e.compressedSize + e.cdSize, 0);
  const toc1Bytes = toc1.lfhSize + toc1.compressedSize + toc1.cdSize;
  const toc2Bytes = toc2.lfhSize + toc2.compressedSize + toc2.cdSize;
  // 上限足够放全部普通条目 + 第一个 .toc，但放不下全部普通条目 + 两个 .toc
  const tightLimit = regularBytes + toc1Bytes + 10;
  assert.ok(regularBytes + toc1Bytes <= tightLimit);
  assert.ok(regularBytes + toc1Bytes + toc2Bytes > tightLimit);

  const tightPlan = planZipBatches(fullZip, tightLimit);
  assert.ok(tightPlan);
  assert.equal(tightPlan.batches.length, 2);
  assert.deepEqual(
    tightPlan.batches[1].entries.map((e) => e.fileName).sort(),
    ['Multi/Multi_Camelot.toc', 'Multi/Multi_Forever.toc']
  );
});

test('planZipBatches 在 maxBatchBytes 高于 maxSingleBatchBytes 时按较小的硬上限拆批并控制 TOC 合并', async () => {
  const zip = new JSZip();
  zip.file('Cap/partA.bin', makeBytes(3000, 17), { compression: 'STORE' });
  zip.file('Cap/partB.bin', makeBytes(3000, 23), { compression: 'STORE' });
  zip.file('Cap/Cap.toc', '## Version: 1.0\n' + '#'.repeat(1600));

  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
  const hardLimit = 4500;
  // 故意传入高于 hardLimit 的 maxBatchBytes (10000)，确保累计大小与 TOC 合并均受 hardLimit 约束
  const plan = planZipBatches(fullZip, 10000, hardLimit);
  assert.ok(plan);
  assert.equal(plan.batches.length, 3);
  for (const batch of plan.batches) {
    assert.ok(
      batch.estimatedBytes <= hardLimit,
      `批次大小 ${batch.estimatedBytes} 不应超过硬上限 ${hardLimit}`
    );
  }
  assert.deepEqual(
    plan.batches[plan.batches.length - 1].entries.map((e) => e.fileName),
    ['Cap/Cap.toc']
  );
});

test('planZipBatches 在多个 .toc 总和超过单批上限时拆成多个尾部批次，不再中止安装', async () => {
  const zip = new JSZip();
  zip.file('MultiToc/a.bin', makeBytes(1000, 1), { compression: 'STORE' });
  zip.file('MultiToc/A.toc', '## Version: 1.0\n' + 'A'.repeat(3000));
  zip.file('MultiToc/B.toc', '## Version: 1.0\n' + 'B'.repeat(3000));
  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 回归 #0：Questie 真实包中 QuestieDB_Forever.toc / QuestieDB_Camelot.toc 各约 7.7 MiB，
  // 合计远超旧版 JSON IPC 的 4 MiB，此前会抛「无法放入同一末批」直接中止更新。
  const plan = planZipBatches(fullZip, 4500, 10000);
  assert.ok(plan, '多 .toc 超单批上限时必须能给出可安装的拆批计划');
  assert.ok(plan.batches.length >= 3, '应把超限的 .toc 继续拆成多个批次');
  for (const batch of plan.batches) {
    assert.ok(
      batch.estimatedBytes <= 4500,
      `批次 ${batch.estimatedBytes} B 不应超过单批上限 4500 B`
    );
  }

  // 普通文件必须全部先于任何 .toc 写入
  const names = plan.batches.flatMap((b) => b.entries.map((e) => e.fileName));
  const firstTocBatchIndex = plan.batches.findIndex((b) =>
    b.entries.some((e) => e.fileName.endsWith('.toc'))
  );
  assert.ok(firstTocBatchIndex > 0, '普通文件批次必须先于 .toc 批次');
  for (let i = 0; i < firstTocBatchIndex; i++) {
    assert.ok(
      plan.batches[i].entries.every((e) => !e.fileName.endsWith('.toc')),
      `第 ${i + 1} 批不应包含 .toc`
    );
  }

  // 主 TOC（MultiToc/... 没有同名主 TOC，这里断言最后一个 .toc 批次覆盖全部 TOC 且无遗漏）
  const tocNames = names.filter((n) => n.endsWith('.toc')).sort();
  assert.deepEqual(tocNames, ['MultiToc/A.toc', 'MultiToc/B.toc']);

  // 拆出来的每个子包都必须是合法 ZIP 且能还原出原始内容
  const restored = new Map();
  for (const batch of plan.batches) {
    const bytes = buildZipBatch(fullZip, batch);
    assert.ok(bytes.byteLength <= 4500);
    const parsed = await JSZip.loadAsync(bytes, { checkCRC32: true });
    for (const [name, entry] of Object.entries(parsed.files)) {
      if (entry.dir) continue;
      restored.set(name, Buffer.from(await entry.async('uint8array')));
    }
  }
  assert.equal(restored.size, 3);
  assert.ok(restored.get('MultiToc/A.toc').toString().startsWith('## Version: 1.0\n'));
  assert.ok(restored.get('MultiToc/B.toc').toString().startsWith('## Version: 1.0\n'));
});

test('planZipBatches 把插件主 TOC（Addon/Addon.toc）排在 .toc 组最末尾，嵌套库 TOC 不抢先', async () => {
  const zip = new JSZip();
  zip.file('Addon/Core.lua', 'print(1)\n', { compression: 'STORE' });
  zip.file('Addon/Libs/LibStub/LibStub.toc', '## Version: 1.0\n' + 'L'.repeat(200));
  zip.file('Addon/Addon_Forever.toc', '## Version: 2.0\n' + 'F'.repeat(3000));
  zip.file('Addon/Addon_Camelot.toc', '## Version: 2.0\n' + 'C'.repeat(3000));
  zip.file('Addon/Addon.toc', '## Version: v2.0\n' + 'M'.repeat(100));
  const fullZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const plan = planZipBatches(fullZip, 3500, 10000);
  assert.ok(plan);
  assert.ok(plan.batches.length >= 2);

  const flat = plan.batches.flatMap((b) => b.entries.map((e) => e.fileName));
  // 主 TOC 必须是整包最后一个条目：中途失败时本地版本号仍停在旧值
  assert.equal(flat[flat.length - 1], 'Addon/Addon.toc');
  // 嵌套库里的同名 TOC 不能排在主 TOC 之后
  assert.ok(flat.indexOf('Addon/Libs/LibStub/LibStub.toc') < flat.indexOf('Addon/Addon.toc'));

  const restored = new Map();
  for (const batch of plan.batches) {
    const bytes = buildZipBatch(fullZip, batch);
    const parsed = await JSZip.loadAsync(bytes, { checkCRC32: true });
    for (const [name, entry] of Object.entries(parsed.files)) {
      if (entry.dir) continue;
      restored.set(name, Buffer.from(await entry.async('uint8array')));
    }
  }
  assert.equal(restored.size, 5);
});

test('planZipBatches 在后续条目存在加密标志位时直接抛错拒绝拆分', async () => {
  const zip = new JSZip();
  zip.file('Enc/plain.lua', 'print("ok")\n', { compression: 'STORE' });
  zip.file('Enc/secret.bin', makeBytes(2000, 9), { compression: 'STORE' });
  zip.file('Enc/Enc.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const rawZip = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const patchedZip = new Uint8Array(rawZip);
  const view = new DataView(patchedZip.buffer);
  const eocdPos = patchedZip.byteLength - 22;
  const cdOffset = view.getUint32(eocdPos + 16, true);
  // 按名称定位 Enc/secret.bin（确保位于后续普通批次），置入加密 bit 0
  const cdSecret = (() => {
    const decoder = new TextDecoder();
    for (let cursor = cdOffset; view.getUint32(cursor, true) === 0x02014b50; ) {
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const name = decoder.decode(patchedZip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'Enc/secret.bin') return cursor;
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error('未找到 Enc/secret.bin 的中央目录记录');
  })();
  view.setUint16(cdSecret + 8, view.getUint16(cdSecret + 8, true) | 0x0001, true);

  assert.throws(() => planZipBatches(patchedZip, 1500, 10000), /加密条目/);
});

test('planZipBatches 预检不安全条目路径与不支持的压缩方式，且放行 Addon..backup 及根目录内规范化路径', async () => {
  for (const unsafeName of ['../escape.bin', '/abs/file.lua', 'C:drive.lua', 'Addon\\..\\..\\escape.bin']) {
    const z = new JSZip();
    z.file('Addon/ok.lua', 'print(1)\n', { compression: 'STORE' });
    z.file(unsafeName, makeBytes(500, 3), { compression: 'STORE' });
    const bytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });
    assert.throws(() => planZipBatches(bytes, 400, 10000), /不安全的相对路径/, `应拒绝 ${unsafeName}`);
  }

  // 归档根目录内部规范化的相对路径（如 Addon/staging/../Core.lua）不应被误拦
  {
    const z = new JSZip();
    z.file('Addon/staging/../Core.lua', 'print("ok")\n', { compression: 'STORE' });
    z.file('Addon\\staging\\..\\Extra.lua', 'print("ok2")\n', { compression: 'STORE' });
    z.file('Addon/Addon.toc', '## Version: 1.0\n', { compression: 'STORE' });
    const bytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const plan = planZipBatches(bytes, 4000, 10000);
    assert.ok(plan && plan.batches.length === 1);
  }

  // 包含 NUL 字节的条目路径（从 CD 中将 a_b.lua 改写为 a\0b.lua）
  {
    const z = new JSZip();
    z.file('a_b.lua', 'print(1)\n', { compression: 'STORE' });
    const bytes = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'STORE' }));
    const view = new DataView(bytes.buffer);
    const eocdPos = bytes.byteLength - 22;
    const cdOffset = view.getUint32(eocdPos + 16, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    let patched = false;
    for (let j = 0; j < nameLen; j++) {
      if (bytes[cdOffset + 46 + j] === '_'.charCodeAt(0)) {
        bytes[cdOffset + 46 + j] = 0x00;
        patched = true;
        break;
      }
    }
    assert.equal(patched, true);
    assert.throws(() => planZipBatches(bytes, 400, 10000), /不安全的相对路径/);
  }

  // 合法的 Addon..backup/file.lua 不应被误拦截
  {
    const z = new JSZip();
    z.file('Addon..backup/file.lua', 'print(2)\n', { compression: 'STORE' });
    z.file('Addon..backup/Addon.toc', '## Version: 1.0\n', { compression: 'STORE' });
    const bytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const plan = planZipBatches(bytes, 4000, 10000);
    assert.ok(plan && plan.batches.length === 1);
  }

  // 不支持的压缩方式（例如 CD method = 12 bzip2）应在发送前拒绝
  {
    const z = new JSZip();
    z.file('Addon/a.lua', 'print(3)\n', { compression: 'STORE' });
    const bytes = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'STORE' }));
    const view = new DataView(bytes.buffer);
    const eocdPos = bytes.byteLength - 22;
    const cdOffset = view.getUint32(eocdPos + 16, true);
    view.setUint16(cdOffset + 10, 12, true);
    assert.throws(() => planZipBatches(bytes, 400, 10000), /不支持的压缩方式/);
  }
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
  assert.equal(view.getUint32(eocdPos, true), 0x06054b50);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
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
      const tlvs = specs.map((spec) => {
        const crcInput = spec.headerId === 0x6375 ? commentBytes : nameBytes;
        return buildUnicodePathTlv(crcInput, spec.unicodePath, spec);
      });
      const addedLen = tlvs.reduce((s, t) => s + t.byteLength, 0);
      const newEntry = new Uint8Array(entrySize + addedLen);
      newEntry.set(rawZipBytes.subarray(cursor, cursor + 46 + nameLen + extraLen), 0);
      let tlvPos = 46 + nameLen + extraLen;
      for (const tlv of tlvs) {
        newEntry.set(tlv, tlvPos);
        tlvPos += tlv.byteLength;
      }
      newEntry.set(
        rawZipBytes.subarray(cursor + 46 + nameLen + extraLen, cursor + entrySize),
        tlvPos
      );
      new DataView(newEntry.buffer).setUint16(30, extraLen + addedLen, true);
      cdParts.push(newEntry);
      injected = true;
    } else {
      cdParts.push(rawZipBytes.subarray(cursor, cursor + entrySize));
    }
    cursor += entrySize;
  }
  assert.equal(cursor, cdOffset + cdSize);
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

test('planZipBatches 预检并正确解析 Info-ZIP Unicode Path (0x7075) 扩展字段', async () => {
  const z = new JSZip();
  z.file('Addon/ok.lua', 'print(1)\n', { compression: 'STORE' });
  z.file('Addon/safe.bin', makeBytes(1200, 7), { compression: 'STORE' });
  z.file('Addon/Addon.toc', '## Version: 1.0\n', { compression: 'STORE' });
  const baseBytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 1) 有效 CRC 的 0x7075 指向 ../escape.bin 时，即使原始名合法也必须拦截
  const evilUnicodeZip = injectCdUnicodePaths(baseBytes, 'Addon/safe.bin', [
    { unicodePath: '../escape.bin' },
  ]);
  assert.throws(() => planZipBatches(evilUnicodeZip, 1000, 10000), /不安全的相对路径/);

  // 2) 有效 CRC 的 0x7075 指向合法中文路径时应采纳为有效 fileName
  const zhUnicodeZip = injectCdUnicodePaths(baseBytes, 'Addon/safe.bin', [
    { unicodePath: 'Addon/中文路径.lua' },
  ]);
  const zhPlan = planZipBatches(zhUnicodeZip, 10000, 20000);
  assert.ok(zhPlan);
  assert.ok(zhPlan.batches[0].entries.some((e) => e.fileName === 'Addon/中文路径.lua'));

  // 3) CRC 不匹配的 0x7075 必须在拆分前直接拒绝（避免 Rust zip 2.2.0 在后续批次报错中断）
  const badCrcUnicodeZip = injectCdUnicodePaths(baseBytes, 'Addon/safe.bin', [
    { unicodePath: '../escape.bin', corruptCrc: true },
  ]);
  assert.throws(() => planZipBatches(badCrcUnicodeZip, 1000, 10000), /0x7075.*CRC/);

  // 4) 非法 version (例如 version = 2) 且路径为 ../escape.bin 时也必须拦截
  const badVerUnicodeZip = injectCdUnicodePaths(baseBytes, 'Addon/safe.bin', [
    { unicodePath: '../escape.bin', version: 2 },
  ]);
  assert.throws(() => planZipBatches(badVerUnicodeZip, 1000, 10000), /0x7075.*版本/);

  // 5) 重复 0x7075 字段（两条均为合法安全路径且带原始名 CRC）必须在分批前直接拒绝，避免 Rust zip 2.6.1 解压中途失败
  const dupUnicodeZip = injectCdUnicodePaths(baseBytes, 'Addon/safe.bin', [
    { unicodePath: 'Addon/first_ok.lua' },
    { unicodePath: 'Addon/second_ok.lua' },
  ]);
  assert.throws(() => planZipBatches(dupUnicodeZip, 1000, 10000), /0x7075.*重复/);
});

test('planZipBatches 按规范化及 Windows 落盘名称识别 .toc（含末尾 /. 与尾随空格）并统一置于末批', async () => {
  const z = new JSZip();
  z.file('Addon/partA.bin', makeBytes(2500, 11), { compression: 'STORE', createFolders: false });
  z.file('Addon/partB.bin', makeBytes(2500, 22), { compression: 'STORE', createFolders: false });
  z.file('Addon/Normal.toc', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  z.file('Addon/DotSeg.toc/.', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  z.file('Addon/SpaceTrail.toc ', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  const zipBytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const plan = planZipBatches(zipBytes, 2700, 10000);
  assert.ok(plan);
  assert.ok(plan.batches.length >= 3);
  const tocVariants = ['Addon/DotSeg.toc/.', 'Addon/Normal.toc', 'Addon/SpaceTrail.toc '];
  for (let i = 0; i < plan.batches.length - 1; i++) {
    for (const entry of plan.batches[i].entries) {
      assert.equal(tocVariants.includes(entry.fileName), false, `非末批不应包含 ${entry.fileName}`);
    }
  }
  const finalNames = plan.batches[plan.batches.length - 1].entries
    .map((e) => e.fileName)
    .sort();
  assert.deepEqual(finalNames, tocVariants);
});

test('planZipBatches 校验并放行合法 Info-ZIP Unicode Comment (0x6375)，拒绝 CRC 错误与重复字段', async () => {
  const z = new JSZip();
  z.file('Addon/ok.lua', 'print(1)\n', { compression: 'STORE', createFolders: false });
  z.file('Addon/later.bin', makeBytes(2200, 19), { compression: 'STORE', createFolders: false });
  z.file('Addon/Addon.toc', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  const baseBytes = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 1) 合法 0x6375（CRC 基于该条目 CD 原始注释字节即空数组计算）应正常通过并在 buildZipBatch 后可打开
  const validCommentZip = injectCdUnicodePaths(baseBytes, 'Addon/later.bin', [
    { headerId: 0x6375, unicodePath: '中文备注说明' },
  ]);
  const validPlan = planZipBatches(validCommentZip, 1500, 10000);
  assert.ok(validPlan && validPlan.batches.length >= 2);
  for (const batch of validPlan.batches) {
    const rebuilt = buildZipBatch(validCommentZip, batch);
    const loaded = await JSZip.loadAsync(rebuilt);
    assert.ok(Object.keys(loaded.files).length >= 1);
  }

  // 2) CRC 不匹配的 0x6375 应在发送前拒绝
  const badCrcCommentZip = injectCdUnicodePaths(baseBytes, 'Addon/later.bin', [
    { headerId: 0x6375, unicodePath: '中文备注说明', corruptCrc: true },
  ]);
  assert.throws(() => planZipBatches(badCrcCommentZip, 1500, 10000), /0x6375.*CRC/);

  // 3) 重复 0x6375 应在发送前拒绝
  const dupCommentZip = injectCdUnicodePaths(baseBytes, 'Addon/later.bin', [
    { headerId: 0x6375, unicodePath: '备注1' },
    { headerId: 0x6375, unicodePath: '备注2' },
  ]);
  assert.throws(() => planZipBatches(dupCommentZip, 1500, 10000), /0x6375.*重复/);
});

function patchCdEntryWithCommentAndExtra(
  rawZipBytes,
  targetEntryName,
  { flagsMaskAnd = 0xffff, flagsMaskOr = 0, rawComment = new Uint8Array(0), extraTlvs = [] }
) {
  const view = new DataView(rawZipBytes.buffer, rawZipBytes.byteOffset, rawZipBytes.byteLength);
  const eocdPos = rawZipBytes.byteLength - 22;
  assert.equal(view.getUint32(eocdPos, true), 0x06054b50);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const decoder = new TextDecoder('utf-8');

  const cdParts = [];
  let cursor = cdOffset;
  let matched = false;
  for (let i = 0; i < totalEntries; i++) {
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const entrySize = 46 + nameLen + extraLen + commentLen;
    const nameBytes = rawZipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    if (decoder.decode(nameBytes) === targetEntryName) {
      const uncompressedSize = view.getUint32(cursor + 24, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const localHeaderOffset = view.getUint32(cursor + 42, true);
      const tlvs = extraTlvs.map((fn) =>
        typeof fn === 'function' ? fn({ uncompressedSize, compressedSize, localHeaderOffset, rawComment }) : fn
      );
      const extraBuf = Buffer.concat(tlvs.map((t) => Buffer.from(t)));
      const newEntry = new Uint8Array(46 + nameLen + extraLen + extraBuf.byteLength + rawComment.byteLength);
      newEntry.set(rawZipBytes.subarray(cursor, cursor + 46 + nameLen + extraLen), 0);
      newEntry.set(extraBuf, 46 + nameLen + extraLen);
      newEntry.set(rawComment, 46 + nameLen + extraLen + extraBuf.byteLength);
      const ev = new DataView(newEntry.buffer);
      const oldFlags = ev.getUint16(8, true);
      ev.setUint16(8, (oldFlags & flagsMaskAnd) | flagsMaskOr, true);
      ev.setUint16(30, extraLen + extraBuf.byteLength, true);
      ev.setUint16(32, rawComment.byteLength, true);
      cdParts.push(newEntry);
      matched = true;
    } else {
      cdParts.push(rawZipBytes.subarray(cursor, cursor + entrySize));
    }
    cursor += entrySize;
  }
  assert.equal(cursor, cdOffset + cdSize);
  assert.equal(matched, true);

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

function buildZip64CdExtra24(uncompLo, uncompHi, compLo, compHi, offLo, offHi) {
  const buf = new Uint8Array(28);
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x0001, true);
  v.setUint16(2, 24, true);
  v.setUint32(4, uncompLo, true);
  v.setUint32(8, uncompHi, true);
  v.setUint32(12, compLo, true);
  v.setUint32(16, compHi, true);
  v.setUint32(20, offLo, true);
  v.setUint32(24, offHi, true);
  return buf;
}

test('buildZipBatch 同步重写中央目录 0x0001 ZIP64 偏移，并在扩展值不一致或截断时拒绝拆分', async () => {
  const z = new JSZip();
  z.file('Z64/first.bin', makeBytes(3500, 11), { compression: 'STORE', createFolders: false });
  z.file('Z64/second.bin', makeBytes(2500, 22), { compression: 'STORE', createFolders: false });
  z.file('Z64/Z64.toc', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  const baseZip = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 1) 为第二个条目附加与固定字段一致的 24B 0x0001（原 localHeaderOffset > 3500）
  let origSecondOffset = 0;
  const consistentZip = patchCdEntryWithCommentAndExtra(baseZip, 'Z64/second.bin', {
    extraTlvs: [
      ({ uncompressedSize, compressedSize, localHeaderOffset }) => {
        origSecondOffset = localHeaderOffset;
        return buildZip64CdExtra24(uncompressedSize, 0, compressedSize, 0, localHeaderOffset, 0);
      },
    ],
  });
  assert.ok(origSecondOffset >= 3500);

  const plan = planZipBatches(consistentZip, 3700, 10000);
  assert.ok(plan && plan.batches.length >= 2);
  const secondBatchIdx = plan.batches.findIndex((b) =>
    b.entries.some((e) => e.fileName === 'Z64/second.bin')
  );
  assert.ok(secondBatchIdx >= 1, 'Z64/second.bin 应在第二批或之后');
  const secondBatchBytes = buildZipBatch(consistentZip, plan.batches[secondBatchIdx]);
  assert.ok(origSecondOffset > secondBatchBytes.byteLength, '原偏移应大于重建后子包总长度');

  // 解析重建后第二批中的 0x0001 扩展偏移，必须已更新为 0
  const bView = new DataView(secondBatchBytes.buffer);
  const bEocd = secondBatchBytes.byteLength - 22;
  const bCdOffset = bView.getUint32(bEocd + 16, true);
  assert.equal(bView.getUint32(bCdOffset, true), 0x02014b50);
  assert.equal(bView.getUint32(bCdOffset + 42, true), 0);
  const bNameLen = bView.getUint16(bCdOffset + 28, true);
  const bExtraLen = bView.getUint16(bCdOffset + 30, true);
  let foundZ64OffsetLo = -1;
  let foundZ64OffsetHi = -1;
  let exCursor = bCdOffset + 46 + bNameLen;
  const exEnd = exCursor + bExtraLen;
  while (exCursor + 4 <= exEnd) {
    const id = bView.getUint16(exCursor, true);
    const sz = bView.getUint16(exCursor + 2, true);
    if (id === 0x0001 && sz >= 24) {
      foundZ64OffsetLo = bView.getUint32(exCursor + 20, true);
      foundZ64OffsetHi = bView.getUint32(exCursor + 24, true);
    }
    exCursor += 4 + sz;
  }
  assert.equal(foundZ64OffsetLo, 0);
  assert.equal(foundZ64OffsetHi, 0);

  for (const batch of plan.batches) {
    const rebuilt = buildZipBatch(consistentZip, batch);
    const loaded = await JSZip.loadAsync(rebuilt, { checkCRC32: true });
    assert.ok(Object.keys(loaded.files).length >= 1);
  }

  // 2) 若 0x0001 偏移与固定字段不一致或高 32 位非 0 或 TLV 被截断，应在规划阶段返回 null（回退整包）
  const mismatchedOffsetZip = patchCdEntryWithCommentAndExtra(baseZip, 'Z64/second.bin', {
    extraTlvs: [
      ({ uncompressedSize, compressedSize, localHeaderOffset }) =>
        buildZip64CdExtra24(uncompressedSize, 0, compressedSize, 0, localHeaderOffset + 123, 0),
    ],
  });
  assert.equal(planZipBatches(mismatchedOffsetZip, 3300, 10000), null);

  const truncatedZ64 = new Uint8Array([0x01, 0x00, 24, 0, 1, 2, 3, 4]);
  const truncatedZip = patchCdEntryWithCommentAndExtra(baseZip, 'Z64/second.bin', {
    extraTlvs: [truncatedZ64],
  });
  assert.equal(planZipBatches(truncatedZip, 3300, 10000), null);
});

test('planZipBatches 对非 ASCII 注释（CP437 与 UTF-8 bit）按 Rust zip 解码后的 UTF-8 字节校验 0x6375 CRC', async () => {
  const z = new JSZip();
  z.file('Note/partA.bin', makeBytes(2000, 1), { compression: 'STORE', createFolders: false });
  z.file('Note/partB.bin', makeBytes(2000, 2), { compression: 'STORE', createFolders: false });
  z.file('Note/Note.toc', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  const baseZip = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  const nonAsciiCp437Raw = new Uint8Array([0x82]); // CP437 0x82 = 'é' (UTF-8: 0xC3 0xA9)
  const cp437Utf8Bytes = new TextEncoder().encode('é');
  const utf8LossyReplacementBytes = new TextEncoder().encode('\uFFFD');

  // 1) 关闭 UTF-8 位 + 原始注释 0x82：若 0x6375 按原始单字节 [0x82] 计算 CRC，必须在规划阶段拦截
  const rawCrcWrongZip = patchCdEntryWithCommentAndExtra(baseZip, 'Note/partB.bin', {
    flagsMaskAnd: ~0x0800,
    rawComment: nonAsciiCp437Raw,
    extraTlvs: [buildUnicodePathTlv(nonAsciiCp437Raw, '中文注释', { headerId: 0x6375 })],
  });
  assert.throws(() => planZipBatches(rawCrcWrongZip, 2300, 10000), /0x6375.*CRC/);

  // 2) 关闭 UTF-8 位 + 原始注释 0x82：若 0x6375 按 CP437 解码为 'é' 后的 UTF-8 字节计算 CRC，应放行
  const cp437Utf8ValidZip = patchCdEntryWithCommentAndExtra(baseZip, 'Note/partB.bin', {
    flagsMaskAnd: ~0x0800,
    rawComment: nonAsciiCp437Raw,
    extraTlvs: [buildUnicodePathTlv(cp437Utf8Bytes, '中文注释', { headerId: 0x6375 })],
  });
  const cp437Plan = planZipBatches(cp437Utf8ValidZip, 2300, 10000);
  assert.ok(cp437Plan && cp437Plan.batches.length >= 2);

  // 3) 合法纯 ASCII 注释 + 关闭 UTF-8 位应继续放行
  const asciiRaw = new TextEncoder().encode('ascii-note');
  const asciiValidZip = patchCdEntryWithCommentAndExtra(baseZip, 'Note/partB.bin', {
    flagsMaskAnd: ~0x0800,
    rawComment: asciiRaw,
    extraTlvs: [buildUnicodePathTlv(asciiRaw, '中文ASCII补充', { headerId: 0x6375 })],
  });
  assert.ok(planZipBatches(asciiValidZip, 2300, 10000));

  // 4) 开启 UTF-8 位 + 非法 UTF-8 字节 0x82：Rust from_utf8_lossy 会转为 U+FFFD，按原始 [0x82] 应拦截，按 U+FFFD UTF-8 应放行
  const utf8RawCrcWrongZip = patchCdEntryWithCommentAndExtra(baseZip, 'Note/partB.bin', {
    flagsMaskOr: 0x0800,
    rawComment: nonAsciiCp437Raw,
    extraTlvs: [buildUnicodePathTlv(nonAsciiCp437Raw, 'UTF8有损备注', { headerId: 0x6375 })],
  });
  assert.throws(() => planZipBatches(utf8RawCrcWrongZip, 2300, 10000), /0x6375.*CRC/);

  const utf8LossyValidZip = patchCdEntryWithCommentAndExtra(baseZip, 'Note/partB.bin', {
    flagsMaskOr: 0x0800,
    rawComment: nonAsciiCp437Raw,
    extraTlvs: [buildUnicodePathTlv(utf8LossyReplacementBytes, 'UTF8有损备注', { headerId: 0x6375 })],
  });
  assert.ok(planZipBatches(utf8LossyValidZip, 2300, 10000));
});

function buildExtendedTimestampTlv(flags, timestamps) {
  const buf = new Uint8Array(4 + 1 + timestamps.length * 4);
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x5455, true);
  v.setUint16(2, 1 + timestamps.length * 4, true);
  buf[4] = flags;
  timestamps.forEach((ts, idx) => v.setUint32(5 + idx * 4, ts, true));
  return buf;
}

function buildNtfsTlv({ dataSize = 32, tag = 0x0001, attrSize = 24 } = {}) {
  const buf = new Uint8Array(4 + dataSize);
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x000a, true);
  v.setUint16(2, dataSize, true);
  if (dataSize >= 8) {
    v.setUint16(8, tag, true);
    v.setUint16(10, attrSize, true);
  }
  return buf;
}

test('planZipBatches 预检中央目录 0x5455 扩展时间戳与 0x000a NTFS 字段：合法保留，异常直接拒绝', async () => {
  const z = new JSZip();
  z.file('Ts/partA.bin', makeBytes(2200, 3), { compression: 'STORE', createFolders: false });
  z.file('Ts/partB.bin', makeBytes(2200, 4), { compression: 'STORE', createFolders: false });
  z.file('Ts/Ts.toc', '## Version: 1.0\n', { compression: 'STORE', createFolders: false });
  const baseZip = await z.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 1) 合法 CD 0x5455 (len=5, flags=0x03, 仅 mtime) 与完整 form (len=9, flags=0x03, mtime+atime) 及 NTFS 32B 应保留并正常分批
  const validCd5Zip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [buildExtendedTimestampTlv(0x03, [1700000000])],
  });
  const plan5 = planZipBatches(validCd5Zip, 2500, 10000);
  assert.ok(plan5 && plan5.batches.length >= 2);
  for (const batch of plan5.batches) {
    await JSZip.loadAsync(buildZipBatch(validCd5Zip, batch), { checkCRC32: true });
  }

  const validFullZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [
      buildExtendedTimestampTlv(0x03, [1700000000, 1700000100]),
      buildNtfsTlv(),
    ],
  });
  const planFull = planZipBatches(validFullZip, 2500, 10000);
  assert.ok(planFull && planFull.batches.length >= 2);
  for (const batch of planFull.batches) {
    await JSZip.loadAsync(buildZipBatch(validFullZip, batch), { checkCRC32: true });
  }

  // 2) 长度与标志位不匹配 (dataSize=9, flags=0x01) / 不支持标志位 (flags=0x08) / 长度 0 均在规划阶段拒绝
  const mismatchTsZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [buildExtendedTimestampTlv(0x01, [1700000000, 1700000100])],
  });
  assert.throws(() => planZipBatches(mismatchTsZip, 2500, 10000), /0x5455/);

  const badFlagsTsZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [buildExtendedTimestampTlv(0x08, [1700000000])],
  });
  assert.throws(() => planZipBatches(badFlagsTsZip, 2500, 10000), /0x5455/);

  const emptyTsZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [new Uint8Array([0x55, 0x54, 0x00, 0x00])],
  });
  assert.throws(() => planZipBatches(emptyTsZip, 2500, 10000), /0x5455/);

  // 3) 异常 NTFS (len=16 或 tag=0x0002) 应在规划阶段拒绝
  const badLenNtfsZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [buildNtfsTlv({ dataSize: 16 })],
  });
  assert.throws(() => planZipBatches(badLenNtfsZip, 2500, 10000), /0x000a/);

  const badTagNtfsZip = patchCdEntryWithCommentAndExtra(baseZip, 'Ts/partB.bin', {
    extraTlvs: [buildNtfsTlv({ dataSize: 32, tag: 0x0002, attrSize: 24 })],
  });
  assert.throws(() => planZipBatches(badTagNtfsZip, 2500, 10000), /0x000a/);
});

function buildRawStoreZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, data, flags = 0x0800, versionMadeBy = 20, externalAttrs = 0 } of entries) {
    const nameBuf = typeof name === 'string' ? Buffer.from(name, 'utf8') : Buffer.from(name);
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32Bytes(dataBuf);
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(versionMadeBy, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(externalAttrs >>> 0, 38);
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

test('planZipBatches 拒绝拆分包含重复或规范化/Windows 冲突路径的归档，仅 CP437 字节不同的无冲突归档继续正常拆批', () => {
  const dupNormalizedZip = buildRawStoreZip([
    { name: 'Addon/Core.lua', data: makeBytes(2200, 1) },
    { name: 'Addon/./Core.lua', data: makeBytes(2200, 2) },
    { name: 'Addon/Core.lua', data: makeBytes(2200, 3) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  assert.equal(planZipBatches(dupNormalizedZip, 2500, 10000), null);

  const winCaseSpaceZip = buildRawStoreZip([
    { name: 'Addon/Core.lua', data: makeBytes(2200, 4) },
    { name: 'Addon/core.lua ', data: makeBytes(2200, 5) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  assert.equal(planZipBatches(winCaseSpaceZip, 2500, 10000), null);

  const cleanZip = buildRawStoreZip([
    { name: 'Addon/staging/../Core.lua', data: makeBytes(2200, 6) },
    { name: 'Addon/Other.lua', data: makeBytes(2200, 7) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  const cleanPlan = planZipBatches(cleanZip, 2500, 10000);
  assert.ok(cleanPlan && cleanPlan.batches.length >= 2);

  // 未设 UTF-8 位时，仅在 CP437 字节 0x82 ('é') 与 0x84 ('ä') 处不同的文件名不应被有损 UTF-8 解码误判为冲突
  const prefix = Buffer.from('Addon/caf', 'ascii');
  const suffix = Buffer.from('.bin', 'ascii');
  const cp437E = Buffer.concat([prefix, Buffer.from([0x82]), suffix]);
  const cp437A = Buffer.concat([prefix, Buffer.from([0x84]), suffix]);
  const cp437Dot = Buffer.concat([Buffer.from('Addon/./caf', 'ascii'), Buffer.from([0x82]), suffix]);

  const cp437DistinctZip = buildRawStoreZip([
    { name: cp437E, data: makeBytes(2200, 8), flags: 0 },
    { name: cp437A, data: makeBytes(2200, 9), flags: 0 },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n', flags: 0 },
  ]);
  const cp437Plan = planZipBatches(cp437DistinctZip, 2500, 10000);
  assert.ok(cp437Plan && cp437Plan.batches.length >= 2);
  const cp437Names = cp437Plan.batches.flatMap((b) => b.entries.map((e) => e.fileName));
  assert.ok(cp437Names.includes('Addon/café.bin'));
  assert.ok(cp437Names.includes('Addon/cafä.bin'));

  const cp437TrueDupZip = buildRawStoreZip([
    { name: cp437E, data: makeBytes(2200, 10), flags: 0 },
    { name: cp437Dot, data: makeBytes(2200, 11), flags: 0 },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n', flags: 0 },
  ]);
  assert.equal(planZipBatches(cp437TrueDupZip, 2500, 10000), null);

  // UTF-8 文件名开头的 U+FEFF (BOM) 不应被解码器静默剥离而误判路径冲突
  const bomDistinctZip = buildRawStoreZip([
    { name: 'Addon/Core.lua', data: makeBytes(2200, 15) },
    { name: '\uFEFFAddon/Core.lua', data: makeBytes(2200, 16) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  const bomPlan = planZipBatches(bomDistinctZip, 2500, 10000);
  assert.ok(bomPlan && bomPlan.batches.length >= 2);
  const bomNames = bomPlan.batches.flatMap((b) => b.entries.map((e) => e.fileName));
  assert.ok(bomNames.includes('Addon/Core.lua'));
  assert.ok(bomNames.includes('\uFEFFAddon/Core.lua'));

  const bomTrueDupZip = buildRawStoreZip([
    { name: '\uFEFFAddon/Core.lua', data: makeBytes(2200, 17) },
    { name: '\uFEFFAddon/Core.lua', data: makeBytes(2200, 18) },
    { name: 'Addon/Addon.toc', data: '## Version: 1.0\n' },
  ]);
  assert.equal(planZipBatches(bomTrueDupZip, 2500, 10000), null);
});

test('planZipBatches 拒绝拆分含 Unix 符号链接条目的归档以保留 Windows 目录链接类型，普通 Unix 文件正常拆批', () => {
  const unixMadeBy = (3 << 8) | 20;
  const symlinkZip = buildRawStoreZip([
    {
      name: 'Addon/LinkToAssets',
      data: Buffer.from('Assets', 'utf8'),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o120777 << 16) >>> 0,
    },
    {
      name: 'Addon/Assets/',
      data: Buffer.alloc(0),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o040755 << 16) >>> 0,
    },
    {
      name: 'Addon/Assets/map.bin',
      data: makeBytes(2500, 12),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o100644 << 16) >>> 0,
    },
    {
      name: 'Addon/Addon.toc',
      data: '## Version: 1.0\n',
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o100644 << 16) >>> 0,
    },
  ]);
  assert.equal(planZipBatches(symlinkZip, 1500, 10000), null);

  const regularUnixZip = buildRawStoreZip([
    {
      name: 'Addon/Assets/',
      data: Buffer.alloc(0),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o040755 << 16) >>> 0,
    },
    {
      name: 'Addon/Assets/part1.bin',
      data: makeBytes(2200, 13),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o100644 << 16) >>> 0,
    },
    {
      name: 'Addon/Assets/part2.bin',
      data: makeBytes(2200, 14),
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o100644 << 16) >>> 0,
    },
    {
      name: 'Addon/Addon.toc',
      data: '## Version: 1.0\n',
      versionMadeBy: unixMadeBy,
      externalAttrs: (0o100644 << 16) >>> 0,
    },
  ]);
  const regularPlan = planZipBatches(regularUnixZip, 2500, 10000);
  assert.ok(regularPlan && regularPlan.batches.length >= 2);
});
