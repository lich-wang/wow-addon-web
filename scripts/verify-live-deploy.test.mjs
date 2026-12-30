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
import JSZip from 'jszip';
import {
  declaredFilesMissing,
  nextCacheToken,
  normalizeVersion,
  retryUntilFresh,
  versionMatches,
  withCacheBuster,
} from './verify-live-deploy.mjs';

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

test('版本归一化剥离 Details! 的 # 显示前缀，与清单中的规范版本相等', () => {
  assert.equal(normalizeVersion('#Details.20261210.15472.172'), 'details.20261210.15472.172');
  assert.equal(
    versionMatches('details', ['#Details.20261210.15472.172', '11509'], 'Details.20261210.15472.172'),
    true
  );
  assert.equal(versionMatches('details', ['#Details.20261208.15471.172'], 'Details.20261210.15472.172'), false);
});

test('BigWigs/DBM 清单版本使用实际主 TOC 版本即可通过线上校验', () => {
  assert.equal(versionMatches('bigwigs', ['v433', 'v433', 'v12.1.19'], 'v433'), true);
  assert.equal(versionMatches('dbm', ['12.1.30', '12.1.30', 'r847'], 'v12.1.30'), true);
  assert.equal(versionMatches('bigwigs', ['v432', 'v432'], 'v433'), false);
});

test('官方多版本 TOC：剥离加载条件，[Game]/[TextLocale] 占位符须匹配真实文件', async () => {
  const zip = new JSZip();
  zip.file('BigWigs/Init_Camelot.lua', '-- init');
  zip.file('BigWigs/Libs/LibKeystone.lua', '-- lib');
  zip.file('BigWigs/Locales/zhCN.lua', '-- locale');
  zip.file('BigWigs/!Locales/zhCN.lua', '-- locale');
  const names = Object.keys(zip.files);
  const toc = [
    '## Interface: 16001',
    'Init_[Game].lua',
    'Libs\\LibKeystone.lua [AllowLoadGameType standard]',
    'Locales\\[TextLocale].lua',
    '!Locales\\[TextLocale].lua [AllowLoadTextLocale zhCN]',
    'Missing.lua [AllowLoadGameType standard]',
    'Libs\\AlsoMissing.lua',
    '# 注释行不参与',
    '',
  ].join('\n');

  const missing = await declaredFilesMissing(zip, names, 'BigWigs/BigWigs.toc', toc);
  assert.deepEqual(missing, ['Missing.lua', 'Libs\\AlsoMissing.lua']);
});

test('动态占位符没有任何真实文件可匹配时线上校验仍报缺失', async () => {
  const zip = new JSZip();
  zip.file('BigWigs/Readme.txt', 'no init files');
  const names = Object.keys(zip.files);
  const missing = await declaredFilesMissing(
    zip,
    names,
    'BigWigs/BigWigs.toc',
    '## Interface: 16001\nInit_[Game].lua\n!Locales\\[TextLocale].lua [AllowLoadTextLocale zhCN]\n'
  );
  assert.deepEqual(missing, ['Init_[Game].lua', '!Locales\\[TextLocale].lua']);
});

test('CDN 边缘返回旧版本/旧哈希时按指数退避重试，传播完成后通过', async () => {
  const delays = [];
  let calls = 0;
  const res = await retryUntilFresh(
    async () => {
      calls += 1;
      return calls < 3
        ? { ok: false, retryable: true, detail: `stale #${calls}` }
        : { ok: true, retryable: false, detail: 'fresh' };
    },
    { attempts: 5, baseDelayMs: 1000, maxDelayMs: 10000, sleepFn: async (ms) => delays.push(ms) }
  );
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.equal(res.detail, 'fresh');
  assert.deepEqual(delays, [1000, 2000]);
});

test('非缓存过期类错误（retryable=false）立即失败，不浪费等待时间', async () => {
  const delays = [];
  let calls = 0;
  const res = await retryUntilFresh(
    async () => {
      calls += 1;
      return { ok: false, retryable: false, detail: 'missing lua' };
    },
    { attempts: 5, baseDelayMs: 1000, maxDelayMs: 10000, sleepFn: async (ms) => delays.push(ms) }
  );
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 1);
  assert.deepEqual(delays, []);
});

test('重试耗尽后返回最后一次失败结果并受 maxDelayMs 上限约束', async () => {
  const delays = [];
  const res = await retryUntilFresh(
    async (attempt) => ({ ok: false, retryable: true, detail: `still stale #${attempt}` }),
    { attempts: 4, baseDelayMs: 2000, maxDelayMs: 5000, sleepFn: async (ms) => delays.push(ms) }
  );
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 4);
  assert.equal(res.detail, 'still stale #4');
  assert.deepEqual(delays, [2000, 4000, 5000]);
});
