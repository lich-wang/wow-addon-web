import { posix } from 'node:path';

/**
 * 为 Shadowed Unit Frames Redux（经典轻量头像与单位框体）补齐简体中文译文与 TOC 元数据，
 * 并校验无限服（Interface 16001）兼容清单与包内文件完整性。
 *
 * 上游情况（NoSelph/ShadowedUnitFrames，CurseForge 1449430）：
 * - 发行包（*-retail-forever.zip）包含两个顶层目录：ShadowedUnitFrames/ 与 ShadowedUF_Options/；
 * - 自带完整程度很高的 localization/zhCN.lua（UTF-8 BOM，覆写了 1117/1119 条 enUS 词条），
 *   仅缺少无限服姓氏词条、新版战斗限制提示词条，以及一条既有错别字；
 * - 两个目录的 TOC 均已声明 16001，但缺少 Title-zhCN 与 Notes-zhCN。
 */

export const MAIN_DIR = 'ShadowedUnitFrames';
export const OPTIONS_DIR = 'ShadowedUF_Options';

export const REQUIRED_FILES = [
  `${MAIN_DIR}/${MAIN_DIR}.toc`,
  `${MAIN_DIR}/${MAIN_DIR}.lua`,
  `${MAIN_DIR}/localization/zhCN.lua`,
  `${OPTIONS_DIR}/${OPTIONS_DIR}.toc`,
  `${OPTIONS_DIR}/config.lua`,
];

export const SUF_ZH_CN_PATCHES = {
  'Unit surname': '单位姓氏',
  'Unit surname, empty when the game has no surnames.': '单位的姓氏，在不支持姓氏的游戏版本中为空。',
  'How many people are assisting the unit, for example if you put this on yourself it will show how many people are targeting your target. This includes you in the count!':
    '有多少人在协助这个单位，例如将该标签放在自己身上时，会显示有多少人正在以你的目标为目标（包含你自己）。',
  'How many people are assisting the unit, for example if you put this on yourself it will show how many people are targeting your target. This includes you in the count!|n|nDisabled - unit identity comparisons are restricted in combat.':
    '有多少人在协助这个单位，例如将该标签放在自己身上时，会显示有多少人正在以你的目标为目标（包含你自己）。|n|n已禁用 - 战斗中单位身份比对受到限制。',
  'How many people in your raid are targeting the unit, for example if you put this on yourself it will show how many people are targeting you. This includes you in the count!|n|nDisabled - unit identity comparisons are restricted in combat.':
    '你的团队中有多少人正在以这个单位为目标，例如将该标签放在自己身上时，会显示有多少人正在以你为目标（包含你自己）。|n|n已禁用 - 战斗中单位身份比对受到限制。',
};

const TOC_METADATA = {
  main: {
    titleZhCN: '|cff00ff00[界面]|r Shadowed Unit Frames Redux (经典头像框体)',
    notesZhCN:
      '经典轻量级头像与单位框体插件（无限服兼容版），原生支持目标的目标、目标的目标的目标、焦点与焦点的目标，输入 /suf 打开设置。',
  },
  options: {
    titleZhCN: '|cff00ff00[界面]|r Shadowed Unit Frames (设置模块)',
    notesZhCN: 'Shadowed Unit Frames Redux 的图形化配置界面（按需加载）。',
  },
};

const ANCHOR_RE = /^(local\s+ShadowUF\s*=\s*select\(2,\s*\.\.\.\))/m;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 为 ShadowedUnitFrames/localization/zhCN.lua 补齐缺失词条并修正错译（幂等）。
 * 保留原有的 UTF-8 BOM 与行尾风格（CRLF / LF）。
 * @param {string} source
 * @returns {string}
 */
export function patchSufZhCN(source) {
  const hasBom = source.startsWith('\uFEFF');
  let body = hasBom ? source.slice(1) : source;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';

  if (!ANCHOR_RE.test(body)) {
    throw new Error('ShadowedUnitFrames/localization/zhCN.lua 缺少锚点 local ShadowUF = select(2, ...)');
  }

  const missingLines = [];
  for (const [key, value] of Object.entries(SUF_ZH_CN_PATCHES)) {
    const escaped = escapeRegExp(key);
    const lineRe = new RegExp(`^L\\["${escaped}"\\][ \\t]*=[ \\t]*[^\\r\\n]*(\\r?)$`, 'gm');
    const replacementLine = `L[${JSON.stringify(key)}] = ${JSON.stringify(value)}`;
    if (lineRe.test(body)) {
      body = body.replace(lineRe, (_match, cr) => `${replacementLine}${cr}`);
    } else {
      missingLines.push(replacementLine);
    }
  }

  if (missingLines.length > 0) {
    const insertion = `${missingLines.join(eol)}${eol}`;
    body = body.replace(ANCHOR_RE, `${insertion}$1`);
  }

  return (hasBom ? '\uFEFF' : '') + body;
}

/**
 * 为 TOC 补写或校对 Title-zhCN / Notes-zhCN（幂等，保留原有行尾风格）。
 * @param {string} tocText
 * @param {{ titleZhCN: string, notesZhCN: string }} meta
 * @returns {string}
 */
export function patchSufToc(tocText, { titleZhCN, notesZhCN }) {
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
        out.push(`## Title-zhCN: ${titleZhCN}`);
        titleWritten = true;
      }
      if (isNotesZh && !notesWritten) {
        out.push(`## Notes-zhCN: ${notesZhCN}`);
        notesWritten = true;
      }
      continue;
    }

    out.push(line);
    if (/^##\s*Title\s*:/i.test(line) && !hasTitleZh && !titleWritten) {
      out.push(`## Title-zhCN: ${titleZhCN}`);
      titleWritten = true;
    }
    if (/^##\s*Notes\s*:/i.test(line) && !hasNotesZh && !notesWritten) {
      out.push(`## Notes-zhCN: ${notesZhCN}`);
      notesWritten = true;
    }
  }

  return out.join(eol);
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
    throw new Error(`${tocPath} 的 ## Interface (${match[1].trim()}) 不包含无限服 16001，可能误拉了纯正式服构建`);
  }
}

/**
 * 校验 TOC 中引用的所有 .lua / .xml 文件在压缩包内均存在（大小写不敏感）
 * @param {import('jszip')} zip
 * @param {string} dir
 * @param {string} tocPath
 * @param {string} tocText
 */
function assertTocEntriesExist(zip, dir, tocPath, tocText) {
  const allEntries = new Set(Object.keys(zip.files).map((p) => p.toLowerCase()));
  for (const rawLine of tocText.split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (!/\.(lua|xml)$/i.test(line)) continue;
    const rel = line.replace(/\\/g, '/').replace(/^\.\//, '');
    const joined = rel.startsWith('/') ? rel.slice(1) : `${dir}/${rel}`;
    const resolved = posix.normalize(joined).replace(/^\.\//, '');
    if (!allEntries.has(resolved.toLowerCase())) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${line}`);
    }
  }
}

/**
 * 对 Shadowed Unit Frames Redux 压缩包执行完整性校验、简中补全与 TOC 中文元数据注入（幂等）。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null }>}
 */
export async function patchShadowedUnitFrames(zip) {
  for (const required of REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`Shadowed Unit Frames Redux 压缩包缺少必需文件：${required}`);
    }
  }

  const mainTocPath = `${MAIN_DIR}/${MAIN_DIR}.toc`;
  const optionsTocPath = `${OPTIONS_DIR}/${OPTIONS_DIR}.toc`;
  const mainToc = await zip.file(mainTocPath).async('string');
  const optionsToc = await zip.file(optionsTocPath).async('string');

  assertForeverInterface(mainTocPath, mainToc);
  assertForeverInterface(optionsTocPath, optionsToc);

  const zhPath = `${MAIN_DIR}/localization/zhCN.lua`;
  const zhSource = await zip.file(zhPath).async('string');
  zip.file(zhPath, patchSufZhCN(zhSource));

  const patchedMainToc = patchSufToc(mainToc, TOC_METADATA.main);
  const patchedOptionsToc = patchSufToc(optionsToc, TOC_METADATA.options);
  zip.file(mainTocPath, patchedMainToc);
  zip.file(optionsTocPath, patchedOptionsToc);

  assertTocEntriesExist(zip, MAIN_DIR, mainTocPath, patchedMainToc);
  assertTocEntriesExist(zip, OPTIONS_DIR, optionsTocPath, patchedOptionsToc);

  const versionMatch = patchedMainToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return { tocVersion: versionMatch ? versionMatch[1] : null };
}
