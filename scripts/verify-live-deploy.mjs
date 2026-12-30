/**
 * 线上部署冒烟校验（部署后立即校验 / 定时巡检共用）。
 *
 * 只做「拿生产站点和一个期望值对照」这一件事：
 *   - 在 deploy.yml 里跑时，期望值来自**刚刚构建出来**的 src/generated/addon-versions.json，
 *     能证明「部署上去的就是这次构建的产物」；
 *   - 在独立的定时 workflow 里跑，期望值来自仓库提交的版本清单，能发现
 *     「线上悄悄回退 / 分片 404 / 手动改坏」这类事故。
 *
 * 覆盖：
 *   1. /addons/<id>.zip：HTTP 200、非 HTML、ZIP 可解析（CRC32）、主 TOC 版本与期望一致、
 *      主 TOC 声明的 .lua 都在包里；
 *   2. OpenMap 分片：parts.json 版本一致、全部分片可下载且大小与 chunks 元数据一致；
 *   3. /downloads：client-version.json 可解析，声明的安装包可下载且大小一致；
 *   4. 首页与它引用的 JS bundle 可下载。
 *
 * 用法：
 *   node scripts/verify-live-deploy.mjs [options]
 *     --base <url>             目标站点，默认 https://wow.lich.tech
 *     --expect-manifest <path> 期望版本清单，默认 src/generated/addon-versions.json
 *     --skip-parts             跳过 OpenMap 分片（本地快查用）
 *     --retries <n>            下载失败重试次数，默认 6（Pages 刚部署完有传播延迟）
 *     --parts-concurrency <n>  分片并发数，默认 8
 *
 * 退出码：全部通过 0，任一失败 1；明细写入 .cache/live-deploy-check.json。
 *
 * 注意：生产域名 /addons/*.zip 等资源在 Cloudflare 边缘有 4 小时缓存（实测
 * `cache-control: public, max-age=14400`，且 `public/_headers` 的
 * `max-age=0, must-revalidate` 在边缘未生效），**改请求头无法绕过**。所以凡「内容随部署
 * 变化」的请求都经 withCacheBuster 拼上 `v=<版本>` 或 `cb=<nonce>` 换缓存键，
 * 否则会把刚部署成功误判成「线上还是旧版本」。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { REQUIRED_ADDON_IDS } from './addon-hosting.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const argValue = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const BASE = argValue('--base', 'https://wow.lich.tech').replace(/\/$/, '');
const EXPECT_MANIFEST = path.resolve(ROOT, argValue('--expect-manifest', 'src/generated/addon-versions.json'));
const SKIP_PARTS = flag('--skip-parts');
const RETRIES = Number(argValue('--retries', '6'));
const PARTS_CONCURRENCY = Number(argValue('--parts-concurrency', '8'));


/**
 * 本次运行的缓存穿透 token。每次进程启动都不同，所以巡检永远打不到上一次留下的缓存键。
 */
const RUN_NONCE = process.env.LIVE_CHECK_NONCE || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let nonceSeq = 0;
/** 生成一个新的穿透 token（重试时要换，同名 URL 会重新命中缓存） */
export function nextCacheToken() {
  nonceSeq += 1;
  return `${RUN_NONCE}-${nonceSeq}`;
}

/**
 * 给「内容会随部署变化」的资源拼上缓存穿透参数。
 *
 * 背景：`public/_headers` 给 `/addons/*.zip` 写的是 `max-age=0, must-revalidate`，
 * 但 Cloudflare 边缘实际按 4 小时缓存（实测 `cache-control: public, max-age=14400`、
 * `cf-cache-status: HIT`），且**请求头里的 Cache-Control / Pragma 改不了边缘命中结果**。
 * 只有不同的 URL 才是不同的缓存键。
 *
 * 为什么不复用前端的 `?v=<version>`：那是**正式下载地址**。部署刚完成、边缘还在回
 * 旧内容的那几十秒里，若巡检用 `?v=<新版本>` 请求，会把旧包写进这个键，用户随后用
 * 同一 URL 下载 4 小时内都会拿到旧包（缓存投毒）。所以巡检只用一次性 nonce，
 * 既保证读到回源真内容，又绝不写入任何会被用户复用的缓存键。
 *
 * @param {string} url - 原始 URL（可以已带查询串）
 * @returns {string} 加好一次性穿透参数的 URL
 */
export function withCacheBuster(url) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}cb=${encodeURIComponent(nextCacheToken())}`;
}

const checks = [];
const record = (name, ok, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '[✓]' : '[✗]'} ${name}${detail ? `  — ${detail}` : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 带重试的请求：Pages 部署后 CDN 有几秒到几十秒传播延迟；4xx 直接放弃，避免把真 404 拖成超时。
 * `cacheBust: true` 时每次尝试都换一个新的穿透 token —— 否则重试打的是同一个缓存键，
 * 边缘若已缓存了旧内容，重试多少次都还是旧的。
 */
async function fetchWithRetry(url, { method = 'GET', attempts = RETRIES, timeoutMs = 180000, cacheBust = false } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    const target = cacheBust ? withCacheBuster(url) : url;
    try {
      const res = await fetch(target, { method, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true });
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      lastErr = err;
      if (err.fatal) break;
      if (i < attempts) await sleep(Math.min(1000 * 2 ** (i - 1), 15000));
    }
  }
  throw lastErr;
}

/**
 * Cloudflare Pages 部署刚完成后的 5~30 秒内，边缘回源可能仍短暂命中上一版部署（HTTP 200，
 * 但版本或 sha256 还是旧包）。对这种「内容过期」错误做指数退避重试，每次重试都会通过
 * fetchBuf 换新的 cb= nonce；真正损坏的包（如缺 .lua / 非 ZIP）设 retryable=false 立即失败。
 */
export async function retryUntilFresh(
  checkFn,
  { attempts = RETRIES, baseDelayMs = 2000, maxDelayMs = 15000, sleepFn = sleep } = {}
) {
  const maxAttempts = Math.max(1, Number(attempts) || 1);
  let lastResult;
  for (let i = 1; i <= maxAttempts; i++) {
    lastResult = await checkFn(i);
    if (lastResult.ok || !lastResult.retryable || i === maxAttempts) {
      return { ...lastResult, attempts: i };
    }
    await sleepFn(Math.min(baseDelayMs * 2 ** (i - 1), maxDelayMs));
  }
  return { ...lastResult, attempts: maxAttempts };
}

/** 默认就带穿透：本站资源全部走边缘缓存，裸 URL 不可信 */
async function fetchBuf(url, opts = {}) {
  const res = await fetchWithRetry(url, { cacheBust: true, ...opts });
  return { buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
}

/**
 * 版本归一化：去显示用 `#`/`v` 前缀、去「+ DB …」与尾部括号说明。
 * 部分 CurseForge 包（如 Details!）的 TOC 写作 `#Details.…`，`#` 只是显示前缀，不属于版本号。
 */
export function normalizeVersion(value) {
  return String(value ?? '')
    .trim()
    .replace(/^#/, '')
    .replace(/^v/i, '')
    .replace(/\s*\+\s*DB.*$/i, '')
    .replace(/\s*\(.*\)$/, '')
    .trim()
    .toLowerCase();
}

/**
 * WoWF 的版本号由 `git rev-list --count` 在构建时算出（改动越多样本数越大），
 * 仓库里提交的清单天生会滞后一两个提交。所以对 wowf 只要求：
 * 形如 v2.0.<n>，不要求 <n> 完全相等。
 */
export function versionMatches(id, actualVersions, expected) {
  if (!expected) return true;
  const actual = Array.isArray(actualVersions) ? actualVersions : [actualVersions];
  if (actual.some((v) => normalizeVersion(v) === normalizeVersion(expected))) return true;
  if (id === 'wowf') {
    const pattern = /^v2\.0\.\d+$/i;
    return pattern.test(expected) && actual.some((v) => pattern.test(v));
  }
  return false;
}

/**
 * 解析 TOC 里声明的 Lua 相对路径，并在 ZIP 条目里确认存在。
 * - 只用「插件根目录的 TOC」（路径 ≤ 2 段）做这项检查：`Addon/libs/xxx/xxx.toc`
 *   这类内嵌库的 TOC 用的是相对自身父目录的路径（如 `LibStub-1.0\LibStub.lua`），
 *   拿它跟 ZIP 全路径比一定会假阳性，而它们并不是本站分发的入口。
 * - 支持 `..\` 上跳，Bagnon_Config 就引用了 `..\Bagnon\src\config.lua`；
 * - 官方多版本插件（BigWigs / DBM）的条目尾部可能带 `[AllowLoadGameType …]` 加载条件，
 *   路径里也可能有 `Init_[Game].lua`、`[TextLocale].lua` 这类按环境展开的占位符：
 *   条件先剥离；占位符必须至少匹配包内一个真实文件，普通条目仍按精确路径校验。
 */
export async function declaredFilesMissing(zip, names, tocName, tocText) {
  const declared = tocText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .map((l) => l.replace(/(?:\s*\[[^\]]+\])+\s*$/, '').trim())
    .filter((l) => l && !l.startsWith('#') && l.toLowerCase().endsWith('.lua'));
  if (declared.length === 0) return [];

  const lower = new Set(names.map((n) => n.toLowerCase()));
  const baseDir = tocName.includes('/') ? tocName.slice(0, tocName.lastIndexOf('/')) : '';
  const existsInZip = (ref) => {
    if (!/\[[A-Za-z][A-Za-z0-9_]*\]/.test(ref)) return lower.has(ref.toLowerCase());
    const pattern = ref
      .split(/(\[[A-Za-z][A-Za-z0-9_]*\])/)
      .map((part) =>
        /^\[[A-Za-z][A-Za-z0-9_]*\]$/.test(part)
          ? '[^/]+'
          : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      )
      .join('');
    const matcher = new RegExp(`^${pattern}$`, 'i');
    return names.some((name) => matcher.test(name));
  };

  return declared.filter((rel) => {
    const posix = rel.replace(/\\/g, '/');
    const resolved = posix.startsWith('/')
      ? posix.slice(1)
      : path.posix.normalize(path.posix.join(baseDir, posix));
    // 同一个同名字符串也可能直接出现在包的其它位置，两种都认
    return !existsInZip(resolved) && !existsInZip(posix);
  });
}

/**
 * 检查一个 ZIP 包。
 *
 * 多子插件的包（DungeonsForever 有 10 个 TOC、Questie 有 17 个）里不存在唯一的「主 TOC」，
 * 所以：
 *   - 版本判定：期望版本必须出现在**根目录 TOC 的版本集合**里（子插件的版本号各自独立，
 *     不能要求全部相等；同时保证不是靠某个巧合的子插件蒙混过关——期望值是我方清单里的
 *     版本号，撞车概率极低）；
 *   - 完整性判定：**所有根目录 TOC** 声明的 .lua 都必须真的在包里。内嵌库的 TOC
 *     （`Addon/libs/x/x.toc`，路径 ≥3 段）用的是相对自身父目录的路径，不是本站分发的
 *     加载入口，不参与这项检查，否则恒假阳性。
 */
async function inspectZip(buf) {
  const zip = await JSZip.loadAsync(buf, { checkCRC32: true });
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  if (names.length === 0) throw new Error('ZIP 内没有任何文件条目');

  const rootTocs = names.filter((n) => n.toLowerCase().endsWith('.toc') && n.split('/').length <= 2);
  if (rootTocs.length === 0) throw new Error('ZIP 内找不到插件根目录的 .toc');

  const parsed = [];
  const missing = [];
  for (const name of rootTocs) {
    const text = await zip.file(name).async('string');
    const version = (/^##\s*Version:\s*(.+)$/m.exec(text)?.[1] ?? '').trim();
    parsed.push({ name, version });
    const declared = await declaredFilesMissing(zip, names, name, text);
    for (const rel of declared) missing.push(`${name}: ${rel}`);
  }

  return {
    files: names.length,
    tocs: parsed,
    versions: parsed.map((t) => t.version).filter(Boolean),
    missing,
  };
}

async function checkSiteEntry() {
  const name = '首页可访问且引用的 JS bundle 可下载';
  try {
    const result = await retryUntilFresh(async () => {
      const { buf } = await fetchBuf(`${BASE}/`);
      const html = buf.toString('utf8');
      const src = /<script[^>]+src="([^"]*assets\/[^"]+\.js)"/i.exec(html)?.[1];
      if (!src) return { ok: false, retryable: true, detail: '首页未引用 assets/*.js' };
      const url = src.startsWith('http') ? src : `${BASE}${src.startsWith('/') ? '' : '/'}${src}`;
      // 滚动发布期间旧 HTML 可能指向已删的 bundle（命中 SPA fallback 返回 3KB HTML），
      // 此时通过 retryUntilFresh 换新 nonce 重拉首页与 bundle，等待边缘切换完成。
      const { buf: js, headers } = await fetchBuf(url);
      const ct = headers.get('content-type') || '';
      const isHtml = /^text\/html/i.test(ct);
      const ok = !isHtml && js.length > 10000;
      const detail = `${path.basename(src)} ${(js.length / 1024).toFixed(0)} KB${isHtml ? '（命中 HTML fallback）' : ''}`;
      return { ok, retryable: !ok, detail };
    });
    const detail =
      result.ok && result.attempts > 1 ? `${result.detail}（第 ${result.attempts} 次校验通过）` : result.detail;
    record(name, result.ok, detail);
  } catch (err) {
    record(name, false, err.message);
  }
}

async function checkAddonZips(manifest) {
  const ids = REQUIRED_ADDON_IDS.filter((id) => id !== 'openmap');
  for (const id of ids) {
    const name = `${id}.zip 可下载且完整`;
    const expected = manifest[id]?.version || '';
    const expectedHash = String(manifest[id]?.hash || '').toLowerCase();
    try {
      const result = await retryUntilFresh(async () => {
        // fetchBuf 默认带一次性 nonce 穿透边缘缓存；不能用 ?v=<版本>，见 withCacheBuster 注释。
        const { buf, headers } = await fetchBuf(`${BASE}/addons/${id}.zip`);
        if (buf.length === 0) throw new Error('响应 0 字节');
        const ct = headers.get('content-type') || '';
        if (/^text\/html/i.test(ct)) throw new Error(`返回 HTML 而非 ZIP（content-type=${ct}）`);

        const info = await inspectZip(buf);
        const versionOk = versionMatches(id, info.versions, expected);
        const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
        const hashOk = !expectedHash || actualHash === expectedHash;
        const ok = info.missing.length === 0 && versionOk && hashOk;

        let detail = `${(buf.length / 1024 / 1024).toFixed(2)} MiB · ${info.files} 项 · ${info.tocs.length} 个根 TOC`;
        if (expected && !versionOk) {
          detail += ` · 期望 ${expected}，包内 ${info.versions.slice(0, 3).join('/') || '(无)'}`;
        }
        if (expectedHash && !hashOk) {
          detail += ` · sha256 ${actualHash.slice(0, 12)}… ≠ 期望 ${expectedHash.slice(0, 12)}…`;
        }
        if (info.missing.length) detail += ` · 缺文件 ${info.missing.slice(0, 3).join(', ')}`;
        // 仅当包本身完整、只是版本或哈希仍落后于本次构建时重试（等待 Pages 边缘传播）
        const retryable = info.missing.length === 0 && (!versionOk || !hashOk);
        return { ok, detail, retryable };
      });
      const detail =
        result.ok && result.attempts > 1 ? `${result.detail}（第 ${result.attempts} 次校验通过）` : result.detail;
      record(name, result.ok, detail);
    } catch (err) {
      record(name, false, err.message);
    }
  }
}

/** OpenMap 分片分发：逐个 HEAD 比对大小，避免「清单在、分片 404」这种静默事故 */
async function checkOpenMapParts(manifest) {
  const expectedEntry = manifest.openmap;
  if (!expectedEntry) return record('openmap 分片可下载', false, '版本清单缺少 openmap');

  const expectedHash = String(expectedEntry.hash || '').toLowerCase();
  let live;
  let versionOk = false;
  let hashOk = false;
  let liveHash = '';
  let attempts = 1;
  try {
    const result = await retryUntilFresh(async () => {
      // parts.json 是「指向当前版本」的清单，最容易被边缘传播延迟卡住，必须穿透并支持重试。
      const parsed = JSON.parse((await fetchBuf(`${BASE}/addons/openmap/parts.json`)).buf.toString('utf8'));
      const vOk = !expectedEntry.version || !parsed.version || parsed.version === expectedEntry.version;
      const lHash = String(parsed.sha256 || '').toLowerCase();
      const hOk = !expectedHash || expectedHash === lHash;
      return { ok: vOk && hOk, retryable: !vOk || !hOk, live: parsed, versionOk: vOk, hashOk: hOk, liveHash: lHash };
    });
    ({ live, versionOk, hashOk, liveHash, attempts } = result);
  } catch (err) {
    return record('openmap parts.json 可下载', false, err.message);
  }

  const retryNote = attempts > 1 ? `（第 ${attempts} 次校验通过）` : '';
  record(
    'openmap parts.json 版本一致',
    versionOk,
    versionOk ? `${live.version || '(无版本)'}${retryNote}` : `线上 ${live.version} / 期望 ${expectedEntry.version}`
  );
  record(
    'openmap parts.json 内容哈希一致',
    hashOk,
    hashOk ? `${liveHash.slice(0, 12)}…${retryNote}` : `线上 ${liveHash.slice(0, 12)}… / 期望 ${expectedHash.slice(0, 12)}…`
  );

  const parts = (Array.isArray(live.parts) ? live.parts : Object.values(live.parts || {})).map(String);
  const chunkSizes = new Map(
    (Array.isArray(live.chunks) ? live.chunks : Object.values(live.chunks || {})).map((c) => [
      String(c.sha256),
      Number(c.size),
    ])
  );

  const failures = [];
  let checked = 0;
  const queue = [...parts];
  const worker = async () => {
    for (let rel = queue.shift(); rel; rel = queue.shift()) {
      const name = rel.replace(/^\/+/, '');
      const digest = path.posix.basename(name).replace(/\.bin$/i, '');
      const expectedSize = chunkSizes.get(digest);
      try {
        const res = await fetchWithRetry(`${BASE}/addons/openmap/${name}`, {
          method: 'HEAD',
          attempts: 3,
          timeoutMs: 60000,
        });
        const len = Number(res.headers.get('content-length'));
        if (!Number.isFinite(len)) throw new Error('缺少 content-length');
        if (expectedSize != null && len !== expectedSize) throw new Error(`大小 ${len} ≠ 期望 ${expectedSize}`);
        checked += 1;
      } catch (err) {
        failures.push(`${name}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARTS_CONCURRENCY, parts.length) }, worker));

  record(
    'openmap 全部分片可下载且大小正确',
    failures.length === 0 && checked === parts.length,
    failures.length
      ? `${checked}/${parts.length} 通过；${failures.slice(0, 3).join('; ')}`
      : `${checked}/${parts.length} 片`
  );
}

async function checkDesktopClient() {
  let info;
  try {
    info = JSON.parse((await fetchBuf(`${BASE}/downloads/client-version.json`)).buf.toString('utf8'));
  } catch (err) {
    return record('/downloads/client-version.json 可下载', false, err.message);
  }
  record('/downloads/client-version.json 可下载', Boolean(info.version), `v${info.version ?? '?'}`);

  for (const [urlKey, sizeKey] of [
    ['winUrl', 'winSize'],
    ['macUrl', 'macSize'],
  ]) {
    const rel = info[urlKey];
    if (!rel) continue;
    const name = `${path.basename(rel)} 可下载`;
    try {
      const res = await fetchWithRetry(`${BASE}${rel}`, {
        method: 'HEAD',
        attempts: 3,
        timeoutMs: 60000,
        cacheBust: true,
      });
      const len = Number(res.headers.get('content-length'));
      const expect = Number(info[sizeKey]);
      const ok = !Number.isFinite(expect) || !Number.isFinite(len) || len === expect;
      record(name, ok, `${(len / 1024 / 1024).toFixed(1)} MB${ok ? '' : `（期望 ${expect}）`}`);
    } catch (err) {
      record(name, false, err.message);
    }
  }
}

async function main() {
  console.log(`[Live] 校验 ${BASE}`);
  console.log(`[Live] 期望清单：${path.relative(ROOT, EXPECT_MANIFEST)}\n`);

  if (!fs.existsSync(EXPECT_MANIFEST)) {
    console.error(`[✗] 期望版本清单不存在：${EXPECT_MANIFEST}`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(EXPECT_MANIFEST, 'utf8'));

  await checkSiteEntry();
  await checkAddonZips(manifest);
  if (SKIP_PARTS) {
    console.log('[i] 已跳过 OpenMap 分片（--skip-parts）');
  } else {
    await checkOpenMapParts(manifest);
  }
  await checkDesktopClient();

  const failed = checks.filter((c) => !c.ok);
  const summary = {
    base: BASE,
    expectedManifest: path.relative(ROOT, EXPECT_MANIFEST),
    checkedAt: new Date().toISOString(),
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.map((c) => ({ name: c.name, detail: c.detail })),
    checks,
  };
  fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '.cache', 'live-deploy-check.json'), JSON.stringify(summary, null, 2));

  if (failed.length > 0) {
    console.error(`\n[✗] 线上校验失败 ${failed.length}/${checks.length} 项：`);
    for (const f of failed) console.error(`  - ${f.name}：${f.detail}`);
    process.exit(1);
  }
  console.log(`\n[✓] 线上校验全部通过（${checks.length} 项），明细见 .cache/live-deploy-check.json`);
}

// 被单测 import 时不要触网跑整套校验，只在作为脚本直接执行时才执行 main()
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`[✗] 校验脚本异常：${err.message}`);
    process.exit(1);
  });
}
