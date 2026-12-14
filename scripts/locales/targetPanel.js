import { posix } from 'node:path';

/**
 * 为 TargetPanel（无限服暴雪原版风格紧凑目标与焦点面板）注入简体中文界面与 TOC 元数据，
 * 并校验无限服（Interface 16001）兼容清单与包内文件完整性。
 *
 * 上游情况（Sitttar / CurseForge 1711529）：
 * - 单目录结构 `TargetPanel/`，无独立语言包文件，界面文案分布于 Core.lua / Units.lua / Settings.lua；
 * - 全部字体均沿用暴雪内置 GameFont* 字体对象，天然支持中文显示；
 * - TargetPanel.toc 已声明 `## Interface: 16001`，缺少 Title-zhCN 与 Notes-zhCN。
 */

export const ADDON_DIR = 'TargetPanel';

export const REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/Core.lua`,
  `${ADDON_DIR}/Units.lua`,
  `${ADDON_DIR}/Settings.lua`,
];

const TOC_ZHCN_TITLE = '|cff00ff00[界面]|r TargetPanel (紧凑目标与焦点面板)';
const TOC_ZHCN_NOTES =
  '专为无限服打造的暴雪原版风格紧凑目标面板，不替换默认头像，原生支持焦点、焦点目标、目标的目标、宠物与宠物目标及团队标记，输入 /tp 打开设置。';

const CORE_REPLACEMENTS = [
  ['name = "Focus",', 'name = "焦点",'],
  ['name = "Focus Target",', 'name = "焦点目标",'],
  ['name = "Target of Target",', 'name = "目标的目标",'],
  ['name = "Target",', 'name = "目标",'],
  ['name = "Pet",', 'name = "宠物",'],
  ['name = "Pet Target",', 'name = "宠物目标",'],
];

const UNITS_REPLACEMENTS = [
  ['name = "Skull",', 'name = "骷髅",'],
  ['name = "Cross",', 'name = "十字",'],
  ['name = "Square",', 'name = "方块",'],
  ['name = "Moon",', 'name = "月亮",'],
  ['name = "Triangle",', 'name = "三角",'],
  ['name = "Diamond",', 'name = "菱形",'],
  ['name = "Circle",', 'name = "大饼",'],
  ['name = "Star",', 'name = "星星",'],
  ['name = "None",', 'name = "无标记",'],
  ['"Raid marker menu is unavailable during combat."', '"战斗中无法打开团队标记菜单。"'],
  ['"Left-click: Set current target as Focus"', '"左键：将当前目标设为焦点"'],
  ['"Right-click: Clear Focus"', '"右键：清除焦点"'],
  ['"Focus Target follows the focused unit\'s target."', '"焦点目标会自动跟随当前焦点所选中的目标。"'],
  ['"DEAD"', '"死亡"'],
  ['"Left-click to target"', '"左键：选中该目标"'],
  ['"Right-click for raid marker"', '"右键：设置团队标记"'],
  ['"No unit available"', '"当前无可用目标"'],
];

const SETTINGS_REPLACEMENTS = [
  ['"Settings cannot be changed during combat."', '"战斗中无法修改设置。"'],
  ['"Orientation cannot be changed during combat."', '"战斗中无法切换排列方向。"'],
  ['"Settings cannot be opened during combat."', '"战斗中无法打开设置界面。"'],
  ['"Position locked."', '"面板位置已锁定。"'],
  ['"Position unlocked."', '"面板位置已解锁。"'],
  ['"Left-click to open settings."', '"左键点击打开设置。"'],
  ['"Drag to move around the minimap."', '"拖动可沿小地图边缘移动。"'],
  ['"Panel layout"', '"面板布局"'],
  ['"Show TargetPanel"', '"显示 TargetPanel 面板"'],
  ['"Hide Blizzard Focus Frame"', '"隐藏暴雪原生焦点框体"'],
  ['"Orientation"', '"排列方向"'],
  ['"Vertical"', '"纵向"'],
  ['"Horizontal"', '"横向"'],
  ['"Width"', '"宽度"'],
  ['"Height"', '"高度"'],
  ['"Frame spacing"', '"框体间距"'],
  ['"Lock panel position"', '"锁定面板位置"'],
  ['"Focus button"', '"焦点快捷按钮"'],
  ['"Position"', '"按钮位置"'],
  ['"Above"', '"上方"'],
  ['"Below"', '"下方"'],
  ['"Show Focus button"', '"显示焦点快捷按钮"'],
  ['"Focus button size"', '"焦点按钮大小"'],
  ['"Horizontal offset"', '"水平偏移"'],
  ['"Vertical offset"', '"垂直偏移"'],
  ['"Frame appearance"', '"框体外观"'],
  ['"Portrait size"', '"头像大小"'],
  ['"Health height"', '"生命条高度"'],
  ['"Power height"', '"能量条高度"'],
  ['"HP -> Power gap"', '"生命/能量条间距"'],
  ['"Cast height"', '"施法条高度"'],
  ['"Power -> Cast gap"', '"能量/施法条间距"'],
  ['"Cast icon size"', '"施法图标大小"'],
  ['"Visible elements"', '"显示元素"'],
  ['"Show power"', '"显示能量条"'],
  ['"Show cast"', '"显示施法条"'],
  ['"Cast icon"', '"施法图标"'],
  ['"Cast name"', '"施法名称"'],
  ['"Unit label"', '"单位标签"'],
  ['"Reaction"', '"阵营/敌对指示"'],
  ['"Active frames"', '"已启用框体"'],
  ['"Available frames"', '"可添加框体"'],
  ['"All available frames are active."', '"所有可用框体均已启用。"'],
  ['"Layout"', '"布局"'],
  ['"Appearance"', '"外观"'],
  ['"Frames"', '"框体"'],
  ['"Compact targeting frames for WoW Forever"', '"无限服紧凑目标与焦点面板"'],
  ['"Close"', '"关闭"'],
];

function applyReplacements(source, pairs) {
  let out = source;
  for (const [from, to] of pairs) {
    out = out.replaceAll(from, to);
  }
  return out;
}

/**
 * 为 TargetPanel.toc 补写或校对 Title-zhCN / Notes-zhCN（幂等，保留原有行尾风格）。
 * @param {string} tocText
 * @returns {string}
 */
export function patchTargetPanelToc(tocText) {
  const eol = tocText.includes('\r\n') ? '\r\n' : '\n';
  const lines = tocText.split(/\r?\n/);

  const hasTitleZh = lines.some((l) => /^##\s*Title-zhCN\s*:/i.test(l));
  const hasNotesZh = lines.some((l) => /^##\s*Notes-zhCN\s*:/i.test(l));
  let titleWritten = false;
  let notesWritten = false;

  const out = [];
  for (const line of lines) {
    const isTitleZh = /^##\s*Title-zhCN\s*:/i.test(line);
    const isNotesZh = /^##\s*Notes-zhCN\s*:/i.test(line);

    if (isTitleZh || isNotesZh) {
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
 * 汉化 TargetPanel/Core.lua 中的单位展示名称（保留内部键与单位 token）。
 * @param {string} source
 * @returns {string}
 */
export function patchTargetPanelCore(source) {
  return applyReplacements(source, CORE_REPLACEMENTS);
}

/**
 * 汉化 TargetPanel/Units.lua 中的提示文本与团队标记名称（保留 FO/FT/TT/F+ 缩写徽章）。
 * @param {string} source
 * @returns {string}
 */
export function patchTargetPanelUnits(source) {
  let out = source.replace(/(GameTooltip:SetText\(\s*)"Focus"/g, '$1"焦点"');
  out = applyReplacements(out, UNITS_REPLACEMENTS);
  return out;
}

/**
 * 汉化 TargetPanel/Settings.lua 中的配置界面标签、提示与命令反馈（保留内部配置键与斜杠命令）。
 * @param {string} source
 * @returns {string}
 */
export function patchTargetPanelSettings(source) {
  return applyReplacements(source, SETTINGS_REPLACEMENTS);
}

/**
 * 校验 TOC 的 ## Interface 行是否包含无限服（16001）
 * @param {string} tocPath
 * @param {string} tocText
 */
function assertForeverInterface(tocPath, tocText) {
  const match = tocText.match(/^##\s*Interface\s*:\s*(.+)$/m);
  if (!match) {
    throw new Error(`${tocPath} 缺少 ## Interface 字段`);
  }
  const versions = match[1]
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (!versions.includes('16001')) {
    throw new Error(`${tocPath} 的 ## Interface (${match[1].trim()}) 不包含无限服 16001`);
  }
}

/**
 * 校验 TOC 中引用的所有 .lua / .xml 文件在压缩包内均存在（大小写不敏感）
 * @param {import('jszip')} zip
 * @param {string} tocPath
 * @param {string} tocText
 */
function assertTocEntriesExist(zip, tocPath, tocText) {
  const allEntries = new Set(Object.keys(zip.files).map((p) => p.toLowerCase()));
  for (const rawLine of tocText.split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (!/\.(lua|xml)$/i.test(line)) continue;
    const rel = line.replace(/\\/g, '/').replace(/^\.\//, '');
    const joined = rel.startsWith('/') ? rel.slice(1) : `${ADDON_DIR}/${rel}`;
    const resolved = posix.normalize(joined).replace(/^\.\//, '');
    if (!allEntries.has(resolved.toLowerCase())) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${line}`);
    }
  }
}

/**
 * 将 Windows 风格反斜杠路径（如 `TargetPanel\Core.lua`）归一化为标准 `/` 路径（幂等）。
 * CurseForge 上游 TargetPanel 压缩包使用 `\` 作为路径分隔符，归一化后可确保 JSZip 与跨平台解压/TOC 校验正常。
 * @param {import('jszip')} zip
 * @returns {Promise<string[]>}
 */
export async function normalizeZipSeparators(zip) {
  const moves = [];
  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (!entry || entry.dir || !entryPath.includes('\\')) continue;
    moves.push({ from: entryPath, to: entryPath.replace(/\\/g, '/') });
  }
  for (const { from, to } of moves) {
    if (!zip.file(to)) {
      const buf = await zip.file(from).async('nodebuffer');
      zip.file(to, buf);
    }
    zip.remove(from);
  }
  for (const entryPath of Object.keys(zip.files)) {
    const entry = zip.files[entryPath];
    if (entry && entry.dir && entryPath.includes('\\')) {
      zip.remove(entryPath);
    }
  }
  return moves.map(({ from, to }) => `${from} -> ${to}`);
}

/**
 * 对 TargetPanel 压缩包执行完整性校验、简体中文界面注入与 TOC 元数据补全（幂等）。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null }>}
 */
export async function patchTargetPanel(zip) {
  await normalizeZipSeparators(zip);

  for (const required of REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`TargetPanel 压缩包缺少必需文件：${required}`);
    }
  }

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const tocText = await zip.file(tocPath).async('string');
  assertForeverInterface(tocPath, tocText);

  const patchedToc = patchTargetPanelToc(tocText);
  zip.file(tocPath, patchedToc);

  const corePath = `${ADDON_DIR}/Core.lua`;
  zip.file(corePath, patchTargetPanelCore(await zip.file(corePath).async('string')));

  const unitsPath = `${ADDON_DIR}/Units.lua`;
  zip.file(unitsPath, patchTargetPanelUnits(await zip.file(unitsPath).async('string')));

  const settingsPath = `${ADDON_DIR}/Settings.lua`;
  zip.file(settingsPath, patchTargetPanelSettings(await zip.file(settingsPath).async('string')));

  assertTocEntriesExist(zip, tocPath, patchedToc);

  const versionMatch = patchedToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return { tocVersion: versionMatch ? versionMatch[1] : null };
}
