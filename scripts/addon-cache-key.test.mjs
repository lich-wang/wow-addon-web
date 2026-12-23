// 插件下载 URL 内容哈希缓存键测试
// 运行：npm run test:cachekey
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { withVersionQuery, normalizeAddonHash } from '../src/services/addonCacheKey.ts';
import {
  computeAddonArtifactHash,
  normalizeZipEntryDates,
  verifyAddonHosting,
} from './addon-hosting.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'src/generated/addon-versions.json');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

test('同一版本不同内容哈希会得到不同的下载 URL（缓存键改变）', () => {
  const version = 'v1.3.2 (Forever 中文版)';
  const a = withVersionQuery('/addons/chatscrub.zip', version, HASH_A);
  const b = withVersionQuery('/addons/chatscrub.zip', version, HASH_B);
  assert.notEqual(a, b);
  assert.ok(a.includes('?v=v1.3.2%20(Forever%20%E4%B8%AD%E6%96%87%E7%89%88)&h=' + HASH_A));
  assert.ok(b.endsWith('&h=' + HASH_B));
});

test('相同输入产生稳定 URL；已有查询串时用 & 续接；无效哈希退回旧 URL', () => {
  assert.equal(
    withVersionQuery('/addons/x.zip', 'v1', HASH_A),
    withVersionQuery('/addons/x.zip', 'v1', HASH_A)
  );
  assert.equal(withVersionQuery('/addons/x.zip?foo=1', 'v1', HASH_A), '/addons/x.zip?foo=1&v=v1&h=' + HASH_A);
  assert.equal(withVersionQuery('/addons/x.zip', 'v1', 'not-a-hash'), '/addons/x.zip?v=v1');
  assert.equal(withVersionQuery('/addons/x.zip', 'v1'), '/addons/x.zip?v=v1');
  assert.equal(withVersionQuery('/addons/x.zip', '', HASH_A), '/addons/x.zip?h=' + HASH_A);
  assert.equal(withVersionQuery('/addons/x.zip', '', ''), '/addons/x.zip');
});

test('哈希规范化为小写 sha256；非 64 位十六进制返回 undefined', () => {
  assert.equal(normalizeAddonHash(HASH_A.toUpperCase().replace('A', 'a')), HASH_A);
  assert.equal(normalizeAddonHash(' ' + HASH_A + '\n'), HASH_A);
  assert.equal(normalizeAddonHash('abc'), undefined);
  assert.equal(normalizeAddonHash('z'.repeat(64)), undefined);
  assert.equal(normalizeAddonHash(undefined), undefined);
  assert.equal(normalizeAddonHash(123), undefined);
});

test('版本清单里每个精选插件都有 64 位 sha256 内容哈希', () => {
  const ids = Object.keys(manifest);
  assert.ok(ids.length >= 17, `manifest 只有 ${ids.length} 个插件`);
  for (const id of ids) {
    const hash = manifest[id]?.hash;
    assert.match(String(hash), /^[0-9a-f]{64}$/, `${id} 缺少合法的 hash`);
  }
  assert.match(manifest.chatscrub.hash, /^[0-9a-f]{64}$/);
});

test('computeAddonArtifactHash 是 zip 字节的 sha256；verifyAddonHosting 拒绝缺失或不匹配的 hash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wow-addon-hash-'));
  try {
    const zip = new JSZip();
    zip.file('ChatScrub/ChatScrub.toc', '## Interface: 16001\n## Version: 1.3.2\n');
    zip.file('ChatScrub/pad.txt', 'x'.repeat(500));
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    fs.writeFileSync(path.join(dir, 'chatscrub.zip'), buf);

    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    assert.equal(computeAddonArtifactHash(dir, 'chatscrub'), expected);

    const good = { chatscrub: { version: 'v1.3.2', hash: expected, source: 'test' } };
    assert.doesNotThrow(() => verifyAddonHosting({ ids: ['chatscrub'], addonsDir: dir, manifest: good }));
    assert.throws(
      () => verifyAddonHosting({ ids: ['chatscrub'], addonsDir: dir, manifest: { chatscrub: { ...good.chatscrub, hash: HASH_B } } }),
      /hash 与 chatscrub\.zip 内容不一致/
    );
    assert.throws(
      () => verifyAddonHosting({ ids: ['chatscrub'], addonsDir: dir, manifest: { chatscrub: { version: 'v1.3.2', source: 'test' } } }),
      /缺少有效的 hash/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeZipEntryDates 固定所有条目时间戳，相同内容两次生成的 ZIP 字节完全一致（hash 可复现）', async () => {
  const make = async (dateMs) => {
    const zip = new JSZip();
    zip.file('Addon/Addon.toc', '## Interface: 16001\n## Version: 1.0.0\n');
    zip.file('Addon/Core.lua', 'print("hello")\n');
    for (const entry of Object.values(zip.files)) entry.date = new Date(dateMs);
    assert.equal(normalizeZipEntryDates(zip), true, '第一次应检测到时间戳被改动');
    assert.equal(normalizeZipEntryDates(zip), false, '统一后再次调用不应再改');
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  };
  const first = await make(Date.UTC(2026, 0, 1, 1, 2, 3));
  const second = await make(Date.UTC(2026, 5, 10, 4, 5, 6));
  assert.ok(first.equals(second), '不同构建时刻的 ZIP 字节必须一致');
  assert.equal(
    crypto.createHash('sha256').update(first).digest('hex'),
    crypto.createHash('sha256').update(second).digest('hex')
  );
});
