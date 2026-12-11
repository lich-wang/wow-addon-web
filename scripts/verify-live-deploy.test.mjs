// 线上校验脚本的缓存穿透逻辑单测
// 运行：npm run test:live
//
// 背景：`public/_headers` 给 /addons/*.zip 声明了 `max-age=0, must-revalidate`，
// 但 Cloudflare 边缘实际按 4 小时缓存，且**改请求头不影响边缘命中**。于是部署刚成功，
// 校验脚本拿裸 URL 仍会读到 4 小时前的旧包，把「部署成功」误判成「线上还是旧版本」
// （2026-12-11 的 forever-chatguard v1.2.1/1.2.2 误报就是这么来的）。
// 唯一可靠的穿透手段是换 URL —— 用版本号或 nonce 做查询参数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { withCacheBuster } from './verify-live-deploy.mjs';

test('版本号已知时用 v= 穿透，与前端 withVersionQuery 口径一致', () => {
  const url = withCacheBuster('https://wow.lich.tech/addons/icehud.zip', 'v1.17.34');
  assert.equal(url, 'https://wow.lich.tech/addons/icehud.zip?v=v1.17.34');
});

test('版本号未知时退回 cb=<nonce>，仍然换掉缓存键', () => {
  const url = withCacheBuster('https://wow.lich.tech/', undefined);
  assert.match(url, /^https:\/\/wow\.lich\.tech\/\?cb=\d+$/);
});

test('URL 已带查询串时用 & 续接，不产生双问号', () => {
  const url = withCacheBuster('https://wow.lich.tech/addons/x.zip?foo=1', 'v1.0.0');
  assert.equal(url, 'https://wow.lich.tech/addons/x.zip?foo=1&v=v1.0.0');
  assert.ok(!url.includes('??'));
});

test('版本号含特殊字符时被正确编码', () => {
  const url = withCacheBuster('/addons/x.zip', 'v12.19.1 + DB v1.1.13');
  assert.ok(url.includes('v=v12.19.1%20%2B%20DB%20v1.1.13'));
  // 编码后不能再出现裸空格 / 裸加号，否则 CDN 可能按不同键处理
  const query = url.slice(url.indexOf('?') + 1);
  assert.ok(!/[\s+]/.test(query));
});

test('同一版本号产生稳定 URL（可被边缘缓存复用，不放大回源）', () => {
  const a = withCacheBuster('https://wow.lich.tech/addons/a.zip', 'v1.0.0');
  const b = withCacheBuster('https://wow.lich.tech/addons/a.zip', 'v1.0.0');
  assert.equal(a, b);
});

test('不同版本号必然产生不同 URL', () => {
  const a = withCacheBuster('https://wow.lich.tech/addons/a.zip', 'v1.0.0');
  const b = withCacheBuster('https://wow.lich.tech/addons/a.zip', 'v1.0.1');
  assert.notEqual(a, b);
});

test('空字符串版本视为未知，不产生 v= 空值', () => {
  const url = withCacheBuster('https://wow.lich.tech/addons/a.zip', '');
  assert.match(url, /\?cb=\d+$/);
  assert.ok(!url.includes('v=&'));
});
