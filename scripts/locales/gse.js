/**
 * 为 GSE (Gnome Sequencer Enhanced 高级序列宏编辑器) 补齐中文 TOC 元数据并校验完整性。
 *
 * 上游情况（TimothyLuke / GPLv3，GitHub: TimothyLuke/GSE-Advanced-Macro-Compiler，CurseForge 101161）：
 * - 双目录结构 `GSE/` 与 `GSE_GUI/`，均已原生声明 `## Interface: ..., 16001, ...`；
 * - 已原生内置官方简体中文（`GSE/Localization/ModL_zhCN.lua`）；
 * - 两个 TOC 缺少 `## Title-zhCN:` 与 `## Notes-zhCN:`，构建期幂等补齐中文元数据，
 *   并校验必需文件、16001 兼容声明以及 TOC 引用脚本（`.lua` / `.xml`）完整存在。
 */

import { posix } from 'node:path';

/** 主插件目录名 */
export const ADDON_DIR = 'GSE';

/** 图形界面编辑器目录名 */
export const GUI_DIR = 'GSE_GUI';

/** 打补丁与校验都依赖的核心文件清单 */
export const GSE_REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/Localization/ModL_zhCN.lua`,
  `${GUI_DIR}/${GUI_DIR}.toc`,
];

const CORE_ZHCN_TITLE = '|cff00ffff[战斗]|r GSE (高级序列宏编辑器)';
const CORE_ZHCN_NOTES =
  '通过可视化编辑器创建一键序列宏与变量宏，支持自定义技能循环、按键绑定与宏字符串导入导出（/gse 打开）。';

const GUI_ZHCN_TITLE = '|cff00ffff[战斗]|r GSE 图形界面编辑器';
const GUI_ZHCN_NOTES = 'GSE (Gnome Sequencer Enhanced) 序列宏可视化编辑界面。';

/**
 * 为 GSE / GSE_GUI 的 TOC 幂等补齐 `Title-zhCN` 与 `Notes-zhCN`（保留上游已有 `Notes-zhCN`，
 * 缺失时补写），保留原有换行风格，并校验 `## Interface:` 包含无限服 `16001`。
 * @param {string} tocText
 * @param {{ titleZh?: string, notesZh?: string, tocLabel?: string }} [options]
 * @returns {string}
 */
export function patchGseToc(
  tocText,
  {
    titleZh = CORE_ZHCN_TITLE,
    notesZh = CORE_ZHCN_NOTES,
    tocLabel = 'GSE.toc',
  } = {}
) {
  const interfaceMatch = tocText.match(/^##\s*Interface\s*:\s*(.+)$/im);
  if (!interfaceMatch || !/\b16001\b/.test(interfaceMatch[1])) {
    throw new Error(`${tocLabel} 的 Interface 字段未包含无限服版本 16001`);
  }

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

    if (isTitleZh) {
      if (!titleWritten) {
        out.push(`## Title-zhCN: ${titleZh}`);
        titleWritten = true;
      }
      continue;
    }

    if (isNotesZh) {
      if (!notesWritten) {
        out.push(line);
        notesWritten = true;
      }
      continue;
    }

    out.push(line);
    if (/^##\s*Title\s*:/i.test(line) && !hasTitleZh && !titleWritten) {
      out.push(`## Title-zhCN: ${titleZh}`);
      titleWritten = true;
    }
    if (/^##\s*Notes\s*:/i.test(line) && !hasNotesZh && !notesWritten) {
      out.push(`## Notes-zhCN: ${notesZh}`);
      notesWritten = true;
    }
  }

  return out.join(eol);
}

/**
 * 在 ZIP 中按大小写不敏感查找条目真实路径。
 * @param {import('jszip')} zip
 * @param {string} entryPath
 * @param {Map<string, string>} lowerEntryMap
 * @returns {string | null}
 */
function findZipEntryPath(zip, entryPath, lowerEntryMap) {
  if (zip.file(entryPath)) return entryPath;
  return lowerEntryMap.get(entryPath.toLowerCase()) ?? null;
}

/**
 * 递归校验 XML 清单中声明的 `<Script file="..."/>` 与 `<Include file="..."/>` 文件是否存在于 ZIP 中。
 * @param {import('jszip')} zip
 * @param {string} xmlEntryPath
 * @param {Map<string, string>} lowerEntryMap
 * @param {Set<string>} visited
 */
async function assertXmlManifestEntriesExist(zip, xmlEntryPath, lowerEntryMap, visited) {
  const visitKey = xmlEntryPath.toLowerCase();
  if (visited.has(visitKey)) return;
  visited.add(visitKey);

  const xmlText = await zip.file(xmlEntryPath).async('string');
  const withoutComments = xmlText.replace(/<!--[\s\S]*?-->/g, '');
  const baseDir = posix.dirname(xmlEntryPath);
  const tagRe = /<(?:Script|Include)\b[^>]*\bfile\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
  let match;
  while ((match = tagRe.exec(withoutComments)) !== null) {
    const rawRef = match[1].trim();
    if (!rawRef) continue;
    const normalizedRel = rawRef.replace(/\\/g, '/').replace(/^\.\//, '');
    const resolved = posix.normalize(`${baseDir}/${normalizedRel}`);
    const foundPath = findZipEntryPath(zip, resolved, lowerEntryMap);
    if (!foundPath) {
      throw new Error(`${xmlEntryPath} 引用了包内不存在的文件：${rawRef}`);
    }
    if (/\.xml$/i.test(foundPath)) {
      await assertXmlManifestEntriesExist(zip, foundPath, lowerEntryMap, visited);
    }
  }
}

/**
 * 校验某个目录 TOC 声明的全部 `.lua` / `.xml` 文件（含 XML 嵌套引用的脚本）是否存在于 ZIP 中（忽略大小写）。
 * @param {import('jszip')} zip
 * @param {string} addonDir
 * @param {string} tocPath
 * @param {string} tocText
 * @param {Map<string, string>} lowerEntryMap
 * @param {Set<string>} visitedXml
 */
async function assertTocEntriesExist(zip, addonDir, tocPath, tocText, lowerEntryMap, visitedXml) {
  for (const rawLine of tocText.split(/\r?\n/)) {
    const rel = rawLine.replace(/^\uFEFF/, '').trim();
    if (!rel || rel.startsWith('#') || rel.startsWith(';') || !/\.(?:lua|xml)$/i.test(rel)) {
      continue;
    }
    const resolved = posix.normalize(`${addonDir}/${rel.replace(/\\/g, '/').replace(/^\.\//, '')}`);
    const foundPath = findZipEntryPath(zip, resolved, lowerEntryMap);
    if (!foundPath) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${rel}`);
    }
    if (/\.xml$/i.test(foundPath)) {
      await assertXmlManifestEntriesExist(zip, foundPath, lowerEntryMap, visitedXml);
    }
  }
}

/**
 * 校验并处理 GSE 压缩包（幂等）。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null }>}
 */
export async function patchGse(zip) {
  for (const required of GSE_REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`GSE 压缩包缺少 ${required}`);
    }
  }

  const zhCnPath = `${ADDON_DIR}/Localization/ModL_zhCN.lua`;
  const zhCnText = await zip.file(zhCnPath).async('string');
  if (!zhCnText.trim() || !zhCnText.includes('zhCN')) {
    throw new Error(`${zhCnPath} 内容异常：缺少 zhCN 本地化逻辑`);
  }

  const coreTocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const guiTocPath = `${GUI_DIR}/${GUI_DIR}.toc`;
  const coreTocText = await zip.file(coreTocPath).async('string');
  const guiTocText = await zip.file(guiTocPath).async('string');

  const patchedCoreToc = patchGseToc(coreTocText, {
    titleZh: CORE_ZHCN_TITLE,
    notesZh: CORE_ZHCN_NOTES,
    tocLabel: 'GSE.toc',
  });
  const patchedGuiToc = patchGseToc(guiTocText, {
    titleZh: GUI_ZHCN_TITLE,
    notesZh: GUI_ZHCN_NOTES,
    tocLabel: 'GSE_GUI.toc',
  });

  zip.file(coreTocPath, patchedCoreToc);
  zip.file(guiTocPath, patchedGuiToc);

  const lowerEntryMap = new Map(Object.keys(zip.files).map((k) => [k.toLowerCase(), k]));
  const visitedXml = new Set();
  await assertTocEntriesExist(zip, ADDON_DIR, coreTocPath, patchedCoreToc, lowerEntryMap, visitedXml);
  await assertTocEntriesExist(zip, GUI_DIR, guiTocPath, patchedGuiToc, lowerEntryMap, visitedXml);

  const versionMatch = patchedCoreToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return {
    tocVersion: versionMatch ? versionMatch[1] : null,
  };
}
