import { posix } from 'node:path';

// 无限服客户端（1.60.1 / Interface 16001）同时认 Camelot 与 Forever 两种 flavor 后缀，
// 且 Camelot 的优先级更高——同一目录下只要存在 *_Camelot.toc，客户端就会优先用它。
// 上游插件包陆续停止附带 *_Camelot.toc，而网页端安装器只覆盖写入、不删除旧文件，
// 于是用户本地残留的旧版 Camelot 清单会压过新下载的代码：Questie 12.10.0 的清单缺
// Modules\Map\ProfessionStations.lua，配 12.12.0 的模块就让 OnLogin 直接 nil 报错。
//
// 这里对每个随网站分发的插件包做三件事，覆盖所有插件而不只是 Questie：
//   1) 对齐：任何 *_Forever.toc 都补一份内容完全一致的 *_Camelot.toc（缺失补建、内容不同覆盖），
//      反向也补齐（只有 Camelot 时补 Forever），保证客户端无论加载哪一份都是本期代码；
//   2) 对齐「文件夹同名清单」：见下方 PLAIN_TOC_MIRROR_FOLDERS 的说明；
//   3) 校验：所有 TOC 引用的文件必须真的在包里，且 Forever / Camelot 两份清单必须字节一致，
//      不满足就让 fetch-addons 构建失败，把「清单与代码漂移」挡在发布之前。

/** 客户端优先级更高的 flavor 后缀，以及需要与之一致的别名后缀 */
const CANONICAL_FLAVOR = 'Forever';
const CLIENT_PREFERRED_FLAVOR = 'Camelot';

/** 可能出现在 TOC 文件名里的 flavor 后缀（Questie 用 `_`，QuestieTrace 用 `-`） */
const FLAVOR_SUFFIX_RE = /^(.*)([_-])(Forever|Camelot)\.toc$/i;

/**
 * 匹配「插件目录名 + 分隔符 + Forever/Camelot」形式的 flavor 清单。
 * 必须校验前缀与目录名一致（忽略大小写），否则像 `GearInsight_Forever/GearInsight_Forever.toc`
 * 这样目录名本身就以 `_Forever` 结尾的普通同名清单会被误判成 flavor 清单，凭空生成一个
 * 客户端根本不会加载的 `GearInsight_Camelot.toc`。
 * @param {{ dir: string, file: string }} toc
 * @returns {RegExpMatchArray | null}
 */
function matchFlavorToc(toc) {
  const m = toc.file.match(FLAVOR_SUFFIX_RE);
  if (!m) return null;
  if (m[1].toLowerCase() !== toc.dir.toLowerCase()) return null;
  return m;
}

/**
 * 必须额外保留「文件夹同名清单」（`<Folder>/<Folder>.toc`）的插件目录。
 *
 * 背景：`QuestieDB.toc` 这个名字历史上出现过，而且在用户的 AddOns 目录里可能长期残留。
 * 客户端与本站自己的扫描器都优先按「文件夹同名」匹配 TOC（见 `src-tauri/src/bridge.rs`、
 * `agent/src/main.rs`、`agent/wow_agent.py` 里的 `format!("{}.toc", folder_name)`），
 * 而安装器只会「覆盖写入」、不删除旧文件（桌面端/助手的清理仍需 Rust 改动，
 * 见 issue #222）。因此只要包内**没有** `QuestieDB.toc`，用户本地那份陈旧残留就永远不会
 * 被覆盖 —— 它一直指向旧版行号/旧版引用清单，`QuestieDB` 于是加载失败，
 * 连带声明了 `Dependencies: QuestieDB` 的 WoWF 一起挂掉。
 *
 * 反过来说，只要包内带上与当期 `QuestieDB_Forever.toc` 字节一致的 `QuestieDB.toc`，
 * 任何一次覆盖安装都会把陈旧残留顶掉，无需依赖删除逻辑。
 *
 * 注意这里必须是**显式白名单**而不是「所有带 flavor 后缀的目录都补一份同名清单」：
 * - `Questie/Questie.toc` 是上游的「客户端不受支持」提示桩，与 `Questie_Forever.toc` 语义完全不同；
 * - `SpellActivationOverlay/SpellActivationOverlay.toc` 是一份 `## Interface: , , , , ,` 的通用清单，
 *   同样不该被 Forever 版覆盖。
 * 只有 QuestieDB 这种「上游只发 flavor 版、但历史上发过同名版、且同名版就是同一份数据」的目录才适用。
 */
const PLAIN_TOC_MIRROR_FOLDERS = ['QuestieDB'];

/**
 * 只看插件根目录下的 TOC（跳过 Libs/ 等子目录里的库内清单）
 * @param {import('jszip')} zip
 * @returns {Array<{ path: string, dir: string, file: string }>}
 */
function rootLevelTocs(zip) {
  const tocs = [];
  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const parts = entryPath.split('/');
    if (parts.length !== 2) continue;
    if (!/\.toc$/i.test(parts[1])) continue;
    tocs.push({ path: entryPath, dir: parts[0], file: parts[1] });
  }
  return tocs;
}

/**
 * 把 TOC 文件名里的 flavor 后缀换成另一个 flavor，保留原有的分隔符
 * @param {string} fileName
 * @param {'Forever'|'Camelot'} flavor
 * @returns {string|null}
 */
function replaceFlavor(fileName, flavor) {
  const m = fileName.match(FLAVOR_SUFFIX_RE);
  if (!m) return null;
  return `${m[1]}${m[2]}${flavor}.toc`;
}

/**
 * 在 zip 里按大小写不敏感方式定位同名条目（README 与 TOC 的大小写常来自不同来源）
 * @param {import('jszip')} zip
 * @param {string} entryPath
 * @returns {string|null}
 */
function findEntryIgnoreCase(zip, entryPath) {
  if (zip.file(entryPath)) return entryPath;
  const lower = entryPath.toLowerCase();
  for (const key of Object.keys(zip.files)) {
    if (key.toLowerCase() === lower) return key;
  }
  return null;
}

/**
 * 把 flavor 别名清单补成与权威清单字节一致（缺失补建、内容不同覆盖）
 * @param {import('jszip')} zip
 * @returns {Promise<string[]>} 实际写入的路径
 */
export async function syncFlavorTocs(zip) {
  const written = [];
  const tocs = rootLevelTocs(zip);

  // 第一轮：Forever 是权威版本，覆盖任何残留的 Camelot 清单
  const canonical = [];
  for (const toc of tocs) {
    const m = matchFlavorToc(toc);
    if (!m || m[3].toLowerCase() !== CANONICAL_FLAVOR.toLowerCase()) continue;
    canonical.push({ toc, targetFile: replaceFlavor(toc.file, CLIENT_PREFERRED_FLAVOR) });
  }

  for (const { toc, targetFile } of canonical) {
    const targetPath = `${toc.dir}/${targetFile}`;
    const sourceBuf = await zip.file(toc.path).async('nodebuffer');
    const existingPath = findEntryIgnoreCase(zip, targetPath);
    if (existingPath) {
      const existingBuf = await zip.file(existingPath).async('nodebuffer');
      if (existingBuf.equals(sourceBuf)) continue;
    }
    // JSZip 的条目名区分大小写：旧包里可能是 A_camelot.toc，直接写 A_Camelot.toc 会留下
    // 两条重复清单、旧的照样会被客户端加载，所以已有条目要按原路径覆盖
    const writePath = existingPath ?? targetPath;
    zip.file(writePath, sourceBuf);
    written.push(writePath);
  }

  // 第二轮：只有 Camelot 没有 Forever 的包，补一份 Forever，保证扫描器与客户端读到同一份清单
  const camelotOnly = [];
  for (const toc of tocs) {
    const m = matchFlavorToc(toc);
    if (!m || m[3].toLowerCase() !== CLIENT_PREFERRED_FLAVOR.toLowerCase()) continue;
    const counterpartFile = replaceFlavor(toc.file, CANONICAL_FLAVOR);
    // tocs 是同步前的快照，这里按当前 zip 状态判断是否已有 Forever
    if (findEntryIgnoreCase(zip, `${toc.dir}/${counterpartFile}`)) continue;
    camelotOnly.push({ toc, targetFile: counterpartFile });
  }

  for (const { toc, targetFile } of camelotOnly) {
    const source = zip.file(toc.path);
    if (!source) continue; // 第一轮可能刚把它替换掉
    const sourceBuf = await source.async('nodebuffer');
    zip.file(`${toc.dir}/${targetFile}`, sourceBuf);
    written.push(`${toc.dir}/${targetFile}`);
  }

  // 第三轮：白名单目录额外补一份「文件夹同名清单」，把用户本地可能残留的旧同名清单覆盖掉
  // （安装器只覆盖写入，不删除旧文件；同名清单缺失会让残留永久生效，见 PLAIN_TOC_MIRROR_FOLDERS）
  for (const folder of PLAIN_TOC_MIRROR_FOLDERS) {
    const sourcePath = findEntryIgnoreCase(zip, `${folder}/${folder}_${CANONICAL_FLAVOR}.toc`);
    if (!sourcePath) continue;
    const sourceBuf = await zip.file(sourcePath).async('nodebuffer');
    const plainPath = `${folder}/${folder}.toc`;
    const existingPath = findEntryIgnoreCase(zip, plainPath);
    if (existingPath) {
      const existingBuf = await zip.file(existingPath).async('nodebuffer');
      if (existingBuf.equals(sourceBuf)) continue;
    }
    const writePath = existingPath ?? plainPath;
    zip.file(writePath, sourceBuf);
    written.push(writePath);
  }

  return written;
}

/**
 * 解析 TOC 里声明要加载的文件（忽略注释与空行）
 * @param {string} tocText
 * @returns {string[]}
 */
function tocEntries(tocText) {
  const entries = [];
  for (const rawLine of tocText.split(/\r?\n/)) {
    let line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    // 官方多版本插件（如 BigWigs / DBM）会在条目末尾附带 [AllowLoadGameType ...] 等加载条件；
    // 条件不改变「引用的文件必须存在」，先剥掉尾部条件再校验文件名。
    line = line.replace(/(?:\s*\[[^\]]+\])+\s*$/, '').trim();
    if (!/\.(lua|xml)$/i.test(line)) continue;
    entries.push(line.replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  return entries;
}

/**
 * 把 TOC 里的相对路径解析成包内路径（BagBrother 等子插件会用 `..\` 跨目录引用）
 * @param {string} addonDir 插件根目录名
 * @param {string} rel TOC 中的相对路径
 * @returns {string}
 */
function resolveTocEntry(addonDir, rel) {
  const joined = rel.startsWith('/') ? rel.slice(1) : `${addonDir}/${rel}`;
  return posix.normalize(joined).replace(/^\.\//, '');
}

/**
 * 判断 TOC 引用的文件是否在包内。
 * 官方多版本包会用 `Init_[Game].lua`、`[TextLocale].lua` 这类占位符由客户端/打包器按环境展开，
 * 包内必须至少存在一个匹配该模式的真实文件；不含占位符的普通条目仍按精确路径（忽略大小写）校验。
 * @param {string} addonDir 插件根目录名
 * @param {string} rel TOC 中的相对路径
 * @param {Set<string>} allEntries 包内全部条目的小写集合
 * @returns {boolean}
 */
function tocEntryExists(addonDir, rel, allEntries) {
  const resolved = resolveTocEntry(addonDir, rel);
  if (!/\[[A-Za-z][A-Za-z0-9_]*\]/.test(resolved)) {
    return allEntries.has(resolved.toLowerCase());
  }
  const pattern = resolved
    .split(/(\[[A-Za-z][A-Za-z0-9_]*\])/)
    .map((part) =>
      /^\[[A-Za-z][A-Za-z0-9_]*\]$/.test(part)
        ? '[^/]+'
        : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    )
    .join('');
  const matcher = new RegExp(`^${pattern}$`, 'i');
  return [...allEntries].some((entry) => matcher.test(entry));
}

/**
 * 校验插件包的 flavor 清单是否自洽
 * @param {import('jszip')} zip
 * @returns {Promise<string[]>} 问题描述，空数组表示通过
 */
export async function validateFlavorTocs(zip) {
  const problems = [];
  const tocs = rootLevelTocs(zip);
  const allEntries = new Set(Object.keys(zip.files).map(p => p.toLowerCase()));

  for (const toc of tocs) {
    const text = await zip.file(toc.path).async('string');
    const missing = tocEntries(text).filter(rel => !tocEntryExists(toc.dir, rel, allEntries));
    if (missing.length > 0) {
      problems.push(`${toc.path} 引用了包内不存在的文件：${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` 等 ${missing.length} 个` : ''}`);
    }
  }

  // Forever 与 Camelot 必须同时存在且字节一致
  for (const toc of tocs) {
    const m = matchFlavorToc(toc);
    if (!m || m[3].toLowerCase() !== CANONICAL_FLAVOR.toLowerCase()) continue;
    const aliasFile = replaceFlavor(toc.file, CLIENT_PREFERRED_FLAVOR);
    const aliasPath = findEntryIgnoreCase(zip, `${toc.dir}/${aliasFile}`);
    if (!aliasPath) {
      problems.push(`${toc.path} 缺少配套的 ${aliasFile}（客户端会优先加载 Camelot flavor）`);
      continue;
    }
    const [canonicalBuf, aliasBuf] = await Promise.all([
      zip.file(toc.path).async('nodebuffer'),
      zip.file(aliasPath).async('nodebuffer'),
    ]);
    if (!canonicalBuf.equals(aliasBuf)) {
      problems.push(`${aliasPath} 与 ${toc.path} 内容不一致（半更新会导致初始化报错）`);
    }
  }

  // 白名单目录必须带上与 Forever 字节一致的「文件夹同名清单」：
  // 缺了它，用户本地陈旧的同名清单就会永久生效（安装器只覆盖写入，不删旧文件），
  // 表现是 QuestieDB 加载失败并连带 WoWF 报 Failed to load missing dependency。
  for (const folder of PLAIN_TOC_MIRROR_FOLDERS) {
    const sourcePath = findEntryIgnoreCase(zip, `${folder}/${folder}_${CANONICAL_FLAVOR}.toc`);
    if (!sourcePath) continue;
    const plainPath = findEntryIgnoreCase(zip, `${folder}/${folder}.toc`);
    if (!plainPath) {
      problems.push(`${folder} 缺少文件夹同名清单 ${folder}/${folder}.toc（本地残留的旧同名清单将永久生效）`);
      continue;
    }
    const [sourceBuf, plainBuf] = await Promise.all([
      zip.file(sourcePath).async('nodebuffer'),
      zip.file(plainPath).async('nodebuffer'),
    ]);
    if (!sourceBuf.equals(plainBuf)) {
      problems.push(`${plainPath} 与 ${sourcePath} 内容不一致（同名清单会压过 flavor 清单）`);
    }
  }

  return problems;
}
