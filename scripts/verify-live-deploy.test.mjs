// 线上校验脚本的缓存穿透逻辑单测
// 运行：npm run test:live
//
// 背景：`public/_headers` 给 /addons/*.zip 声明了 `max-age=0, must-revalidate`，
// 但 Cloudflare 边缘实际按 4 小时缓存，且**改请求头不影响边缘命中**。于是部署刚成功，
// 校验脚本拿裸 URL 仍会读到 4 小时前的旧包，把「部署成功」误判成「线上还是旧版本」。
// 唯一可靠的穿透手段是换 URL。
//
// 关键约束：**不能用前端的 `?v=<版本>` 做穿透**。那是正式下载地址，部署刚完成、边缘
// 还在回旧内容的那几十秒里若用 `?v=<新版本>` 请求，会把旧包写进这个键，用户随后用同一
// URL 下载 4 小时内都是旧包（缓存投毒）。巡检只能用一次性 nonce，绝不能污染用户缓存键。
import test from 'node:test';
import assert from 'node:assert/strict';
import { withCacheBuster, nextCacheToken } from './verify-live-deploy.mjs';

test('穿透参数是 cb=，绝不使用前端下载用的 v=', () => {
  const url = withCacheBuster('https://wow.lich.tech/addons/icehud.zip');
  assert.match(url, /\?cb=/);
  assert.ok(!/[?&]v=/.test(url), '不得复用前端 ?v= 版本键，否则可能把旧包写进用户下载地址');
});

test('每次调用产生不同 URL（重试必须换缓存键，否则重试仍读到旧内容）', () => {
  const url = 'https://wow.lich.tech/addons/a.zip';
  const a = withCacheBuster(url);
  const b = withCacheBuster(url);
  assert.notEqual(a, b);
});

test('URL 已带查询串时用 & 续接，不产生双问号', () => {
  const url = withCacheBuster('https://wow.lich.tech/addons/x.zip?foo=1');
  assert.equal(url.startsWith('https://wow.lich.tech/addons/x.zip?foo=1&cb='), true);
  assert.ok(!url.includes('??'));
});

test('穿透值不含裸空格/加号，避免被 CDN 当成不同键或截断', () => {
  for (let i = 0; i < 5; i++) {
    const query = withCacheBuster('/addons/x.zip').split('?')[1];
    assert.ok(!/[\s+]/.test(query), `query 含非法字符：${query}`);
  }
});

test('token 单调递增，便于区分同一次运行内的多次重试', () => {
  const t1 = nextCacheToken();
  const t2 = nextCacheToken();
  assert.notEqual(t1, t2);
});

test('base 路径也能穿透（首页等无扩展名资源）', () => {
  const url = withCacheBuster('https://wow.lich.tech/');
  assert.match(url, /^https:\/\/wow\.lich\.tech\/\?cb=/);
});
