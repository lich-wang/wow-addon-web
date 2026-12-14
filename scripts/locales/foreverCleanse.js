/**
 * 为 Forever Cleanse（解除诅咒 / 驱散）注入简体中文元数据，并校验/补全简中语言包。
 *
 * 上游情况（Stalioot/forever-cleanse，MIT，CurseForge 1817840）：
 * - 语言包是 `Locales.lua` 里的 `ns.LOCALES.zhcn = { ... }`，`Core.lua` 只保留 en/it 两份基准；
 * - 客户端语言为 zhCN 时，`ns.LOCALE_MAP` 会自动选中 zhcn，无需改 Core.lua；
 * - 上游只发 beta（releaseType 2），且 GitHub 仓库采用 `addon/ForeverCleanse/` 的单插件仓布局，
 *   源码包必须重定根后才能直接进 AddOns；
 * - TOC 里已有 `Notes-zhCN`，但缺少 `Title-zhCN`，且插件列表里显示的是英文名。
 *
 * 因此本模块做四件事（全部幂等，可对已打补丁的包重复执行）：
 * 1) 归一化压缩包结构，把 `<任意前缀>/addon/ForeverCleanse/**` 重定根到 `ForeverCleanse/**`；
 * 2) 用本仓库精校的 zhCN 词条整体替换上游 `zhcn` 表（保持 `%s` 占位符顺序与数量一致）；
 * 3) 为 TOC 补 `Title-zhCN` / `Notes-zhCN`；
 * 4) 校验必需文件与语言包完整性，缺失即抛错，把「包坏了」挡在发布之前。
 */

/** 插件在游戏内的目录名（同时是压缩包内的根目录） */
export const ADDON_DIR = 'ForeverCleanse';

/** 打补丁与校验都依赖的文件清单 */
const REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/Core.lua`,
  `${ADDON_DIR}/Locales.lua`,
  `${ADDON_DIR}/Debuffs.lua`,
];

/**
 * 简体中文词条（52 条，与 Core.lua 的 en 基准表一一对应）。
 *
 * 注意：`removed` / `wrong` / `nothing` / `cant` / `far` 含 `%s` 占位符，
 * 中文语序可以调整，但占位符**数量与顺序必须与原版完全一致**，
 * 因为调用方固定是 `string.format(词条, 法术名, 减益名)` 这种位置参数。
 */
export const ZH_CN_STRINGS = {
  options: '选项',
  grid: '网格',
  everyone: '所有人',
  only: '仅受影响者',
  alerts: '提醒',
  pulse: '闪烁边框',
  sound: '有减益落地时播放声音',
  sFlag: '旗帜',
  sDing: '叮',
  sBell: '钟声',
  sReady: '就位',
  range: '超出距离时变暗',
  ignore: '忽略这些减益',
  add: '添加',
  size: '大小',
  barAlpha: '标题栏透明度',
  lock: '锁定位置',
  lang: '语言',
  hint: '拖动以移动。右键：选项。',
  combat: '战斗中：改动会在战斗结束后生效。',
  unknown: '未知减益：请输入其法术 ID，或等它在战斗外出现一次。',
  noSpell: '你的角色还没有可以驱散减益的法术。',
  noRight: '右键：你的职业没有第二个驱散法术。',
  help: '/fc 选项 · /fc lock · /fc reset',
  preview: '预览',
  pvHint: '测试格子：像真格子一样点击即可，不会真的施放法术。',
  clear: '清空',
  removed: '%s：已驱散%s。',
  wrong: '%s无法驱散%s：请换一个按键。',
  nothing: '%s：没有可驱散的减益。',
  cant: '%s：你无法驱散它，格子会保持暗色。',
  far: '%s超出了距离。',
  info: '使用说明',
  iLit: '亮起的格子：你能驱散的减益',
  browse: '浏览',
  reset: '重置',
  clearAll: '全部移除',
  search: '搜索',
  pick: '点击一个减益：它会进入输入框，然后再点「添加」。',
  iMove: '拖动顶部标题条来移动',
  iSize: '拖动右下角来缩放',
  iOpt: '选项：齿轮按钮、/fc，或在格子上 Ctrl + 右键',
  bar: '标题栏',
  barShow: '显示',
  barHover: '鼠标悬停时',
  barHide: '隐藏',
  tCurse: '诅咒',
  tPoison: '中毒',
  tDisease: '疾病',
  tMagic: '魔法',
  left: '左键',
  right: '右键',
};

/**
 * 归一化源码包/发行包的结构差异。
 * GitHub 源码包是 `forever-cleanse-<ref>/addon/ForeverCleanse/**`，
 * CurseForge 发行包是 `ForeverCleanse/**`，这里统一收敛成后者。
 * @param {import('jszip')} zip
 * @returns {Promise<string[]>} 发生重定根的条目（旧路径 → 新路径），空数组表示本来就是标准结构
 */
export async function normalizeAddonLayout(zip) {
  const moves = [];
  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (!entry || entry.dir) continue;
    const m = entryPath.match(new RegExp(`(?:^|/)addon/${ADDON_DIR}/(.+)$`));
    if (!m) continue;
    const target = `${ADDON_DIR}/${m[1]}`;
    if (target === entryPath) continue;
    moves.push({ from: entryPath, to: target });
  }
  if (moves.length === 0) return [];

  for (const { from, to } of moves) {
    // 目标路径已存在（例如同一压缩包里新旧布局并存）时以已存在的为准，避免互相覆盖
    if (zip.file(to)) {
      zip.remove(from);
      continue;
    }
    const buf = await zip.file(from).async('nodebuffer');
    zip.file(to, buf);
    zip.remove(from);
  }
  // 清掉重定根后已经空掉的目录条目，避免产物里留一堆 `xxx/addon/` 之类的空壳
  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (entry && entry.dir && /(?:^|\/)addon\/?$/.test(entryPath)) zip.remove(entryPath);
  }

  return moves.map(({ from, to }) => `${from} -> ${to}`);
}

/**
 * 丢弃插件目录之外的一切条目（源码包自带的 tests/、tools/、docs/、banner 图等）。
 * GitHub 源码包有 8 MB，其中真正的插件只有 0.54 MB；不分发无关文件既省流量也避免误读。
 * @param {import('jszip')} zip
 * @returns {string[]} 被丢弃的条目路径
 */
export function pruneToAddonDir(zip) {
  const dropped = [];
  for (const entryPath of Object.keys(zip.files)) {
    if (entryPath === `${ADDON_DIR}/` || entryPath.startsWith(`${ADDON_DIR}/`)) continue;
    dropped.push(entryPath);
    zip.remove(entryPath);
  }
  return dropped;
}

/**
 * 在 Lua 源码里定位一个具名表（`name = { ... }`），按大括号配对返回整段文本。
 * 手工扫描而不是正则，是因为词条值里既有转义引号也有嵌套的表（例如 zhTW 的 L 结构）。
 * @param {string} source
 * @param {string} tableName
 * @returns {{ start: number, end: number } | null} 含大括号的区间 [start, end)
 */
function findTableRange(source, tableName) {
  const marker = new RegExp(`\\b${tableName}\\s*=\\s*\\{`);
  const m = marker.exec(source);
  if (!m) return null;
  const start = source.indexOf('{', m.index + tableName.length);
  if (start < 0) return null;

  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') i += 1;
        i += 1;
      }
      continue;
    }
    if (ch === '-' && source[i + 1] === '-') {
      // 行注释：跳到行尾（`--[[ ]]` 块注释在 Locales.lua 里不出现，这里不额外处理）
      const lineEnd = source.indexOf('\n', i);
      if (lineEnd < 0) break;
      i = lineEnd;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1 };
    }
  }
  return null;
}

/**
 * 把词条表渲染成 Lua 源码
 * @param {Record<string, string>} table
 * @param {string} indent - 每条词条的行前缩进
 * @returns {string}
 */
function renderLuaTable(table, indent = '  ') {
  // 使用单引号包裹：中文词条里可能出现英文双引号（如 "Label"），单引号更省事；
  // 值内部若真的含单引号则退化为双引号转义。
  return Object.entries(table)
    .map(([key, value]) => {
      const text = String(value);
      const literal = text.includes("'") ? `"${text.replace(/"/g, '\\"')}"` : `'${text}'`;
      return `${indent}${key} = ${literal},`;
    })
    .join('\n');
}

/**
 * 用本仓库的词条整体替换 `Locales.lua` 里的 zhcn 表，并做完整性与占位符校验。
 * @param {string} localesText - Locales.lua 原文
 * @param {Record<string, string>} enTable - Core.lua 的 en 基准表（用于比对键与占位符）
 * @returns {string} 替换后的 Locales.lua
 */
export function applyZhCnTable(localesText, enTable) {
  const range = findTableRange(localesText, 'zhcn');
  if (!range) {
    throw new Error('ForeverCleanse/Locales.lua 里找不到 zhcn 词条表，上游目录结构可能已变更');
  }
  const before = localesText.slice(0, range.start);
  const after = localesText.slice(range.end);
  const body = `{\n${renderLuaTable(ZH_CN_STRINGS, '    ')}\n  }`;

  const translated = Object.keys(enTable).filter((key) => key in ZH_CN_STRINGS);
  const missing = Object.keys(enTable).filter((key) => !(key in ZH_CN_STRINGS));
  if (missing.length > 0) {
    throw new Error(`zhCN 词条缺少以下键：${missing.join(', ')}`);
  }
  for (const key of translated) {
    const expected = (enTable[key].match(/%s/g) || []).length;
    const actual = (ZH_CN_STRINGS[key].match(/%s/g) || []).length;
    if (expected !== actual) {
      throw new Error(
        `zhCN 词条 ${key} 的 %s 占位符数量与原版不一致（原文 ${expected} 个，译文 ${actual} 个）`
      );
    }
  }

  return `${before}${body}${after}`;
}

/**
 * 解析 Core.lua 里的 en 基准词条表（只取值不取函数，够用即可）
 * @param {string} coreText
 * @returns {Record<string, string>}
 */
export function parseEnglishTable(coreText) {
  const range = findTableRange(coreText, 'en');
  if (!range) {
    throw new Error('ForeverCleanse/Core.lua 里找不到 en 基准词条表，上游目录结构可能已变更');
  }
  const block = coreText.slice(range.start, range.end);
  const table = {};
  const re = /([A-Za-z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m = re.exec(block);
  while (m) {
    table[m[1]] = m[2];
    m = re.exec(block);
  }
  return table;
}

/** TOC 里要补写的中文元数据 */
const TOC_ZHCN_TITLE = '|cff00ff00[驱散]|r Forever Cleanse (一键解除诅咒与驱散)';
const TOC_ZHCN_NOTES =
  '无限服可用的解除诅咒/驱散助手：为每位队友显示一个格子，你能驱散其身上的减益时该格会按减益类型亮起并显示剩余时间，点击格子即施放对应法术（左键第一个法术，右键第二个）；支持小队/团队、战斗内使用、忽略列表与声音提醒（/fc 打开选项）。';

/**
 * 为 TOC 补 `Title-zhCN` / `Notes-zhCN`（幂等：已存在则不重复写入，只做内容校正）
 * @param {string} tocText
 * @returns {string}
 */
export function patchToc(tocText) {
  const eol = tocText.includes('\r\n') ? '\r\n' : '\n';
  const lines = tocText.split(/\r?\n/);

  // 先探测原有行是否存在：既决定「原地改写」还是「在 Title/Notes 之后插入」，
  // 也让后面的去重逻辑不会因为同一行出现两次而重复追加。
  const hasTitleZh = lines.some((l) => /^##\s*Title-zhCN\s*:/i.test(l));
  const hasNotesZh = lines.some((l) => /^##\s*Notes-zhCN\s*:/i.test(l));
  let titleWritten = false;
  let notesWritten = false;

  const out = [];
  for (const line of lines) {
    const isTitleZh = /^##\s*Title-zhCN\s*:/i.test(line);
    const isNotesZh = /^##\s*Notes-zhCN\s*:/i.test(line);

    if (isTitleZh || isNotesZh) {
      // 重复行只保留第一条（上游若被别的工具重复追加过，这里顺手清干净）
      if (isTitleZh && !titleWritten) {
        out.push(`## Title-zhCN: ${TOC_ZHCN_TITLE}`);
        titleWritten = true;
      }
      if (isNotesZh && !notesWritten) {
        out.push(`## Notes-zhCN: ${TOC_ZHCN_NOTES}`);
        notesWritten = true;
      }
      continue;
    }

    out.push(line);
    if (/^##\s*Title\s*:/i.test(line) && !hasTitleZh && !titleWritten) {
      out.push(`## Title-zhCN: ${TOC_ZHCN_TITLE}`);
      titleWritten = true;
    }
    if (/^##\s*Notes\s*:/i.test(line) && !hasNotesZh && !notesWritten) {
      out.push(`## Notes-zhCN: ${TOC_ZHCN_NOTES}`);
      notesWritten = true;
    }
  }

  return out.join(eol);
}

/**
 * 对 Forever Cleanse 压缩包注入简体中文（结构归一化 + 语言包 + TOC 元数据 + 完整性校验）
 * @param {import('jszip')} zip - 上游压缩包（CurseForge 发行包或 GitHub 源码包均可）
 * @returns {Promise<{ moved: string[], dropped: string[], tocVersion: string | null }>} 重定根记录、丢弃条目与 TOC 版本号
 */
export async function patchForeverCleanse(zip) {
  const moved = await normalizeAddonLayout(zip);
  const dropped = pruneToAddonDir(zip);

  for (const required of REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`Forever Cleanse 压缩包缺少 ${required}（重定根 ${moved.length} 个条目后仍缺失）`);
    }
  }

  const coreFile = zip.file(`${ADDON_DIR}/Core.lua`);
  const localesFile = zip.file(`${ADDON_DIR}/Locales.lua`);
  const enTable = parseEnglishTable(await coreFile.async('string'));
  if (Object.keys(enTable).length === 0) {
    throw new Error('ForeverCleanse/Core.lua 的 en 词条表为空，无法校验简中覆盖度');
  }

  console.log(`Injecting full zhCN localization for Forever Cleanse (${Object.keys(enTable).length} keys)...`);
  const patchedLocales = applyZhCnTable(await localesFile.async('string'), enTable);
  zip.file(`${ADDON_DIR}/Locales.lua`, patchedLocales);

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const toc = await zip.file(tocPath).async('string');
  zip.file(tocPath, patchToc(toc));

  // 再确认一遍：补丁后 TOC 声明的脚本都还在，避免重定根时误删
  const patchedToc = await zip.file(tocPath).async('string');
  for (const line of patchedToc.split(/\r?\n/)) {
    const rel = line.trim();
    if (!rel || rel.startsWith('#') || !/\.lua$/i.test(rel)) continue;
    const resolved = `${ADDON_DIR}/${rel.replace(/\\/g, '/')}`;
    if (!zip.file(resolved)) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${rel}`);
    }
  }

  const versionMatch = patchedToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return { moved, dropped, tocVersion: versionMatch ? versionMatch[1] : null };
}

export { REQUIRED_FILES as FOREVER_CLEANSE_REQUIRED_FILES };
