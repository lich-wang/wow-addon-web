/**
 * 为 TinyInspect（无限服装备列表与装等观察插件）补齐中文 TOC 元数据并校验完整性。
 *
 * 上游情况（杨明洋 Models / MIT，CurseForge 1848461）：
 * - 单目录结构 `TinyInspect/`，含显式 MIT `LICENSE` 与 `## Interface: ..., 16001`；
 * - 已原生内置简体中文（`locales/zhCN.lua`、`Options.lua`、`CharPanelTabs.lua`、`EnchantData.lua`），
 *   且在 `TinyInspect.toc` 中自带 `## Notes-zhCN:`；
 * - 缺少 `## Title-zhCN:`，因此构建期只幂等补写 `Title-zhCN`（并在未来若缺失时兜底补写 `Notes-zhCN`），
 *   同时校验必需文件、16001 兼容清单与 TOC 引用脚本（含 `.lua`/`.xml`）完整存在。
 */

/** 插件在游戏内的目录名（同时是压缩包内的根目录） */
export const ADDON_DIR = 'TinyInspect';

/** 打补丁与校验都依赖的核心文件清单 */
export const TINY_INSPECT_REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/LICENSE`,
  `${ADDON_DIR}/locales/zhCN.lua`,
  `${ADDON_DIR}/InspectUnit.lua`,
  `${ADDON_DIR}/CharPanelTabs.lua`,
  `${ADDON_DIR}/EnchantData.lua`,
  `${ADDON_DIR}/Options.lua`,
];

const TOC_ZHCN_TITLE = '|cff33ff99[装备]|r TinyInspect (装备列表与装等观察)';
const TOC_ZHCN_NOTES_FALLBACK =
  '在鼠标提示、角色面板、观察与队伍/团队框体中显示物品等级、附魔、套装与装备列表（/ti 打开设置）。';

/**
 * 为 TinyInspect.toc 幂等补齐 `Title-zhCN`（保留上游已有 `Notes-zhCN`，缺失时兜底补写），
 * 保留原有换行风格，并校验 `## Interface:` 包含无限服 `16001`。
 * @param {string} tocText
 * @returns {string}
 */
export function patchTinyInspectToc(tocText) {
  const interfaceMatch = tocText.match(/^##\s*Interface\s*:\s*(.+)$/im);
  if (!interfaceMatch || !/\b16001\b/.test(interfaceMatch[1])) {
    throw new Error('TinyInspect.toc 的 Interface 字段未包含无限服版本 16001');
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
        out.push(`## Title-zhCN: ${TOC_ZHCN_TITLE}`);
        titleWritten = true;
      }
      continue;
    }

    if (isNotesZh) {
      // 上游已有 Notes-zhCN 时原样保留首条，仅去重不覆写作者文案
      if (!notesWritten) {
        out.push(line);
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
      out.push(`## Notes-zhCN: ${TOC_ZHCN_NOTES_FALLBACK}`);
      notesWritten = true;
    }
  }

  return out.join(eol);
}

/**
 * 校验并处理 TinyInspect 压缩包（幂等）。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null }>}
 */
export async function patchTinyInspect(zip) {
  for (const required of TINY_INSPECT_REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`TinyInspect 压缩包缺少 ${required}`);
    }
  }

  const zhCnPath = `${ADDON_DIR}/locales/zhCN.lua`;
  const zhCnText = await zip.file(zhCnPath).async('string');
  if (!zhCnText.trim() || !zhCnText.includes('zhCN')) {
    throw new Error(`${zhCnPath} 内容异常：缺少 zhCN 本地化逻辑`);
  }

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const tocText = await zip.file(tocPath).async('string');
  const patchedToc = patchTinyInspectToc(tocText);
  zip.file(tocPath, patchedToc);

  // 确认 TOC 声明的全部 .lua / .xml 文件都在包内（转换 Windows 反斜杠）
  for (const line of patchedToc.split(/\r?\n/)) {
    const rel = line.trim();
    if (!rel || rel.startsWith('#') || !/\.(?:lua|xml)$/i.test(rel)) continue;
    const resolved = `${ADDON_DIR}/${rel.replace(/\\/g, '/')}`;
    if (!zip.file(resolved)) {
      throw new Error(`${tocPath} 引用了包内不存在的文件：${rel}`);
    }
  }

  const versionMatch = patchedToc.match(/^##\s*Version:\s*(.+?)\s*$/m);
  return {
    tocVersion: versionMatch ? versionMatch[1] : null,
  };
}
