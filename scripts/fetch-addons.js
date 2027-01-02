import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { patchIceHUDZhCN } from './locales/icehud.js';
import { patchLueur } from './locales/lueur.js';
import { patchBagnon } from './locales/bagnon.js';
import { patchQuestie, patchQuestieDB, pruneQuestieDBLocales } from './locales/quests.js';
import { syncFlavorTocs, validateFlavorTocs } from './bundled-tocs.js';
import { computeAddonArtifactHash, describeHosting, normalizeZipEntryDates, verifyAddonHosting } from './addon-hosting.js';
import { buildChunkManifest, chunkBuffer } from './openmap-chunks.js';
import { patchForeverMouseTooltip } from './locales/tooltip.js';
import { patchFogger } from './locales/fogger.js';
import { patchLayerAnarchy } from './locales/layerAnarchy.js';
import { patchChatScrub } from './locales/chatscrub.js';
import { patchForeverCleanse } from './locales/foreverCleanse.js';
import { patchTargetPanel } from './locales/targetPanel.js';
import { patchTinyInspect } from './locales/tinyInspect.js';
import { patchTomTom } from './locales/tomtom.js';
import { patchGse } from './locales/gse.js';
import {
  BIGWIGS_CORE_FOLDERS,
  BIGWIGS_FOREVER_FOLDERS,
  DBM_CORE_FOLDERS,
  DBM_FOREVER_FOLDERS,
  copyZipFolders,
  validateRaidAddonPack,
} from './raid-addons.js';
import {
  applyTextPatches,
  btDisplayPatches,
  installNamesModule,
  loadBtNames,
  renderNameLines,
} from './locales/blackthornes-names.js';
import { buildWoWFAddon } from './locales/wowf.js';

const OUTPUT_DIR = path.resolve('public/addons');
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

// Cloudflare Pages 单文件上限 25 MiB，任何一个插件包超限都会让整次部署失败（实测 25.6 MiB 直接被拒），
// 所以在打包阶段就拦住，避免「CI 绿、部署红」的哑巴亏。
const PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const BASE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};
const GITHUB_HEADERS = {
  ...BASE_HEADERS,
  ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
};

/**
 * 根据请求目标 URL 选择适合的请求头（仅针对 GitHub 域发送敏感认证 Token）
 * @param {string} url - 目标请求地址
 * @returns {Record<string, string>} 适用的 HTTP 请求头对象
 */
function getHeadersForUrl(url) {
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === 'github.com' ||
      parsed.hostname.endsWith('.github.com') ||
      parsed.hostname === 'api.github.com' ||
      parsed.hostname.endsWith('.githubusercontent.com')
    ) {
      return GITHUB_HEADERS;
    }
  } catch {
    // fallback to non-sensitive base headers
  }
  return BASE_HEADERS;
}

// 原始上游包缓存目录：下载失败时只回退到「未打补丁」的上游原包，
// 避免把 public/addons 下已打过补丁的产物再次打补丁（补丁重复注入）
const UPSTREAM_CACHE_DIR = path.resolve('.cache/upstream-addons');

// CurseForge 的 Flavor 标识：88568 = 无限服 (WoW Forever / 1.60.1)
const FOREVER_GAME_VERSION_TYPE_ID = 88568;

/**
 * 将上游原始包写入本地缓存，连带记录来源地址与可选 Release 标签
 * @param {string} cacheName - 缓存文件名（如 bagnon.zip）
 * @param {Buffer} buf - 原始压缩包数据
 * @param {string} [sourceUrl] - 来源地址
 * @param {string} [releaseTag] - Release 标签
 */
function writeUpstreamCache(cacheName, buf, sourceUrl, releaseTag) {
  const safeName = cacheName ? path.basename(cacheName) : null;
  if (!safeName) return;
  const cachePath = path.join(UPSTREAM_CACHE_DIR, safeName);
  const tagPath = `${cachePath}.tag`;
  const sourcePath = `${cachePath}.source`;
  const suffix = `.tmp-${process.pid}-${Date.now()}`;
  const cacheTmp = `${cachePath}${suffix}`;
  const tagTmp = `${tagPath}${suffix}`;
  const sourceTmp = `${sourcePath}${suffix}`;
  try {
    fs.mkdirSync(UPSTREAM_CACHE_DIR, { recursive: true });
    // 先将新缓存及配套元数据写入临时文件，全部落盘后再替换旧文件，避免写入中途失败截断原缓存
    fs.writeFileSync(cacheTmp, buf);
    if (sourceUrl) {
      fs.writeFileSync(sourceTmp, sourceUrl, 'utf-8');
    }
    if (releaseTag) {
      fs.writeFileSync(tagTmp, releaseTag, 'utf-8');
    }
    fs.renameSync(cacheTmp, cachePath);
    if (sourceUrl) {
      fs.renameSync(sourceTmp, sourcePath);
    } else {
      fs.rmSync(sourcePath, { force: true });
    }
    if (releaseTag) {
      fs.renameSync(tagTmp, tagPath);
    } else {
      fs.rmSync(tagPath, { force: true });
    }
  } catch (cacheErr) {
    console.warn(`[Warn] Failed to update upstream cache ${cachePath}: ${cacheErr.message}`);
  } finally {
    // 清理只是尽力而为：缓存目录若被同名普通文件占位，路径解析会抛 ENOTDIR（force: true 不会吞掉该错误），
    // 不能让清理失败把已经成功下载的内容一起丢掉。
    for (const tmpPath of [cacheTmp, sourceTmp, tagTmp]) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch (cleanupErr) {
        console.warn(`[Warn] Failed to clean up temp cache file ${tmpPath}: ${cleanupErr.message}`);
      }
    }
  }
}

/**
 * 安全下载远程二进制 Buffer，成功时缓存原始上游包（及可选的 Release 标签），失败时回退到原始上游包缓存
 * @param {string} url - 远程文件下载地址
 * @param {string} [cacheName] - 原始上游包缓存文件名（如 bagnon.zip），不传则不缓存/不回退
 * @param {string} [releaseTag] - 与本次下载对应的 Release 标签，成功时随缓存一并保存，回退时挂在返回 Buffer 的 releaseTag 属性上
 * @returns {Promise<Buffer & { releaseTag?: string, sourceUrl?: string }>} 下载完成或读取回退的二进制数据
 */
async function downloadBuffer(url, cacheName, releaseTag, signal) {
  const SafeName = cacheName ? path.basename(cacheName) : null;
  const cachePath = SafeName ? path.join(UPSTREAM_CACHE_DIR, SafeName) : null;
  const tagPath = cachePath ? `${cachePath}.tag` : null;
  const sourcePath = cachePath ? `${cachePath}.source` : null;
  let buf;
  try {
    if (!url) throw new Error('没有可用的下载地址');
    console.log(`Downloading: ${url}...`);
    const res = await fetch(url, { headers: getHeadersForUrl(url), ...(signal ? { signal } : {}) });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    if (cachePath && fs.existsSync(cachePath)) {
      console.log(`[Cache Fallback] Download failed (${e.message}), using cached upstream: ${cachePath}`);
      const cached = fs.readFileSync(cachePath);
      if (tagPath && fs.existsSync(tagPath)) {
        cached.releaseTag = fs.readFileSync(tagPath, 'utf-8').trim();
      }
      cached.sourceUrl = sourcePath && fs.existsSync(sourcePath)
        ? fs.readFileSync(sourcePath, 'utf-8').trim()
        : 'cache://unknown';
      return cached;
    }
    throw e;
  }

  writeUpstreamCache(cacheName, buf, url, releaseTag);
  if (releaseTag) buf.releaseTag = releaseTag;
  buf.sourceUrl = url;
  return buf;
}

/**
 * 按页查询 CurseForge 项目最新的正式版 (Release) 文件并拼出 CDN 下载地址
 * 使用 CurseForge 网站公开的文件列表接口（无需 API Key），失败时返回 null 由调用方使用兜底地址
 * @param {number} projectId - CurseForge 项目 ID（见插件 TOC 的 X-Curse-Project-ID）
 * @param {(fileName: string, file: { gameVersionTypeIds?: number[] }) => boolean} [fileMatch] - 文件名/文件元信息匹配断言
 *   （如仅匹配 -forever.zip 变体，或用 gameVersionTypeIds 限定必须包含无限服 88568）
 * @param {{ allowBeta?: boolean }} [options] - allowBeta: 允许 Beta 文件（部分插件上游只发 beta）
 * @returns {Promise<{ tag: string, fileName: string, url: string } | null>} 最新正式版信息
 */
async function getLatestCurseForgeFile(projectId, fileMatch = () => true, options = {}) {
  const pageSize = 30;
  const maxPages = 5;
  // releaseType: 1 = Release, 2 = Beta, 3 = Alpha
  const acceptedReleaseTypes = options.allowBeta ? [1, 2] : [1];
  try {
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      const apiUrl =
        `https://www.curseforge.com/api/v1/mods/${projectId}/files` +
        `?pageIndex=${pageIndex}&pageSize=${pageSize}&sort=dateCreated&sortDescending=true&removeAlphas=true`;
      const res = await fetch(apiUrl, { headers: BASE_HEADERS });
      if (!res.ok) throw new Error(`CurseForge API HTTP ${res.status}`);
      const data = await res.json();
      const files = Array.isArray(data.data) ? data.data : [];
      // releaseType: 1 = Release, 2 = Beta, 3 = Alpha；默认只分发正式版
      const file = files.find(
        f =>
          acceptedReleaseTypes.includes(f.releaseType) &&
          typeof f.fileName === 'string' &&
          f.fileName.endsWith('.zip') &&
          fileMatch(f.fileName, f)
      );
      if (file?.id) {
        const url = `https://edge.forgecdn.net/files/${Math.floor(file.id / 1000)}/${file.id % 1000}/${encodeURIComponent(file.fileName)}`;
        return { tag: file.displayName || file.fileName, fileName: file.fileName, url };
      }
      if (files.length < pageSize) break;
    }
    throw new Error('no matching release file');
  } catch (err) {
    console.warn(`[Warn] Failed to query latest CurseForge file for project ${projectId}: ${err.message}`);
  }
  return null;
}

/**
 * 查询仓库里匹配的最新标签。
 * Forever Cleanse 每次发版只推 `cf/v<version>` 标签并上传 CurseForge，仓库里没有 Release，
 * 所以不能走 getLatestGitHubRelease；而 GitHub 的 tags 接口不保证顺序，
 * 因此这里按标签里的数字版本号自行排序，避免取到旧的。
 * @param {string} repo - GitHub 仓库全名（owner/repo）
 * @param {(tagName: string) => boolean} tagMatch - 标签匹配断言
 * @returns {Promise<string | null>} 版本号最大的匹配标签，失败时返回 null
 */
async function getLatestGitHubTag(repo, tagMatch) {
  try {
    const apiUrl = `https://api.github.com/repos/${repo}/tags?per_page=100`;
    const res = await fetch(apiUrl, { headers: GITHUB_HEADERS });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const tags = await res.json();
    if (!Array.isArray(tags)) return null;
    const names = tags.map(t => t.name).filter(name => typeof name === 'string' && tagMatch(name));
    if (names.length === 0) return null;
    const numericParts = name => (name.match(/\d+/g) || []).map(Number);
    return names.sort((a, b) => {
      const pa = numericParts(a);
      const pb = numericParts(b);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    }).pop();
  } catch (err) {
    console.warn(`[Warn] Failed to query tags for ${repo}: ${err.message}`);
  }
  return null;
}

/**
 * 从 zip 中的 TOC 文件读取 `## Version:` 字段（取第一个出现的值）
 * @param {JSZip} zip - 插件压缩包
 * @param {string} tocPath - TOC 文件路径
 * @returns {Promise<string | null>} 版本号字符串，未找到时返回 null
 */
async function readTocVersion(zip, tocPath) {
  const f = zip.file(tocPath);
  if (!f) return null;
  const toc = await f.async('string');
  const m = toc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return m ? m[1] : null;
}

/**
 * 统一版本展示格式：纯数字语义版本补 v 前缀，日期型版本 (如 2026.11.05.1) 与已带前缀的保持原样
 * @param {string} version - 原始版本号
 * @returns {string} 规范化后的版本号
 */
function normalizeVersion(version) {
  // 去掉 TOC 中追加的中文说明后缀（如 "(Forever 全汉化版)"），说明文字由前端 catalog 统一拼接
  // 与部分 CurseForge 包（如 Details!）在 Version 字段前的 `#` 前缀，该前缀仅表示「显示用版本」。
  const v = version.replace(/^#/, '').replace(/\s*[(（].*?[)）]\s*$/, '').trim();
  if (/^\d{4}\.\d{1,2}\.\d{1,2}/.test(v)) return v;
  return /^\d/.test(v) ? `v${v}` : v;
}

// 本次打包得到的真实插件版本（从产物 TOC 读取），最终写入前端版本清单
const BUNDLED_VERSIONS_PATH = path.resolve('src/generated/addon-versions.json');
const bundledVersions = {};

/**
 * 记录某个精选插件本次打包的真实版本
 * @param {string} id - 精选插件 id（与 catalogService 中 POPULAR_ADDONS 的 id 对应）
 * @param {string | null} version - 产物中的版本号
 * @param {string} source - 上游来源（下载地址）
 */
function recordBundledVersion(id, version, source) {
  if (!version) {
    console.warn(`[Warn] Could not determine bundled version for ${id}, keeping previous manifest entry.`);
    return;
  }
  bundledVersions[id] = { version: normalizeVersion(version), source };
  console.log(`[Version] ${id} => ${bundledVersions[id].version}`);
}

/**
 * 将本次打包的版本合并写入前端版本清单（未成功解析的条目保留旧值）
 */
function writeBundledVersions() {
  let previous = {};
  if (fs.existsSync(BUNDLED_VERSIONS_PATH)) {
    try {
      previous = JSON.parse(fs.readFileSync(BUNDLED_VERSIONS_PATH, 'utf-8'));
    } catch {
      previous = {};
    }
  }
  // 内容哈希必须等 finalizeBundledTocs() 跑完再算：取用户最终下载到的字节的 sha256。
  // 版本号不变而内容变了（本地化补丁等）时，前端下载 URL 的 h= 参数会跟着变，旧缓存自然失效。
  for (const [id, entry] of Object.entries(bundledVersions)) {
    const hash = computeAddonArtifactHash(OUTPUT_DIR, id);
    bundledVersions[id] = { version: entry.version, hash, source: entry.source };
    console.log(`[Hash] ${id} => ${hash.slice(0, 12)}…`);
  }
  const merged = { ...previous, ...bundledVersions };
  const sorted = Object.fromEntries(Object.keys(merged).sort().map(k => [k, merged[k]]));
  fs.mkdirSync(path.dirname(BUNDLED_VERSIONS_PATH), { recursive: true });
  fs.writeFileSync(BUNDLED_VERSIONS_PATH, JSON.stringify(sorted, null, 2) + '\n', 'utf-8');
  console.log(`[✓] Bundled addon versions written to ${path.relative(process.cwd(), BUNDLED_VERSIONS_PATH)}`);
}

/**
 * 查询指定 GitHub 仓库的最新 Release，并匹配对应资产文件的下载信息
 * @param {string} repo - GitHub 仓库全名（例如 owner/repo）
 * @param {(name: string) => boolean} assetMatch - 资产文件名匹配断言函数
 * @returns {Promise<{ tag: string, url: string } | null>} 匹配到的标签与下载链接，失败时返回 null
 */
async function getLatestGitHubRelease(repo, assetMatch, signal) {
  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const res = await fetch(apiUrl, { headers: GITHUB_HEADERS, ...(signal ? { signal } : {}) });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const data = await res.json();
    const tag = data.tag_name;
    const asset = data.assets?.find(a => assetMatch(a.name));
    if (asset?.browser_download_url) {
      return { tag, url: asset.browser_download_url };
    }
  } catch (err) {
    console.warn(`[Warn] Failed to query latest release for ${repo}: ${err.message}`);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Single-Button Fishing (SBF)
// ---------------------------------------------------------------------------
async function processSBF() {
  let url = 'https://github.com/Goblin-Engineering-Company/SBF/releases/download/2026.11.05.1/SBF-2026.11.05.1.zip';
  const latest = await getLatestGitHubRelease('Goblin-Engineering-Company/SBF', name => name.endsWith('.zip'));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'sbf.zip');
  const buf = await downloadBuffer(url, 'sbf.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Injecting clean 100% zhCN localization for Single-Button Fishing...');
  const cleanDir = path.resolve('scripts/locales/sbf_clean');
  if (fs.existsSync(cleanDir)) {
    for (const f of fs.readdirSync(cleanDir)) {
      const fullPath = path.join(cleanDir, f);
      // 保留上游包内的 SBF/SBF.toc，避免本地旧版 TOC 覆盖上游真实版本号
      if (f !== 'SBF.toc' && fs.statSync(fullPath).isFile()) {
        zip.file(`SBF/${f}`, fs.readFileSync(fullPath, 'utf-8'));
      }
    }
    const gecBind = path.join(cleanDir, 'Libs/GECBind-1.0/GECBind-1.0.lua');
    if (fs.existsSync(gecBind)) {
      zip.file('SBF/Libs/GECBind-1.0/GECBind-1.0.lua', fs.readFileSync(gecBind, 'utf-8'));
    }
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('sbf', await readTocVersion(zip, 'SBF/SBF.toc'), url);
  console.log(`[✓] sbf.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 2. Blackthornes Tradeskills (BT)
// ---------------------------------------------------------------------------
async function processBlackthornes() {
  // 没有任何写死的回退地址：GitHub 查询失败时，宁可沿用上一次的原始上游缓存
  // （downloadBuffer 的 cache fallback，保留它真实的版本），也不要偷偷回退到某个
  // 老版本——那样一次网络抖动就会把很久以前的包发布上线。
  const latest = await getLatestGitHubRelease('Blackthornes/Blackthornes_Tradeskills', name => name.endsWith('-forever.zip'));
  if (!latest?.url) {
    console.warn('[Warn] Blackthornes: 查不到最新 Release，改用上一次缓存的原始上游包（见下方 Cache Fallback）');
  }
  let url = latest?.url;
  let tag = latest?.tag;

  const outPath = path.join(OUTPUT_DIR, 'blackthornes-tradeskills.zip');
  const buf = await downloadBuffer(url, 'blackthornes-tradeskills.zip');
  const zip = await JSZip.loadAsync(buf);

  // 版本号一律以真正打出来的这个包的 TOC 为准：查询失败走了缓存回退时，
  // Release 标签和包本身可能对不上，TOC 里的才是真的。
  const bundledVersion = (await readTocVersion(zip, 'Blackthornes_TS/Blackthornes_TS.toc')) || tag || 'unknown';
  console.log(`Injecting clean 100% complete zhCN for Blackthornes Tradeskills ${bundledVersion}...`);

  // Targeted fixes dictionary (ensuring PR changes are always applied even if upstream has new version)
  const BT_TARGETED_FIXES = {
    "Made for": "制造成本",
    "Train Artisan %s": "学习大师级%s",
    "Learn Artisan %s": "学习大师级%s",
    "Start with %s in %s. Catch the four rare fish he asks for. Then he teaches you Artisan %s.": "先去%2$s找%1$s。钓到他要的四条稀有鱼。然后他会教你大师级%3$s。",
    "%s %s: %s%s. %s.": "%s %s：%s%s。%s。",
    "Deals: Craftsman's Writs": "划算货：工匠文书",
    "Craftsman's Writ: %s": "工匠文书：%s",
    "Craftsman's Writs": "工匠文书",
    "Deals: Merchant's Favor": "划算货：商人的青睐",
    "Merchant's Favor": "商人的青睐",
    "Waylaid Crate: %s": "遭劫的货物：%s",
    "WAYLAID CRATE": "遭劫的货物",
    "All bought. Fill the crates and take them to the Supply Officer.": "都买好了。装满箱子，交给军需官。",
    // Enchanting material fallback names
    "Strange Dust": "奇异之尘",
    "Soul Dust": "灵魂之尘",
    "Vision Dust": "幻象之尘",
    "Dream Dust": "梦境之尘",
    "Illusion Dust": "幻影之尘",
    "Lesser Magic Essence": "次级魔法精华",
    "Greater Magic Essence": "强效魔法精华",
    "Lesser Astral Essence": "次级星界精华",
    "Greater Astral Essence": "强效星界精华",
    "Lesser Mystic Essence": "次级秘法精华",
    "Greater Mystic Essence": "强效秘法精华",
    "Lesser Nether Essence": "次级虚空精华",
    "Greater Nether Essence": "强效虚空精华",
    "Lesser Eternal Essence": "次级不灭精华",
    "Greater Eternal Essence": "强效不灭精华",
    "Small Glimmering Shard": "小块微光碎片",
    "Large Glimmering Shard": "大块微光碎片",
    "Small Glowing Shard": "小块闪光碎片",
    "Large Glowing Shard": "大块闪光碎片",
    "Small Radiant Shard": "小块强光碎片",
    "Large Radiant Shard": "大块强光碎片",
    "Small Brilliant Shard": "小块魔光碎片",
    "Large Brilliant Shard": "大块魔光碎片",
    "Nexus Crystal": "连结水晶",
  };

  const localZhPath = path.resolve('scripts/locales/bt_zhCN.lua');
  const localZhContent = fs.existsSync(localZhPath) ? fs.readFileSync(localZhPath, 'utf-8') : '';
  const localOverrides = {};
  if (localZhContent) {
    const entryRe = /^L\["((?:[^"\\]|\\.)*)"\]\s*=\s*"((?:[^"\\]|\\.)*)"/gm;
    let m;
    while ((m = entryRe.exec(localZhContent)) !== null) {
      try {
        const k = JSON.parse(`"${m[1]}"`);
        const v = JSON.parse(`"${m[2]}"`);
        localOverrides[k] = v;
      } catch {
        // Ignore malformed Lua escape sequences
      }
    }
  }

  const mergedFixes = { ...localOverrides, ...BT_TARGETED_FIXES };
  const zhFile = zip.file('Blackthornes_TS/Locale/zhCN.lua');
  let zh = zhFile ? await zhFile.async('string') : localZhContent;
  if (!zh) {
    zh = 'local _, ns = ...\nlocal L = ns.L\n\nlocal ok, locale = pcall(function() return GetLocale() end)\nif not (ok and locale == "zhCN") then return end\n';
  }
  for (const [enKey, zhVal] of Object.entries(mergedFixes)) {
    const pattern = new RegExp(`L\\["${enKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\]\\s*=\\s*"(?:[^"\\\\]|\\\\.)*"`);
    const replacementLine = `L[${JSON.stringify(enKey)}] = ${JSON.stringify(zhVal)}`;
    if (pattern.test(zh)) {
      zh = zh.replace(pattern, () => replacementLine);
    } else {
      zh += `\n${replacementLine}`;
    }
  }
  zip.file('Blackthornes_TS/Locale/zhCN.lua', zh);

  // The addon's trainer, vendor and zone names live in English data tables, so
  // they never reach the L table above. Add them as plain L["English"] entries
  // and wrap the places that print a name (see locales/blackthornes-names.js).
  const btNames = loadBtNames();
  const nameLines = renderNameLines(btNames);
  if (nameLines) {
    const existing = new Set();
    const entryRe = /^L\["((?:[^"\\]|\\.)*)"\]/gm;
    let entry;
    while ((entry = entryRe.exec(zh)) !== null) {
      existing.add(entry[1].replace(/\\(.)/g, '$1'));
    }
    const missing = nameLines
      .split('\n')
      .filter((line) => {
        const key = /^L\["((?:[^"\\]|\\.)*)"\]/.exec(line);
        return key && !existing.has(key[1].replace(/\\(.)/g, '$1'));
      });
    if (missing.length > 0) {
      zh = `${zh.trimEnd()}\n\n-- 训练师 / 商人 / 飞行管理员 / 地区名（脚本生成，见 scripts/locales/build-bt-names.py）\n${missing.join('\n')}\n`;
      zip.file('Blackthornes_TS/Locale/zhCN.lua', zh);
    }
    console.log(
      `[BT] 名字对照：${Object.keys(btNames.npc).length} 个 NPC、${Object.keys(btNames.place).length} 个地点，写入 ${missing.length} 条`
    );
  } else {
    console.warn('[Warn] Blackthornes zhCN: 缺少 scripts/locales/bt_names.json，名字保持英文');
  }
  await installNamesModule(zip);
  await applyTextPatches(zip, btDisplayPatches());

  // Localize enchanting material names in Logic/Disenchant.lua
  const deFile = zip.file('Blackthornes_TS/Logic/Disenchant.lua');
  if (deFile) {
    let deText = await deFile.async('string');
    deText = deText
      .replace(
        /for _, material in ipairs\(Disenchant\.MATERIALS\) do\r?\n\s*MATERIAL_NAME\[material\.itemID\] = material\.name\r?\nend/,
        'for _, material in ipairs(Disenchant.MATERIALS) do\n    material.name = L[material.name]\n    MATERIAL_NAME[material.itemID] = material.name\nend'
      )
      .replace(
        /function Disenchant:MaterialName\(itemID\)\r?\n\s*return MATERIAL_NAME\[itemID\]\r?\nend/,
        'function Disenchant:MaterialName(itemID)\n    return MATERIAL_NAME[itemID] and self:ItemName(itemID) or nil\nend'
      );
    zip.file('Blackthornes_TS/Logic/Disenchant.lua', deText);
  }

  // Patch money unit symbols to 金/银/铜
  const utilFile = zip.file('Blackthornes_TS/Core/Util.lua');
  if (utilFile) {
    let utilText = await utilFile.async('string');
    utilText = utilText
      .replace('local GOLD_SUFFIX   = "|cffffd700g|r"', 'local GOLD_SUFFIX   = "|cffffd700金|r"')
      .replace('local SILVER_SUFFIX = "|cffc7c7cfs|r"', 'local SILVER_SUFFIX = "|cffc7c7cf银|r"')
      .replace('local COPPER_SUFFIX = "|cffeda55fc|r"', 'local COPPER_SUFFIX = "|cffeda55f铜|r"')
      .replace('g, s, c = "g", "s", "c"', 'g, s, c = "金", "银", "铜"');
    zip.file('Blackthornes_TS/Core/Util.lua', utilText);
  }

  const peFile = zip.file('Blackthornes_TS/UI/PriceEditor.lua');
  if (peFile) {
    let peText = await peFile.async('string');
    peText = peText
      .replace('Coin(48, 214748, "|cffffd700g|r")', 'Coin(48, 214748, "|cffffd700金|r")')
      .replace('Coin(30, 99, "|cffc7c7cfs|r")', 'Coin(30, 99, "|cffc7c7cf银|r")')
      .replace('Coin(30, 99, "|cffeda55fc|r")', 'Coin(30, 99, "|cffeda55f铜|r")');
    zip.file('Blackthornes_TS/UI/PriceEditor.lua', peText);
  }

  const tpFile = zip.file('Blackthornes_TS/UI/Tab_Prices.lua');
  if (tpFile) {
    let tpText = await tpFile.async('string');
    tpText = tpText
      .replace('Coin("gold", 44, 214748, "|cffffd700g|r")', 'Coin("gold", 44, 214748, "|cffffd700金|r")')
      .replace('Coin("silver", 28, 99, "|cffc7c7cfs|r")', 'Coin("silver", 28, 99, "|cffc7c7cf银|r")')
      .replace('Coin("copper", 28, 99, "|cffeda55fc|r")', 'Coin("copper", 28, 99, "|cffeda55f铜|r")');
    zip.file('Blackthornes_TS/UI/Tab_Prices.lua', tpText);
  }

  const ggFile = zip.file('Blackthornes_TS/UI/GoldGoal.lua');
  if (ggFile) {
    let ggText = await ggFile.async('string');
    ggText = ggText.replace('unit:SetText("g")', 'unit:SetText("金")');
    zip.file('Blackthornes_TS/UI/GoldGoal.lua', ggText);
  }

  const tsFile = zip.file('Blackthornes_TS/UI/Tab_Settings.lua');
  if (tsFile) {
    let tsText = await tsFile.async('string');
    tsText = tsText.replace('AddUnit(goalRow, widgets.goldGoal, "g")', 'AddUnit(goalRow, widgets.goldGoal, "金")');
    zip.file('Blackthornes_TS/UI/Tab_Settings.lua', tsText);
  }

  const themeFile = zip.file('Blackthornes_TS/UI/Theme.lua');
  if (themeFile) {
    let themeText = await themeFile.async('string');
    if (themeText.includes('[[Fonts\\FRIZQT__.TTF]]')) {
      themeText = themeText.replace('[[Fonts\\FRIZQT__.TTF]]', '(STANDARD_TEXT_FONT or [[Fonts\\ARKai_T.TTF]])');
      zip.file('Blackthornes_TS/UI/Theme.lua', themeText);
    }
  }

  const tocFile = zip.file('Blackthornes_TS/Blackthornes_TS.toc');
  if (tocFile) {
    let toc = await tocFile.async('string');
    if (!toc.includes('Title-zhCN:')) {
      toc = toc
        .replace(/## Title: (.*)/, '## Title: $1\n## Title-zhCN: |cff00ff00[商业]|r Blackthornes Tradeskills (黑石交易技能)')
        .replace(/## Notes: (.*)/, '## Notes: $1\n## Notes-zhCN: 专为无限服打造的专业制造与拍卖行全能管理插件，实时计算配方利润、排队制造与防亏损上架。');
      if (!toc.includes('Locale\\zhCN.lua')) {
        toc = toc.replace('Locale\\deDE.lua', 'Locale\\deDE.lua\nLocale\\zhCN.lua');
      }
      zip.file('Blackthornes_TS/Blackthornes_TS.toc', toc);
    }
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  // 来源以真正取到数据的那次下载/缓存回退为准：Release 查询成功但 ZIP 下载失败时，
  // downloadBuffer 返回的是旧缓存，它的 sourceUrl 才是包里内容的真实来源。
  recordBundledVersion('blackthornes-tradeskills', bundledVersion, buf.sourceUrl || url || '');
  console.log(`[✓] blackthornes-tradeskills.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 3. IceHUD
// ---------------------------------------------------------------------------
async function processIceHUD() {
  let url = 'https://github.com/parnic/ice-hud/releases/download/v1.17.34/IceHUD-v1.17.34.zip';
  const latest = await getLatestGitHubRelease('parnic/ice-hud', name => name.endsWith('.zip') && !name.includes('nolib'));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'icehud.zip');
  const buf = await downloadBuffer(url, 'icehud.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Completing zhCN localization for IceHUD...');
  const zhCNFile = zip.file('IceHUD/loc/zhCN.lua');
  if (zhCNFile) {
    const origZhCN = await zhCNFile.async('string');
    const patchedZhCN = patchIceHUDZhCN(origZhCN);
    zip.file('IceHUD/loc/zhCN.lua', patchedZhCN);
  }

  const tocFile = zip.file('IceHUD/IceHUD.toc');
  if (tocFile) {
    let toc = await tocFile.async('string');
    if (!toc.includes('Title-zhCN')) {
      toc = toc
        .replace(/## Title: (.*)/, '## Title: $1\n## Title-zhCN: |cff00ff00[界面]|r IceHUD (弧形战斗抬头显示)')
        .replace(/## Notes: (.*)/, '## Notes: $1\n## Notes-zhCN: 高度可定制的弧形HUD平视框架，将生命、法力、能量、施法条居中直观展现。');
      zip.file('IceHUD/IceHUD.toc', toc);
    }
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('icehud', await readTocVersion(zip, 'IceHUD/IceHUD.toc'), url);
  console.log(`[✓] icehud.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 4. DungeonsForever
// ---------------------------------------------------------------------------
async function processDungeonsForever() {
  // 兜底地址仅在 CurseForge 接口不可用时使用；正常情况下始终分发上游最新正式版
  let url = 'https://edge.forgecdn.net/files/9506/425/DungeonsForever2.1.31.zip';
  const latest = await getLatestCurseForgeFile(1709577, name => /^DungeonsForever[\d.]+\.zip$/i.test(name));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'dungeonsforever.zip');
  const buf = await downloadBuffer(url, 'dungeonsforever.zip');
  fs.writeFileSync(outPath, buf);
  const zip = await JSZip.loadAsync(buf);
  recordBundledVersion('dungeonsforever', await readTocVersion(zip, 'DungeonsForever/DungeonsForever.toc'), url);
  console.log(`[✓] dungeonsforever.zip saved (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 5. Bagnon
// ---------------------------------------------------------------------------
async function processBagnon() {
  // Bagnon 内置 StaleCheck 会与同队/同公会玩家互相广播版本，分发旧版就会在游戏内被提示"版本可能已过期"，
  // 因此必须始终跟随上游最新正式版，而不是屏蔽该检测
  let url = 'https://edge.forgecdn.net/files/9456/775/Bagnon-12.1.8.zip';
  const latest = await getLatestCurseForgeFile(1592, name => /Bagnon-\d+(?:\.\d+)*\.zip$/i.test(name));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'bagnon.zip');
  const buf = await downloadBuffer(url, 'bagnon.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Patching Bagnon TOC metadata...');
  await patchBagnon(zip);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('bagnon', await readTocVersion(zip, 'Bagnon/Bagnon.toc'), url);
  console.log(`[✓] bagnon.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 6. Lueur
// ---------------------------------------------------------------------------
async function processLueur() {
  let url = 'https://edge.forgecdn.net/files/9281/32/Lueur-1.4.0.zip';
  const latest = await getLatestCurseForgeFile(1732324, name => /^Lueur-[\d.]+\.zip$/i.test(name));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'lueur.zip');
  const buf = await downloadBuffer(url, 'lueur.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Injecting full zhCN localization for Lueur...');
  await patchLueur(zip);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('lueur', await readTocVersion(zip, 'Lueur/Lueur.toc'), url);
  console.log(`[✓] lueur.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 7. Questie Forever
// ---------------------------------------------------------------------------
function makeTempQuestieDBFilename() {
  return `questie-db-forever.${process.pid}.${Date.now()}.tmp.zip`;
}

async function downloadQuestieDBForever(deadlineMs = 30000) {
  const releaseTimeoutMs = Math.min(8000, Math.floor(deadlineMs * 0.3));
  const downloadTimeoutMs = Math.max(5000, deadlineMs - releaseTimeoutMs);
  let dbUrl = 'https://github.com/Questie/QuestieDB/releases/download/v1.0.13/QuestieDB-1.0.13-Forever.zip';
  const latestDB = await getLatestGitHubRelease(
    'Questie/QuestieDB',
    name => name.includes('Forever') && name.endsWith('.zip'),
    AbortSignal.timeout(releaseTimeoutMs)
  );
  if (latestDB?.url) dbUrl = latestDB.url;
  const dbBuf = await downloadBuffer(dbUrl, undefined, undefined, AbortSignal.timeout(downloadTimeoutMs));
  return { dbUrl, dbBuf };
}

async function validateQuestieDBArchiveBuffer(buf) {
  if (!buf || buf.length === 0) {
    return { valid: false, reason: 'QuestieDB archive buffer is empty.' };
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(buf, { checkCRC32: true });
  } catch (err) {
    return { valid: false, reason: `QuestieDB ZIP integrity/CRC32 check failed: ${err.message}` };
  }
  const foreverToc = zip.file('QuestieDB/QuestieDB_Forever.toc');
  const camelotToc = zip.file('QuestieDB/QuestieDB_Camelot.toc');
  const tocFile = foreverToc || camelotToc;
  if (!tocFile) {
    return { valid: false, reason: 'QuestieDB archive is missing QuestieDB_Forever.toc / QuestieDB_Camelot.toc.' };
  }
  if (foreverToc && camelotToc) {
    const [foreverBuf, camelotBuf] = await Promise.all([
      foreverToc.async('nodebuffer'),
      camelotToc.async('nodebuffer'),
    ]);
    if (!foreverBuf.equals(camelotBuf)) {
      return { valid: false, reason: 'QuestieDB_Forever.toc and QuestieDB_Camelot.toc contents differ.' };
    }
  }
  const tocText = await tocFile.async('string');
  const fileIndex = new Set(Object.keys(zip.files).map(p => p.toLowerCase()));
  let tocFileCount = 0;
  let bakedIdx = -1;
  let apiIdx = -1;
  for (const rawLine of tocText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const rel = line.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!rel) continue;
    const lowerRel = rel.toLowerCase();
    if (!fileIndex.has(`questiedb/${lowerRel}`)) {
      return { valid: false, reason: `QuestieDB TOC references missing file: QuestieDB/${rel}` };
    }
    if (lowerRel === 'src/read/baked.lua' && bakedIdx < 0) bakedIdx = tocFileCount;
    if (lowerRel === 'src/api.lua' && apiIdx < 0) apiIdx = tocFileCount;
    tocFileCount++;
  }
  if (tocFileCount === 0 || bakedIdx < 0 || apiIdx <= bakedIdx) {
    return { valid: false, reason: 'QuestieDB TOC must declare src/read/baked.lua before src/api.lua.' };
  }
  return { valid: true, reason: '' };
}

async function promoteValidQuestieDBBuffer(dbBuf, dbUrl = '') {
  const check = await validateQuestieDBArchiveBuffer(dbBuf);
  if (!check.valid) {
    return { valid: false, promoted: false, reason: check.reason };
  }
  const dbCachePath = path.join(UPSTREAM_CACHE_DIR, 'questie-db-forever.zip');
  const dbMetaPath = path.join(UPSTREAM_CACHE_DIR, 'questie-db-forever.meta.json');
  const tmpPath = path.join(UPSTREAM_CACHE_DIR, makeTempQuestieDBFilename());
  let promoted = false;
  try {
    fs.mkdirSync(UPSTREAM_CACHE_DIR, { recursive: true });
    fs.writeFileSync(tmpPath, dbBuf);
    fs.renameSync(tmpPath, dbCachePath);
    promoted = true;
    if (dbUrl) {
      try {
        const sha256 = crypto.createHash('sha256').update(dbBuf).digest('hex');
        fs.writeFileSync(
          dbMetaPath,
          JSON.stringify({ url: dbUrl, sha256, updatedAt: new Date().toISOString() }, null, 2)
        );
      } catch {
        // ignore metadata write error
      }
    }
  } catch (err) {
    console.warn(`[Questie] Failed to persist QuestieDB cache (${err.message}); continuing with in-memory archive.`);
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
  return { valid: true, promoted };
}

async function processQuestieForever() {
  // Questie 同样会在队伍/公会内广播版本并提示 "You have an outdated version of Questie!"，需跟随上游
  let coreUrl = 'https://edge.forgecdn.net/files/9502/146/Questie-v12.6.4.zip';
  const latestCore = await getLatestCurseForgeFile(334372, name => /^Questie-v[\d.]+\.zip$/i.test(name));
  if (latestCore?.url) coreUrl = latestCore.url;

  const outPath = path.join(OUTPUT_DIR, 'questie-forever.zip');

  console.log('Fetching Questie Core + QuestieDB Forever...');
  const coreBuf = await downloadBuffer(coreUrl, 'questie-core.zip');
  let dbUrl = 'https://github.com/Questie/QuestieDB/releases/download/v1.0.13/QuestieDB-1.0.13-Forever.zip';
  let dbBuf;
  const zip = await JSZip.loadAsync(coreBuf);
  await patchQuestie(zip);
  try {
    const res = await downloadQuestieDBForever();
    dbUrl = res.dbUrl;
    const candidateZip = await JSZip.loadAsync(res.dbBuf);
    const tocFile =
      candidateZip.file('QuestieDB/QuestieDB_Forever.toc') || candidateZip.file('QuestieDB/QuestieDB_Camelot.toc');
    if (!tocFile) {
      throw new Error('Downloaded QuestieDB archive is missing QuestieDB TOC.');
    }
    await tocFile.async('string');
    const { valid, reason } = await promoteValidQuestieDBBuffer(res.dbBuf, dbUrl);
    if (!valid) {
      throw new Error(reason || 'Downloaded QuestieDB archive failed validation.');
    }
    dbBuf = res.dbBuf;
  } catch (err) {
    const dbCachePath = path.join(UPSTREAM_CACHE_DIR, 'questie-db-forever.zip');
    const dbMetaPath = path.join(UPSTREAM_CACHE_DIR, 'questie-db-forever.meta.json');
    if (fs.existsSync(dbCachePath) && fs.statSync(dbCachePath).size > 0) {
      const cachedBuf = fs.readFileSync(dbCachePath);
      const cachedCheck = await validateQuestieDBArchiveBuffer(cachedBuf);
      if (!cachedCheck.valid) {
        throw err;
      }
      const cachedSha256 = crypto.createHash('sha256').update(cachedBuf).digest('hex');
      let cachedUrl = 'unknown (cached questie-db-forever.zip)';
      if (fs.existsSync(dbMetaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(dbMetaPath, 'utf8'));
          if (meta?.url && meta?.sha256 === cachedSha256) {
            cachedUrl = meta.url;
          }
        } catch {
          // ignore malformed meta
        }
      }
      dbUrl = cachedUrl;
      console.warn(`[Questie] QuestieDB refresh/validation failed (${err.message}); falling back to validated cached questie-db-forever.zip.`);
      dbBuf = cachedBuf;
    } else {
      throw err;
    }
  }
  await zip.loadAsync(dbBuf);
  const camelotToc = zip.file('QuestieDB/QuestieDB_Camelot.toc');
  if (camelotToc && !zip.file('QuestieDB/QuestieDB_Forever.toc')) {
    zip.file('QuestieDB/QuestieDB_Forever.toc', await camelotToc.async('nodebuffer'));
  }
  await patchQuestieDB(zip);
  // 只保留 zhCN 的实体翻译块：把 7.66 MiB 的 QuestieDB TOC 压到 4 MiB 单批以内，
  // 否则桌面端旧版 JSON IPC 只能把它当「不可再拆的单条目批次」整块发送。
  const pruned = await pruneQuestieDBLocales(zip);
  if (pruned.droppedLocales.length > 0) {
    console.log(
      `[Questie] QuestieDB 本地化裁剪：保留 ${pruned.keptLocales.join(', ')}，` +
        `移除 ${pruned.droppedLocales.join(', ')}（${pruned.removedKeys} 条元数据）`
    );
  }
  // Forever / Camelot 清单的对齐与校验统一在 finalizeBundledTocs() 里做，覆盖全部插件包

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);

  const coreVersion = await readTocVersion(zip, 'Questie/Questie_Forever.toc');
  const dbVersion = await readTocVersion(zip, 'QuestieDB/QuestieDB_Forever.toc');
  recordBundledVersion(
    'questie-forever',
    coreVersion && dbVersion
      ? `${normalizeVersion(coreVersion)} + DB ${normalizeVersion(dbVersion.replace(/-forever$/i, ''))}`
      : coreVersion,
    `${coreUrl} + ${dbUrl}`
  );
  console.log(`[✓] questie-forever.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 8. Forever Mouse Tooltip
// ---------------------------------------------------------------------------
async function processForeverMouseTooltip() {
  const fallbackTag = 'v0.2.0';
  let url = 'https://github.com/Ninjaskurk/forever-mouse-tooltip/releases/download/v0.2.0/ForeverMouseTooltip-0.2.0.zip';
  let tag = fallbackTag;
  const latest = await getLatestGitHubRelease('Ninjaskurk/forever-mouse-tooltip', name => name.endsWith('.zip'));
  if (latest?.url) {
    url = latest.url;
    tag = latest.tag;
  }

  const outPath = path.join(OUTPUT_DIR, 'forever-mouse-tooltip.zip');
  const buf = await downloadBuffer(url, 'forever-mouse-tooltip.zip', tag);
  // 若下载失败回退到缓存包，使用缓存包保存时的标签（或兜底标签），避免将新标签写入旧缓存包的 TOC
  const effectiveTag = buf.releaseTag || fallbackTag;
  const zip = await JSZip.loadAsync(buf);

  console.log('Injecting full zhCN localization for Forever Mouse Tooltip...');
  await patchForeverMouseTooltip(zip, effectiveTag);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('forever-mouse-tooltip', await readTocVersion(zip, 'ForeverMouseTooltip/ForeverMouseTooltip.toc'), url);
  console.log(`[✓] forever-mouse-tooltip.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 9. OpenMap (Seamless World Map for WoW Forever)
// ---------------------------------------------------------------------------
// OpenMap 的 Forever 包约 198 MB（v0.8.13 实测 208,253,793 B），远超 Pages 25 MiB 单文件上限。
// 但它又是「必须留在自己域名下分发」的插件，所以切成内容定义块（CDC）放进
// public/addons/openmap/chunks/，客户端按 parts.json 下载后拼回完整 zip
// （见 src/services/downloadService.ts）。
//
// 为什么不是固定 20 MiB 切片：固定偏移只要包内任意 1 字节变化，后面全部错位。
// 实测 v0.8.12 → v0.8.13 只改了 17 个文件 / 1.07 MiB，固定切片却要重下 100%。
// CDC 按内容找边界，同一段字节永远算出同一个哈希，于是升级只下变化的块（实测 0.6%）。
const OPENMAP_PARTS_DIR = path.join(OUTPUT_DIR, 'openmap');
const OPENMAP_CHUNKS_DIR = path.join(OPENMAP_PARTS_DIR, 'chunks');

/**
 * 把完整 zip 切成内容定义块并写出清单。
 * 块按内容寻址命名（chunks/<sha256>.bin）：URL 只由内容决定，跨版本稳定，
 * 因此可以放心让 CDN/客户端长期缓存（public/_headers 给 /addons/openmap/chunks/* 配了 immutable）。
 * 每次重新生成前清空整个 openmap 目录，只保留本次版本真正需要的块——
 * 历史版本的块对「已经装过旧版」的客户端没有用处（它们本地已有），留着只会挤占 Pages 文件预算。
 * @param {Buffer} buf - 完整 zip 内容
 * @param {string} version - 取自 TOC 的真实版本号，供版本清单展示
 * @param {string} sourceUrl - 上游原始 zip 地址，仅作为溯源信息记录（客户端不会使用）
 * @returns {object} 写出的分块清单
 */
function writeOpenMapChunks(buf, version, sourceUrl) {
  fs.rmSync(OPENMAP_PARTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(OPENMAP_CHUNKS_DIR, { recursive: true });

  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
  // 逐块写出：offset 由前面各块长度累加得到，与 chunkBuffer 的顺序严格一致
  const written = new Set();
  for (const chunk of chunkBuffer(bytes)) {
    if (chunk.size > PAGES_MAX_FILE_BYTES) {
      throw new Error(
        `OpenMap 分块 ${chunk.sha256.slice(0, 12)}… 有 ${(chunk.size / 1024 / 1024).toFixed(2)} MiB，超过 Pages 单文件上限`
      );
    }
    if (written.has(chunk.sha256)) continue;
    written.add(chunk.sha256);
    fs.writeFileSync(path.join(OPENMAP_CHUNKS_DIR, `${chunk.sha256}.bin`), bytes.subarray(chunk.offset, chunk.offset + chunk.size));
  }

  const manifest = buildChunkManifest(bytes, { version, source: sourceUrl });
  fs.writeFileSync(path.join(OPENMAP_PARTS_DIR, 'parts.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

async function processOpenMap() {
  const fallbackTag = 'v0.8.11';
  const fallbackUrl = 'https://github.com/openmap-world/openmap/releases/download/v0.8.11/OpenMap-v0.8.11-forever.zip';
  const latest = await getLatestGitHubRelease(
    'openmap-world/openmap',
    name => /^OpenMap-.*-forever\.zip$/i.test(name)
  );

  // 旧的整包产物必须清掉：任何 >25 MiB 的文件都会让整次 Pages 部署失败
  const legacyOutPath = path.join(OUTPUT_DIR, 'openmap.zip');
  if (fs.existsSync(legacyOutPath)) {
    fs.unlinkSync(legacyOutPath);
  }

  const cachePath = path.join(UPSTREAM_CACHE_DIR, 'openmap-forever.zip');
  const cacheTagPath = `${cachePath}.tag`;
  const cacheSourcePath = `${cachePath}.source`;
  const readCacheTag = () =>
    fs.existsSync(cacheTagPath) ? fs.readFileSync(cacheTagPath, 'utf-8').trim() : '';
  const readCacheSource = () =>
    fs.existsSync(cacheSourcePath) ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() : '';

  let buf = null;
  let tag = latest?.tag || fallbackTag;
  let sourceUrl = latest?.url || fallbackUrl;
  let fromCache = false;

  if (latest?.url) {
    // 198 MB 的包在每次构建都重下太浪费：tag 相同则直接复用 .cache 里的上游原包
    if (readCacheTag() === latest.tag && fs.existsSync(cachePath)) {
      buf = fs.readFileSync(cachePath);
      sourceUrl = readCacheSource() || latest.url;
      fromCache = true;
      console.log(`[Cache Hit] openmap ${latest.tag} (${(buf.length / 1048576).toFixed(1)} MB)`);
    } else {
      try {
        // 注意：先只读进内存，校验通过之后才覆盖缓存，避免坏包把上一份有效缓存顶掉
        buf = await downloadBuffer(latest.url);
      } catch (e) {
        if (fs.existsSync(cachePath)) {
          console.warn(`[Warn] 上游 ${latest.tag} 下载失败（${e.message}），改用缓存的上游包`);
          buf = fs.readFileSync(cachePath);
          tag = readCacheTag() || fallbackTag;
          sourceUrl = readCacheSource() || fallbackUrl;
          fromCache = true;
        } else {
          throw new Error(
            `OpenMap ${latest.tag} 下载失败（${e.message}），且本地没有可用缓存；` +
              '所有插件必须托管在本站 Pages 上，拒绝回退到 GitHub 外部下载'
          );
        }
      }
    }
  } else if (fs.existsSync(cachePath)) {
    // 查询失败但本地有上次的完整包：用它重建分片，绝不把版本清单指回 GitHub
    console.warn('[Warn] 无法查询 OpenMap 最新版本，改用本地缓存的上游包重建分片');
    buf = fs.readFileSync(cachePath);
    tag = readCacheTag() || fallbackTag;
    sourceUrl = readCacheSource() || fallbackUrl;
    fromCache = true;
  } else {
    throw new Error(
      '无法查询 OpenMap 最新版本，且本地缓存中没有 openmap-forever.zip；' +
        '所有插件必须托管在本站 Pages 上，拒绝回退到 GitHub 外部下载'
    );
  }

  // 发布前把整包读一遍（checkCRC32 会逐条校验 CRC）：上游返回 HTML 错误页、
  // 或者包内有损坏条目，都不能变成用户下载的分片
  let zip = null;
  try {
    zip = await JSZip.loadAsync(buf, { checkCRC32: true });
  } catch (e) {
    if (!fromCache && fs.existsSync(cachePath)) {
      const cached = fs.readFileSync(cachePath);
      try {
        zip = await JSZip.loadAsync(cached, { checkCRC32: true });
        console.warn(`[Warn] 上游返回的包校验失败（${e.message}），改用缓存的上游包`);
        buf = cached;
        tag = readCacheTag() || fallbackTag;
        sourceUrl = readCacheSource() || fallbackUrl;
        fromCache = true;
      } catch (cacheError) {
        for (const bad of [cachePath, cacheTagPath, cacheSourcePath]) {
          try {
            if (fs.existsSync(bad)) fs.unlinkSync(bad);
          } catch {
            // 清理失败不掩盖主错误
          }
        }
        throw new Error(
          `OpenMap 上游与本地上游缓存都不是有效 ZIP（${e.message} / ${cacheError.message}），已清除缓存`
        );
      }
    } else {
      for (const bad of [cachePath, cacheTagPath, cacheSourcePath]) {
        try {
          if (fs.existsSync(bad)) fs.unlinkSync(bad);
        } catch {
          // 同上
        }
      }
      throw new Error(
        `OpenMap 上游返回的内容不是有效 ZIP（${e.message}），已清除缓存；请稍后重试，或手动放置 .cache/upstream-addons/openmap-forever.zip`
      );
    }
  }

  // 校验通过的才写回缓存
  if (!fromCache) {
    try {
      fs.mkdirSync(UPSTREAM_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cachePath, buf);
      fs.writeFileSync(cacheTagPath, tag, 'utf-8');
      fs.writeFileSync(cacheSourcePath, sourceUrl, 'utf-8');
    } catch (e) {
      console.warn(`[Warn] 写入 OpenMap 上游缓存失败：${e.message}`);
    }
  }

  let version = tag;
  try {
    version = (await readTocVersion(zip, 'OpenMap/OpenMap.toc')) || tag;
  } catch (e) {
    // ZIP 有效但读不到 TOC：退回 Release tag，不影响分片发布
    console.warn(`[Warn] 读取 OpenMap TOC 版本失败（${e.message}），改用 Release tag: ${tag}`);
  }

  const manifest = writeOpenMapChunks(buf, version, sourceUrl);
  recordBundledVersion('openmap', version, '/addons/openmap/parts.json');
  console.log(
    `[✓] openmap => ${version}：${manifest.chunks.length} 个内容定义块，共 ${(manifest.totalSize / 1048576).toFixed(1)} MB（Pages 单文件上限 25 MiB）`
  );
}

// ---------------------------------------------------------------------------
// 10. SpellActivationOverlay (WoW Forever & Classic Proc Alerts)
// ---------------------------------------------------------------------------
async function processSpellActivationOverlay() {
  let url = 'https://github.com/ennvina/spellactivationoverlay/releases/download/v2.9.1/SpellActivationOverlay-2.9.1-universal.zip';
  const latest = await getLatestGitHubRelease('ennvina/spellactivationoverlay', name => name.endsWith('-universal.zip'));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'spellactivationoverlay.zip');
  const buf = await downloadBuffer(url, 'spellactivationoverlay.zip');
  const zip = await JSZip.loadAsync(buf);
  const foreverVersion = await readTocVersion(zip, 'SpellActivationOverlay/SpellActivationOverlay_Forever.toc');
  if (!foreverVersion) {
    throw new Error(`SpellActivationOverlay ZIP 缺少 SpellActivationOverlay_Forever.toc: ${url}`);
  }
  fs.writeFileSync(outPath, buf);
  recordBundledVersion('spellactivationoverlay', foreverVersion, url);
  console.log(`[✓] spellactivationoverlay.zip saved (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 11. Fogger (Volumetric Fog & Clutter Remover for WoW Forever)
// ---------------------------------------------------------------------------
async function processFogger() {
  let url = 'https://edge.forgecdn.net/files/9870/861/Fogger-3.3.1.zip';
  const latest = await getLatestCurseForgeFile(
    1809828,
    (name, file) =>
      /^Fogger-[\d.]+\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'fogger.zip');
  const buf = await downloadBuffer(url, 'fogger.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Injecting full zhCN localization for Fogger...');
  await patchFogger(zip);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('fogger', await readTocVersion(zip, 'Fogger/Fogger.toc'), url);
  console.log(`[✓] fogger.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 12. Layer Anarchy (Cross-Network Layer Swapper for WoW Forever)
// ---------------------------------------------------------------------------
async function processLayerAnarchy() {
  let url = 'https://github.com/srhinos/LayerAnarchy/releases/download/v0.2.4/LayerAnarchy-v0.2.4-forever.zip';
  const latest = await getLatestGitHubRelease('srhinos/LayerAnarchy', name => /^LayerAnarchy-.*-forever\.zip$/i.test(name));
  if (latest?.url) url = latest.url;

  const outPath = path.join(OUTPUT_DIR, 'layer-anarchy.zip');
  const buf = await downloadBuffer(url, 'layer-anarchy.zip');
  const zip = await JSZip.loadAsync(buf);

  console.log('Injecting full zhCN localization for Layer Anarchy...');
  await patchLayerAnarchy(zip);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('layer-anarchy', await readTocVersion(zip, 'LayerAnarchy/LayerAnarchy.toc'), url);
  console.log(`[✓] layer-anarchy.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 13. ChatScrub (聊天刷屏过滤 for WoW Forever)
// ---------------------------------------------------------------------------
async function processChatScrub() {
  const cacheName = 'chatscrub.zip';
  const CF_PROJECT_ID = 1760465;
  const fallbackUrl = 'https://github.com/Sharpened-Banana/ChatScrub/releases/download/v1.3.2/ChatScrub-v1.3.2.zip';
  const latestGithub = await getLatestGitHubRelease(
    'Sharpened-Banana/ChatScrub',
    name => /^ChatScrub-.*\.zip$/i.test(name)
  );

  const candidates = [];
  if (latestGithub?.url) {
    candidates.push({ label: 'GitHub release', url: latestGithub.url });
  }

  const latestCf = await getLatestCurseForgeFile(
    CF_PROJECT_ID,
    (name, file) =>
      /^ChatScrub-.*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );
  if (latestCf?.url) {
    candidates.push({ label: 'CurseForge release', url: latestCf.url });
  }

  candidates.push({ label: 'fallback release', url: fallbackUrl });

  // 先下载并验证 ZIP 与必要文件（patchChatScrub 会校验 .toc、Locales.lua 等），
  // 全部通过后再写入上游缓存，避免 HTTP 200 错误页或残包污染有效缓存。
  async function tryLoadCandidate(candidateUrl) {
    const rawBuf = await downloadBuffer(candidateUrl);
    const parsedZip = await JSZip.loadAsync(rawBuf, { checkCRC32: true });
    console.log('Injecting zhCN localization for ChatScrub...');
    await patchChatScrub(parsedZip);
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { zip: parsedZip, sourceUrl: candidateUrl };
  }

  let loaded = null;
  let lastError = null;
  const triedUrls = new Set();

  for (const { label, url } of candidates) {
    if (!url || triedUrls.has(url)) continue;
    triedUrls.add(url);
    try {
      loaded = await tryLoadCandidate(url);
      console.log(`[ChatScrub] Loaded from ${label}`);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] ChatScrub ${label} failed (${err.message}), trying next source...`);
    }
  }

  if (!loaded) {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) {
      throw lastError || new Error('ChatScrub download failed and no upstream cache is available');
    }
    console.log(`[Cache Fallback] All remote sources failed, using cached upstream: ${cachePath}`);
    const cachedZip = await JSZip.loadAsync(fs.readFileSync(cachePath), { checkCRC32: true });
    console.log('Injecting zhCN localization for ChatScrub...');
    await patchChatScrub(cachedZip);
    const cachedSource = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    loaded = { zip: cachedZip, sourceUrl: cachedSource };
  }

  const outPath = path.join(OUTPUT_DIR, 'chatscrub.zip');
  const outBuf = await loaded.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion('chatscrub', await readTocVersion(loaded.zip, 'ChatScrub/ChatScrub.toc'), loaded.sourceUrl);
  console.log(`[✓] chatscrub.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 14. 巫妖王的无限隐藏任务 (本仓库 addons/WoWF)
// ---------------------------------------------------------------------------
async function processWoWF() {
  const { version } = await buildWoWFAddon(OUTPUT_DIR);
  recordBundledVersion('wowf', version, 'addons/WoWF');
}

// ---------------------------------------------------------------------------
// 15. Forever Cleanse (解除诅咒 / 驱散 for WoW Forever)
// ---------------------------------------------------------------------------
async function processForeverCleanse() {
  const cacheName = 'forever-cleanse.zip';
  // CurseForge 项目 1817840；上游只发 beta（releaseType 2）并把 1.60.1 写进 gameVersionTypeIds
  const CF_PROJECT_ID = 1817840;
  // 不写死任何「已知版本」兜底地址：否则一次网络抖动就会把很久以前的包当成最新版发布上线。
  // 全部远端源都失败时交给 downloadBuffer 的上游缓存回退（保留它真实的版本号）。

  // 优先 CurseForge：发行包已经是 ForeverCleanse/ 标准结构（0.26 MB），且带上游的正式构建
  const candidates = [];
  const latestCf = await getLatestCurseForgeFile(
    CF_PROJECT_ID,
    (name, file) =>
      /^ForeverCleanse.*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID)),
    { allowBeta: true }
  );
  if (latestCf?.url) {
    candidates.push({ label: 'CurseForge', url: latestCf.url });
  }

  // 其次 GitHub 发版标签：仓库是 addon/ForeverCleanse 布局，源码包需重定根与裁剪（8 MB → 0.54 MB）
  const latestTag = await getLatestGitHubTag('Stalioot/forever-cleanse', name => /^cf\/v\d/.test(name));
  if (latestTag) {
    candidates.push({
      label: `GitHub tag ${latestTag}`,
      url: `https://github.com/Stalioot/forever-cleanse/archive/refs/tags/${latestTag}.zip`,
    });
  }

  const tryLoadCandidate = async (candidateUrl) => {
    const rawBuf = await downloadBuffer(candidateUrl);
    const parsedZip = await JSZip.loadAsync(rawBuf, { checkCRC32: true });
    const { moved, dropped } = await patchForeverCleanse(parsedZip);
    if (moved.length > 0) {
      console.log(`[Forever Cleanse] Re-rooted ${moved.length} entries into ${path.basename(candidateUrl)}`);
    }
    if (dropped.length > 0) {
      console.log(`[Forever Cleanse] Dropped ${dropped.length} files outside the addon folder`);
    }
    // 只缓存「验证通过」的原始上游包：cache fallback 时会重新打补丁，
    // 若缓存已打过补丁，重定根/词条替换就成了重复注入
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { zip: parsedZip, sourceUrl: candidateUrl };
  };

  let loaded = null;
  let lastError = null;
  const triedUrls = new Set();

  for (const { label, url } of candidates) {
    if (!url || triedUrls.has(url)) continue;
    triedUrls.add(url);
    try {
      loaded = await tryLoadCandidate(url);
      console.log(`[Forever Cleanse] Loaded from ${label}`);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] Forever Cleanse ${label} failed (${err.message}), trying next source...`);
    }
  }

  if (!loaded) {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) {
      throw lastError || new Error('Forever Cleanse download failed and no upstream cache is available');
    }
    console.log(`[Cache Fallback] All remote sources failed, using cached upstream: ${cachePath}`);
    const cachedZip = await JSZip.loadAsync(fs.readFileSync(cachePath), { checkCRC32: true });
    await patchForeverCleanse(cachedZip);
    const cachedSource = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    loaded = { zip: cachedZip, sourceUrl: cachedSource };
  }

  const outPath = path.join(OUTPUT_DIR, 'forever-cleanse.zip');
  const outBuf = await loaded.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion(
    'forever-cleanse',
    await readTocVersion(loaded.zip, 'ForeverCleanse/ForeverCleanse.toc'),
    loaded.sourceUrl
  );
  console.log(`[✓] forever-cleanse.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 16. TargetPanel (紧凑目标与焦点面板 for WoW Forever)
// ---------------------------------------------------------------------------
async function processTargetPanel() {
  const cacheName = 'target-panel.zip';
  const CF_PROJECT_ID = 1711529;

  const candidates = [];
  const latestCf = await getLatestCurseForgeFile(
    CF_PROJECT_ID,
    (name, file) =>
      /^TargetPanel-.*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );
  if (latestCf?.url) {
    candidates.push({ label: 'CurseForge', url: latestCf.url });
  }

  const tryLoadCandidate = async (candidateUrl) => {
    const rawBuf = await downloadBuffer(candidateUrl);
    const parsedZip = await JSZip.loadAsync(rawBuf, { checkCRC32: true });
    await patchTargetPanel(parsedZip);
    // 只缓存「验证通过」的原始上游包：cache fallback 时会重新打补丁
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { zip: parsedZip, sourceUrl: candidateUrl };
  };

  let loaded = null;
  let lastError = null;
  const triedUrls = new Set();

  for (const { label, url } of candidates) {
    if (!url || triedUrls.has(url)) continue;
    triedUrls.add(url);
    try {
      loaded = await tryLoadCandidate(url);
      console.log(`[TargetPanel] Loaded from ${label}`);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] TargetPanel ${label} failed (${err.message}), trying next source...`);
    }
  }

  if (!loaded) {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) {
      throw lastError || new Error('TargetPanel download failed and no upstream cache is available');
    }
    console.log(`[Cache Fallback] All remote sources failed, using cached upstream: ${cachePath}`);
    const cachedZip = await JSZip.loadAsync(fs.readFileSync(cachePath), { checkCRC32: true });
    await patchTargetPanel(cachedZip);
    const cachedSource = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    loaded = { zip: cachedZip, sourceUrl: cachedSource };
  }

  const outPath = path.join(OUTPUT_DIR, 'target-panel.zip');
  const outBuf = await loaded.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion(
    'target-panel',
    await readTocVersion(loaded.zip, 'TargetPanel/TargetPanel.toc'),
    loaded.sourceUrl
  );
  console.log(`[✓] target-panel.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 17. TinyInspect (装备列表与装等观察 for WoW Forever)
// ---------------------------------------------------------------------------
async function processTinyInspect() {
  const cacheName = 'tinyinspect.zip';
  const CF_PROJECT_ID = 1848461;

  const candidates = [];
  const latestCf = await getLatestCurseForgeFile(
    CF_PROJECT_ID,
    (name, file) =>
      /^TinyInspect.*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );
  if (latestCf?.url) {
    candidates.push({ label: 'CurseForge', url: latestCf.url });
  }

  const tryLoadCandidate = async (candidateUrl) => {
    const rawBuf = await downloadBuffer(candidateUrl);
    const parsedZip = await JSZip.loadAsync(rawBuf, { checkCRC32: true });
    await patchTinyInspect(parsedZip);
    // 只缓存「验证通过」的原始上游包：cache fallback 时会重新打补丁
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { zip: parsedZip, sourceUrl: candidateUrl };
  };

  let loaded = null;
  let lastError = null;
  const triedUrls = new Set();

  for (const { label, url } of candidates) {
    if (!url || triedUrls.has(url)) continue;
    triedUrls.add(url);
    try {
      loaded = await tryLoadCandidate(url);
      console.log(`[TinyInspect] Loaded from ${label}`);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] TinyInspect ${label} failed (${err.message}), trying next source...`);
    }
  }

  if (!loaded) {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) {
      throw lastError || new Error('TinyInspect download failed and no upstream cache is available');
    }
    console.log(`[Cache Fallback] All remote sources failed, using cached upstream: ${cachePath}`);
    const cachedZip = await JSZip.loadAsync(fs.readFileSync(cachePath), { checkCRC32: true });
    await patchTinyInspect(cachedZip);
    const cachedSource = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    loaded = { zip: cachedZip, sourceUrl: cachedSource };
  }

  const outPath = path.join(OUTPUT_DIR, 'tinyinspect.zip');
  const outBuf = await loaded.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion(
    'tinyinspect',
    await readTocVersion(loaded.zip, 'TinyInspect/TinyInspect.toc'),
    loaded.sourceUrl
  );
  console.log(`[✓] tinyinspect.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 18. TomTom (坐标与路径点导航)
// ---------------------------------------------------------------------------
async function processTomTom() {
  const cacheName = 'tomtom.zip';
  const CF_PROJECT_ID = 18808;

  const candidates = [];
  const latestCf = await getLatestCurseForgeFile(
    CF_PROJECT_ID,
    (name, file) =>
      /^TomTom-.*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) || file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );
  if (latestCf?.url) {
    candidates.push({ label: 'CurseForge', url: latestCf.url });
  }

  const tryLoadCandidate = async (candidateUrl) => {
    const rawBuf = await downloadBuffer(candidateUrl);
    const parsedZip = await JSZip.loadAsync(rawBuf, { checkCRC32: true });
    await patchTomTom(parsedZip);
    // 只缓存「验证通过」的原始上游包：cache fallback 时会重新打补丁
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { zip: parsedZip, sourceUrl: candidateUrl };
  };

  let loaded = null;
  let lastError = null;
  const triedUrls = new Set();

  for (const { label, url } of candidates) {
    if (!url || triedUrls.has(url)) continue;
    triedUrls.add(url);
    try {
      loaded = await tryLoadCandidate(url);
      console.log(`[TomTom] Loaded from ${label}`);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] TomTom ${label} failed (${err.message}), trying next source...`);
    }
  }

  if (!loaded) {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) {
      throw lastError || new Error('TomTom download failed and no upstream cache is available');
    }
    console.log(`[Cache Fallback] All remote sources failed, using cached upstream: ${cachePath}`);
    const cachedZip = await JSZip.loadAsync(fs.readFileSync(cachePath), { checkCRC32: true });
    await patchTomTom(cachedZip);
    const cachedSource = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    loaded = { zip: cachedZip, sourceUrl: cachedSource };
  }

  const outPath = path.join(OUTPUT_DIR, 'tomtom.zip');
  const outBuf = await loaded.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  fs.writeFileSync(outPath, outBuf);
  recordBundledVersion(
    'tomtom',
    await readTocVersion(loaded.zip, 'TomTom/TomTom.toc'),
    loaded.sourceUrl
  );
  console.log(`[✓] tomtom.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------------------
// 19-22. 打副本核心插件（首领警报 / 伤害统计 / 仇恨监视，官方 Forever 适配）
// ---------------------------------------------------------------------------

/**
 * 解析最新 GitHub Release 资产地址；API 不可用时退回固定发布地址。
 * @param {string} repo
 * @param {(name: string) => boolean} assetMatch
 * @param {string} fallbackUrl
 * @returns {Promise<string>}
 */
async function resolveGitHubReleaseAsset(repo, assetMatch, fallbackUrl) {
  const latest = await getLatestGitHubRelease(repo, assetMatch);
  return latest?.url || fallbackUrl;
}

/**
 * 从原始上游字节加载 ZIP 并校验 CRC，损坏包不参与合并。
 * @param {Buffer} rawBuf
 * @param {string} label
 * @returns {Promise<JSZip>}
 */
async function loadUpstreamZip(rawBuf, label) {
  try {
    return await JSZip.loadAsync(rawBuf, { checkCRC32: true });
  } catch (err) {
    throw new Error(`${label} 上游包不是有效的 ZIP：${err.message}`);
  }
}

/**
 * 写出按固定压缩参数生成的最终插件包。
 * @param {JSZip} zip
 * @returns {Promise<Buffer>}
 */
async function generateBundledZip(zip) {
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

// 19. BigWigs：主程序 + 官方 BigWigs_Forever 首领模块
async function processBigWigs() {
  const coreUrl = await resolveGitHubReleaseAsset(
    'BigWigsMods/BigWigs',
    name => /^BigWigs-v[\d.]+\.zip$/i.test(name),
    'https://github.com/BigWigsMods/BigWigs/releases/download/v433/BigWigs-v433.zip'
  );
  const foreverUrl = await resolveGitHubReleaseAsset(
    'BigWigsMods/BigWigs_Forever',
    name => /^BigWigs_Forever-.*-forever\.zip$/i.test(name),
    'https://github.com/BigWigsMods/BigWigs_Forever/releases/download/v12.1.19/BigWigs_Forever-v12.1.19-forever.zip'
  );

  const [coreBuf, foreverBuf] = await Promise.all([
    downloadBuffer(coreUrl, 'bigwigs-core.zip'),
    downloadBuffer(foreverUrl, 'bigwigs-forever.zip'),
  ]);
  const coreZip = await loadUpstreamZip(coreBuf, 'BigWigs');
  const foreverZip = await loadUpstreamZip(foreverBuf, 'BigWigs_Forever');

  const pack = new JSZip();
  const coreStats = await copyZipFolders(pack, coreZip, BIGWIGS_CORE_FOLDERS);
  const foreverStats = await copyZipFolders(pack, foreverZip, BIGWIGS_FOREVER_FOLDERS);
  await validateRaidAddonPack('bigwigs', pack);

  const outBuf = await generateBundledZip(pack);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'bigwigs.zip'), outBuf);
  const coreVersion = await readTocVersion(pack, 'BigWigs/BigWigs.toc');
  // 版本清单/更新检测只认实际主 TOC 的版本；Forever 模块版本仅用于日志，避免与线上校验契约不一致
  const foreverVersion = await readTocVersion(pack, 'BigWigs_Forever/BigWigs_Forever.toc');
  recordBundledVersion(
    'bigwigs',
    coreVersion,
    `${coreBuf.sourceUrl || coreUrl} + ${foreverBuf.sourceUrl || foreverUrl}`
  );
  console.log(
    `[BigWigs] ${coreVersion} + Forever ${foreverVersion}：核心 ${coreStats.files} 个文件 + Forever 模块 ${foreverStats.files} 个文件（跳过正式服模块 ${coreStats.skipped} 个文件）`
  );
  console.log(`[✓] bigwigs.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// 20. Deadly Boss Mods：核心 + 官方 DBM-Vanilla_Forever（含 Forever / Vanilla 团本与世界首领）
async function processDBM() {
  const coreUrl = await resolveGitHubReleaseAsset(
    'DeadlyBossMods/DeadlyBossMods',
    name => /^DBM-Core-.*\.zip$/i.test(name),
    'https://github.com/DeadlyBossMods/DeadlyBossMods/releases/download/12.1.30/DBM-Core-12.1.30.zip'
  );
  const vanillaUrl = await resolveGitHubReleaseAsset(
    'DeadlyBossMods/DBM-Vanilla',
    name => /^DBM-Vanilla_Forever-.*\.zip$/i.test(name),
    'https://github.com/DeadlyBossMods/DBM-Vanilla/releases/download/r847/DBM-Vanilla_Forever-r847.zip'
  );

  const [coreBuf, vanillaBuf] = await Promise.all([
    downloadBuffer(coreUrl, 'dbm-core.zip'),
    downloadBuffer(vanillaUrl, 'dbm-vanilla-forever.zip'),
  ]);
  const coreZip = await loadUpstreamZip(coreBuf, 'DBM-Core');
  const vanillaZip = await loadUpstreamZip(vanillaBuf, 'DBM-Vanilla_Forever');

  const pack = new JSZip();
  const coreStats = await copyZipFolders(pack, coreZip, DBM_CORE_FOLDERS);
  const vanillaStats = await copyZipFolders(pack, vanillaZip, DBM_FOREVER_FOLDERS);
  await validateRaidAddonPack('dbm', pack);

  const outBuf = await generateBundledZip(pack);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'dbm.zip'), outBuf);
  const coreVersion = await readTocVersion(pack, 'DBM-Core/DBM-Core.toc');
  const vanillaVersion = await readTocVersion(pack, 'DBM-Raids-Forever/DBM-Raids-Forever.toc');
  recordBundledVersion(
    'dbm',
    coreVersion,
    `${coreBuf.sourceUrl || coreUrl} + ${vanillaBuf.sourceUrl || vanillaUrl}`
  );
  console.log(
    `[DBM] ${coreVersion} + Forever ${vanillaVersion}：核心 ${coreStats.files} 个文件 + Forever 模块 ${vanillaStats.files} 个文件（跳过正式服模块 ${coreStats.skipped} 个文件）`
  );
  console.log(`[✓] dbm.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// 21. Details! Damage Meter：CurseForge 官方包（含 Details_Camelot.toc 与官方扩展模块）
async function processDetails() {
  const cacheName = 'details.zip';
  const FALLBACK_URL =
    'https://edge.forgecdn.net/files/10187/926/Details-Details.20261210.15472.172.zip';
  const latestCf = await getLatestCurseForgeFile(
    61284,
    (name, file) =>
      /^Details-Details\..*\.zip$/i.test(name) &&
      (!Array.isArray(file?.gameVersionTypeIds) ||
        file.gameVersionTypeIds.includes(FOREVER_GAME_VERSION_TYPE_ID))
  );

  const primaryUrl = latestCf?.url || FALLBACK_URL;
  let rawBuf;
  let sourceUrl = primaryUrl;
  try {
    rawBuf = await downloadBuffer(primaryUrl, cacheName);
    sourceUrl = rawBuf.sourceUrl || primaryUrl;
  } catch (primaryErr) {
    if (primaryUrl === FALLBACK_URL) throw primaryErr;
    console.warn(`[Warn] Details! 最新版下载失败（${primaryErr.message}），尝试固定兜底地址`);
    rawBuf = await downloadBuffer(FALLBACK_URL, cacheName);
    sourceUrl = rawBuf.sourceUrl || FALLBACK_URL;
  }

  const pack = await loadUpstreamZip(rawBuf, 'Details!');
  await validateRaidAddonPack('details', pack);
  const outBuf = await generateBundledZip(pack);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'details.zip'), outBuf);
  recordBundledVersion(
    'details',
    await readTocVersion(pack, 'Details/Details_Camelot.toc'),
    sourceUrl
  );
  console.log(`[✓] details.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

// 22. ThreatClassic2：官方 GitHub Release 的 -forever 专用资产
async function processThreatClassic2() {
  const cacheName = 'threatclassic2.zip';
  const url = await resolveGitHubReleaseAsset(
    'dfherr/ThreatClassic2',
    name => /^ThreatClassic2-.*-forever\.zip$/i.test(name),
    'https://github.com/dfherr/ThreatClassic2/releases/download/2.80/ThreatClassic2-2.80-forever.zip'
  );
  const rawBuf = await downloadBuffer(url, cacheName);
  const pack = await loadUpstreamZip(rawBuf, 'ThreatClassic2');
  await validateRaidAddonPack('threatclassic2', pack);
  const outBuf = await generateBundledZip(pack);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'threatclassic2.zip'), outBuf);
  recordBundledVersion(
    'threatclassic2',
    await readTocVersion(pack, 'ThreatClassic2/ThreatClassic2.toc'),
    rawBuf.sourceUrl || url
  );
  console.log(
    `[✓] threatclassic2.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`
  );
}

// 23. GSE (Gnome Sequencer Enhanced)：GitHub 官方正式版（含 GSE + GSE_GUI，原生支持 16001 与官方简中）
async function processGSE() {
  const cacheName = 'gse.zip';
  const FALLBACK_URL =
    'https://github.com/TimothyLuke/GSE-Advanced-Macro-Compiler/releases/download/3.3.44/GSE-3.3.44.zip';

  const latest = await getLatestGitHubRelease(
    'TimothyLuke/GSE-Advanced-Macro-Compiler',
    name => /^GSE-[\d.]+\.zip$/i.test(name)
  );

  const tryRemote = async (candidateUrl) => {
    // 不传 cacheName：先通过完整 ZIP 与 patchGse 校验后再写入原始上游缓存，避免坏包覆盖好缓存
    const rawBuf = await downloadBuffer(candidateUrl);
    const pack = await loadUpstreamZip(rawBuf, 'GSE');
    const { tocVersion } = await patchGse(pack);
    writeUpstreamCache(cacheName, rawBuf, candidateUrl);
    return { pack, tocVersion, sourceUrl: candidateUrl };
  };

  const tryCache = async () => {
    const cachePath = path.join(UPSTREAM_CACHE_DIR, cacheName);
    const cacheSourcePath = `${cachePath}.source`;
    if (!fs.existsSync(cachePath)) return null;
    const pack = await loadUpstreamZip(fs.readFileSync(cachePath), 'GSE');
    const { tocVersion } = await patchGse(pack);
    const sourceUrl = fs.existsSync(cacheSourcePath)
      ? fs.readFileSync(cacheSourcePath, 'utf-8').trim() || 'cache://unknown'
      : 'cache://unknown';
    return { pack, tocVersion, sourceUrl };
  };

  let loaded = null;
  let lastError = null;

  if (latest?.url) {
    try {
      loaded = await tryRemote(latest.url);
    } catch (err) {
      lastError = err;
      console.warn(`[Warn] GSE 最新版校验/下载失败（${err.message}），尝试回退到已校验缓存...`);
    }
  } else {
    console.warn('[Warn] GSE: 查不到最新 GitHub Release，优先尝试已校验的本地上游缓存...');
  }

  // 查询失败或最新版校验失败时，优先复用此前已校验通过的本地缓存，避免把较新缓存回退到固定兜底版本
  if (!loaded) {
    try {
      const cached = await tryCache();
      if (cached) {
        console.log(`[Cache Fallback] GSE using validated upstream cache: ${cached.sourceUrl}`);
        loaded = cached;
      }
    } catch (cacheErr) {
      lastError = cacheErr;
      console.warn(`[Warn] GSE 本地缓存校验失败（${cacheErr.message}）`);
    }
  }

  // 冷缓存（无可用本地缓存）时才回退到固定兜底版本
  if (!loaded && latest?.url !== FALLBACK_URL) {
    try {
      loaded = await tryRemote(FALLBACK_URL);
    } catch (err) {
      lastError = err;
    }
  }

  if (!loaded) {
    throw lastError || new Error('GSE download/validation failed and no usable cache is available');
  }

  const outBuf = await generateBundledZip(loaded.pack);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'gse.zip'), outBuf);
  recordBundledVersion(
    'gse',
    loaded.tocVersion || (await readTocVersion(loaded.pack, 'GSE/GSE.toc')),
    loaded.sourceUrl
  );
  console.log(
    `[✓] gse.zip generated (${(outBuf.length / (1024 * 1024)).toFixed(2)} MB)`
  );
}

async function ensureClientBinaries() {
  const downloadsDir = path.resolve('public/downloads');
  if (!fs.existsSync(downloadsDir)) {
    fs.mkdirSync(downloadsDir, { recursive: true });
  }

  const exePath = path.join(downloadsDir, 'WoW-Addon-Manager.exe');
  const dmgPath = path.join(downloadsDir, 'WoW-Addon-Manager.dmg');

  if (!fs.existsSync(exePath) || fs.statSync(exePath).size < 1000000) {
    console.log('Fetching WoW-Addon-Manager.exe from latest release...');
    try {
      const latest = await getLatestGitHubRelease('lich-wang/wow-addon-web', name => name === 'WoW-Addon-Manager.exe');
      const url = latest?.url || 'https://github.com/lich-wang/wow-addon-web/releases/download/v1.0.5/WoW-Addon-Manager.exe';
      const buf = await downloadBuffer(url);
      fs.writeFileSync(exePath, buf);
      console.log(`[✓] WoW-Addon-Manager.exe saved (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
    } catch (e) {
      console.warn('Failed to fetch WoW-Addon-Manager.exe:', e.message);
    }
  }

  if (!fs.existsSync(dmgPath) || fs.statSync(dmgPath).size < 1000000) {
    console.log('Fetching WoW-Addon-Manager.dmg from latest release...');
    try {
      const latest = await getLatestGitHubRelease('lich-wang/wow-addon-web', name => name.endsWith('.dmg'));
      const url = latest?.url || 'https://github.com/lich-wang/wow-addon-web/releases/download/v1.0.5/WoW-Addon-Manager_1.0.5_universal.dmg';
      const buf = await downloadBuffer(url);
      fs.writeFileSync(dmgPath, buf);
      console.log(`[✓] WoW-Addon-Manager.dmg saved (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
    } catch (e) {
      console.warn('Failed to fetch WoW-Addon-Manager.dmg:', e.message);
    }
  }
}

/**
 * 统一收尾所有即将发布的插件包：补齐 Forever / Camelot flavor 清单并校验清单与文件一致
 * 任何插件包的清单引用缺失文件、或两份 flavor 清单不一致，都会让构建直接失败，
 * 避免再把「代码已升级、清单还是旧版」的包发布出去。
 * @param {string[]} [fileNames] 只处理指定 zip 文件名；省略时处理 OUTPUT_DIR 下全部 zip
 */
async function finalizeBundledTocs(fileNames) {
  const targets = fileNames ?? fs.readdirSync(OUTPUT_DIR).filter(name => name.toLowerCase().endsWith('.zip'));
  let rewritten = 0;

  for (const name of targets) {
    const zipPath = path.join(OUTPUT_DIR, name);
    if (!fs.existsSync(zipPath)) continue;

    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
    const synced = await syncFlavorTocs(zip);
    const problems = await validateFlavorTocs(zip);
    if (problems.length > 0) {
      throw new Error(`[TOC] ${name} 清单校验未通过：\n  - ${problems.join('\n  - ')}`);
    }
    // 必须放在所有补丁 / syncFlavorTocs 之后：它们新写入的条目同样要固定时间戳。
    const datesChanged = normalizeZipEntryDates(zip);
    if (synced.length === 0 && !datesChanged) continue;

    const outBuf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });
    fs.writeFileSync(zipPath, outBuf);
    rewritten++;
    const notes = [];
    if (synced.length) notes.push(`补齐 flavor 清单 ${synced.join(', ')}`);
    if (datesChanged) notes.push('统一 ZIP 条目时间戳');
    console.log(`[TOC] ${name}: ${notes.join('；')}`);
  }

  for (const name of targets) {
    const zipPath = path.join(OUTPUT_DIR, name);
    if (!fs.existsSync(zipPath)) continue;
    const size = fs.statSync(zipPath).size;
    if (size > PAGES_MAX_FILE_BYTES) {
      throw new Error(
        `[Size] ${name} 为 ${(size / 1024 / 1024).toFixed(2)} MiB，超过 Cloudflare Pages 25 MiB 单文件上限，部署必然失败；` +
        `请先瘦身（例如去掉重复的 QuestieDB TOC 副本）或改走外部下载源`
      );
    }
  }

  if (rewritten > 0) {
    console.log(`[TOC] 已重写 ${rewritten} 个插件包，其余包清单与时间戳已规范`);
  }
}

async function main() {
  const onlyArg = process.argv.find(a => a.startsWith('--only='))?.split('=')[1];
  if (onlyArg === 'wowf') {
    await processWoWF();
    await finalizeBundledTocs(['wowf.zip']);
    writeBundledVersions();
    return;
  }
  if (onlyArg === 'questie' || onlyArg === 'questie-forever') {
    await processQuestieForever();
    await finalizeBundledTocs(['questie-forever.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['questie-forever'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'openmap') {
    await processOpenMap();
    await finalizeBundledTocs(['openmap.zip']);
    writeBundledVersions();
    return;
  }
  if (onlyArg === 'blackthornes' || onlyArg === 'blackthornes-tradeskills') {
    await processBlackthornes();
    await finalizeBundledTocs(['blackthornes-tradeskills.zip']);
    writeBundledVersions();
    return;
  }
  if (onlyArg === 'icehud') {
    await processIceHUD();
    await finalizeBundledTocs(['icehud.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['icehud'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'fogger') {
    await processFogger();
    await finalizeBundledTocs(['fogger.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['fogger'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'layer-anarchy' || onlyArg === 'layeranarchy') {
    await processLayerAnarchy();
    await finalizeBundledTocs(['layer-anarchy.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['layer-anarchy'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'chatscrub' || onlyArg === 'chat-scrub') {
    await processChatScrub();
    await finalizeBundledTocs(['chatscrub.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['chatscrub'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'forever-cleanse' || onlyArg === 'forevercleanse' || onlyArg === 'cleanse') {
    await processForeverCleanse();
    await finalizeBundledTocs(['forever-cleanse.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['forever-cleanse'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'target-panel' || onlyArg === 'targetpanel' || onlyArg === 'tp') {
    await processTargetPanel();
    await finalizeBundledTocs(['target-panel.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['target-panel'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'tinyinspect' || onlyArg === 'tiny-inspect' || onlyArg === 'ti') {
    await processTinyInspect();
    await finalizeBundledTocs(['tinyinspect.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['tinyinspect'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'tomtom') {
    await processTomTom();
    await finalizeBundledTocs(['tomtom.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['tomtom'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'bigwigs') {
    await processBigWigs();
    await finalizeBundledTocs(['bigwigs.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['bigwigs'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'dbm') {
    await processDBM();
    await finalizeBundledTocs(['dbm.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['dbm'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'details') {
    await processDetails();
    await finalizeBundledTocs(['details.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['details'], addonsDir: OUTPUT_DIR })));
    return;
  }
  if (onlyArg === 'threatclassic2' || onlyArg === 'tc2') {
    await processThreatClassic2();
    await finalizeBundledTocs(['threatclassic2.zip']);
    writeBundledVersions();
    console.log(
      describeHosting(verifyAddonHosting({ ids: ['threatclassic2'], addonsDir: OUTPUT_DIR }))
    );
    return;
  }
  if (onlyArg === 'gse') {
    await processGSE();
    await finalizeBundledTocs(['gse.zip']);
    writeBundledVersions();
    console.log(describeHosting(verifyAddonHosting({ ids: ['gse'], addonsDir: OUTPUT_DIR })));
    return;
  }

  console.log('=== Fetching & Bundling Curated Addons for wow.lich.tech ===');
  await ensureClientBinaries();
  await processSBF();
  await processBlackthornes();
  await processIceHUD();
  await processDungeonsForever();
  await processBagnon();
  await processLueur();
  await processQuestieForever();
  await processForeverMouseTooltip();
  await processOpenMap();
  await processSpellActivationOverlay();
  await processFogger();
  await processLayerAnarchy();
  await processChatScrub();
  await processForeverCleanse();
  await processTargetPanel();
  await processTinyInspect();
  await processTomTom();
  await processBigWigs();
  await processDBM();
  await processDetails();
  await processThreatClassic2();
  await processGSE();
  await processWoWF();
  await finalizeBundledTocs();
  writeBundledVersions();
  // 硬约束：每个插件的安装包都必须能在 public/ 下找到，绝不允许线上回退到外部下载源
  console.log(describeHosting(verifyAddonHosting({ ids: Object.keys(bundledVersions), addonsDir: OUTPUT_DIR })));
  console.log('=== All 23 Addons successfully bundled & localized into public/addons/ ===');
}

main().catch(err => {
  console.error('Build addons failed:', err);
  process.exit(1);
});
