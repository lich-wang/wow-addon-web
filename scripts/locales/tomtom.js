/**
 * 为 TomTom（坐标与路径点导航插件）补全缺失的简体中文词条、修正明显错译并补齐中文 TOC 元数据。
 *
 * 上游情况（Cladhaire / Ludovicus，CurseForge 18808）：
 * - 单目录结构 `TomTom/`，官方发布包原生包含 `## Interface: ..., 16001`（无限服 1.60.1）；
 * - 自带 `i18n/Localization.zhCN.lua`，但相对 `Localization.enUS.lua` 缺少 123 条界面/帮助/
 *   主题/配置档/粘贴窗口词条，且有 4 条明显错译（例如将死亡误译为"发呆"）；
 * - `modules/paste.lua` 会直接将用户斜杠子命令与 `L["list"]`/`L["load"]`/`L["minimap"]`/
 *   `L["remove"]`/`L["save"]`/`L["toggle"]` 比对，因此这 6 个命令字面量绝不能被翻译覆盖；
 * - 缺少 `## Title-zhCN:`，因此构建期幂等补写 `Title-zhCN`（保留上游已有 `Notes-zhCN`，缺失时兜底）。
 */

/** 插件在游戏内的目录名（同时是压缩包内的根目录） */
export const ADDON_DIR = 'TomTom';

/** 打补丁与校验都依赖的核心文件清单 */
export const TOMTOM_REQUIRED_FILES = [
  `${ADDON_DIR}/${ADDON_DIR}.toc`,
  `${ADDON_DIR}/AddonCore.lua`,
  `${ADDON_DIR}/i18n/Localization.enUS.lua`,
  `${ADDON_DIR}/i18n/Localization.zhCN.lua`,
  `${ADDON_DIR}/core/core.lua`,
  `${ADDON_DIR}/core/waypoints.lua`,
  `${ADDON_DIR}/modules/slash.lua`,
  `${ADDON_DIR}/modules/crazy_arrow/crazy_arrow.lua`,
];

/**
 * `modules/paste.lua` 直接用这些键匹配斜杠命令参数，翻译它们会破坏 `/ttpaste` 子命令解析。
 */
export const TOMTOM_RESERVED_COMMAND_KEYS = [
  'list',
  'load',
  'remove',
  'save',
  'toggle',
  'minimap',
];

const TOC_ZHCN_TITLE = '|cff00ccff[导航]|r TomTom (坐标与路径点导航)';
const TOC_ZHCN_NOTES_FALLBACK =
  '便携坐标与路径点导航助手，支持 /way 路径点导航箭头、地图坐标标记与多路径点粘贴（/tomtom 打开设置）。';

const SUPPLEMENT_START = '-- [wow.lich.tech zhCN supplement start]';
const SUPPLEMENT_END = '-- [wow.lich.tech zhCN supplement end]';

/**
 * 补全缺失的 123 条 zhCN 显示词条，并修正 4 条明显错译（共 127 条）。
 */
export const TOMTOM_ZHCN_SUPPLEMENTS = {
  // --- 123 条上游 Localization.zhCN.lua 缺失的界面 / 帮助 / 提示词条 ---
  '  /ttpaste help - This help message': '  /ttpaste help - 显示此帮助信息',
  '  /ttpaste list - List the titles of pages that have been saved': '  /ttpaste list - 列出已保存页面的标题',
  '  /ttpaste load [title] - Load a saved page to the paste window': '  /ttpaste load [标题] - 将已保存页面加载到粘贴窗口',
  '  /ttpaste minimap - Show or Hide the minimap button for the paste window': '  /ttpaste minimap - 显示或隐藏粘贴窗口的小地图按钮',
  '  /ttpaste remove [title] - Remove a saved page': '  /ttpaste remove [标题] - 删除已保存的页面',
  '  /ttpaste save [title] - Save the current contents of the window with the given name': '  /ttpaste save [标题] - 使用指定名称保存窗口中的当前内容',
  '  /ttpaste toggle - Show/hide the paste window': '  /ttpaste toggle - 显示或隐藏粘贴窗口',
  '%d mile %d yards away': '距离 %d 英里 %d 码',
  '%d miles %d yards away': '距离 %d 英里 %d 码',
  '%d yards away': '距离 %d 码',
  '%dkm %dm away': '距离 %d 千米 %d 米',
  '%dm away': '距离 %d 米',
  About: '关于',
  'Add several /way commands here and click Paste or press Ctrl+Enter': '在此输入多条 /way 命令，然后点击“粘贴”或按 Ctrl+Enter',
  'Author:': '作者：',
  'Auto-close after paste': '粘贴后自动关闭',
  'Auto-close paste window after submitting': '提交后自动关闭粘贴窗口',
  'Automatically hides the paste window after submitting': '提交后自动隐藏粘贴窗口',
  'Characters on this profile:': '使用此配置档的角色：',
  'Classic Gold Blue Dot': '经典金色蓝点',
  'Classic Gold Green Dot': '经典金色绿点',
  'Classic Gold Green Dot (new)': '经典金色绿点（新版）',
  'Classic Gold Purple Dot': '经典金色紫点',
  'Classic Gold Red Dot': '经典金色红点',
  'Classic Purple Ring': '经典紫色圆环',
  'Classic theme': '经典主题',
  Close: '关闭',
  'Closest watched quest': '最近的追踪任务',
  'Co-maintainer:': '共同维护者：',
  'Configures which unit (yards, metrics, auto) to show distances in': '设置距离显示单位（码、公制或自动）',
  'Contributors:': '贡献者：',
  'Controlled by %s': '由 %s 控制',
  "Copy all settings from the profile '%s' into the current profile?": "确定要将配置档 '%s' 的所有设置复制到当前配置档吗？",
  'Copy from': '复制来源',
  'Create waypoints from the map': '从地图创建路径点',
  'Delete a profile': '删除配置档',
  "Delete the profile '%s'?": "确定要删除配置档 '%s' 吗？",
  'Distance unit to use': '使用的距离单位',
  'Enables or disables the showing of a minimap button to toggle the paste window.': '启用或禁用用于切换粘贴窗口的小地图按钮。',
  'Enables or disables the showing of an addon-compartment button to toggle the paste window.': '启用或禁用用于切换粘贴窗口的插件收纳菜单按钮。',
  'Export waypoints': '导出路径点',
  Features: '功能开关',
  'Hide during combat': '战斗中隐藏',
  'Hiding the TomTom-Paste minimap button': '已隐藏 TomTom 粘贴窗口小地图按钮',
  'Keeps a waypoint on the quest objective that you work on. The quest waypoint takes the waypoint arrow only when the arrow has no other waypoint.': '在当前进行的任务目标上保留一个路径点。仅当导航箭头没有其他路径点时，任务路径点才会接管箭头。',
  "Loaded %d characters from page '%s'": "已加载 %d 个字符（页面：'%s'）",
  'Localization by many helpers': '本地化由众多热心玩家协助完成',
  'Lock crazy arrow': '锁定导航箭头',
  'Make, copy, delete or reset a profile.': '新建、复制、删除或重置配置档。',
  'Makes every saved waypoint ask for its minimap and world map pins again, so that it follows the Minimap and World Map settings, and gives it the current clear and arrival distances.': '让所有已保存的路径点重新同步小地图与世界地图标记，以遵循当前小地图和世界地图设置，并应用当前的清除与到达距离。',
  'Manage profiles...': '管理配置档...',
  'Modern purple theme': '现代紫色主题',
  'Modern theme': '现代主题',
  'Modern theme %s': '现代主题 %s',
  'Modern top-down theme': '现代俯视主题',
  'Must specify a page title to load': '必须指定要加载的页面标题',
  'Must specify a page title to remove': '必须指定要删除的页面标题',
  'Must specify page name': '必须指定页面名称',
  'Name of the new profile:': '新配置档名称：',
  'New profile...': '新建配置档...',
  'No contents to save': '没有可保存的内容',
  'No map data is available for map #%d.': '没有地图 #%d 的可用数据。',
  "No page found with title '%s'": "未找到标题为 '%s' 的页面",
  'No pages saved': '暂无已保存的页面',
  Paste: '粘贴',
  'Paste window': '粘贴窗口',
  'Print a /way command when right-clicking the coordinate block': '右键点击坐标块时输出 /way 命令',
  'Prints a version of the /way command that can be shared with others to your chat, when right-clicking the coordinate block': '右键点击坐标块时，在聊天框输出一条可分享给他人的 /way 命令',
  'Profile in use': '当前使用的配置档',
  Profiles: '配置档',
  'Provide an LDB data source for coordinates': '为坐标提供 LDB 数据源',
  'Quest objective positions are not available on this game version.': '当前游戏版本暂不支持获取任务目标位置。',
  'Quest to follow': '要追踪的任务',
  "Removed %d characters from page '%s'": "已移除 %d 个字符（页面：'%s'）",
  'Reset all settings on this page to their defaults?': '确定要将此页的所有设置重置为默认值吗？',
  'Reset profile': '重置配置档',
  'Reset the general options on this page. The Features list and the other pages do not change.': '重置此页的常规选项。功能开关列表与其他页面不会改变。',
  "Reset the profile '%s' to the defaults?": "确定要将配置档 '%s' 重置为默认值吗？",
  'Reset the settings on this page. Other pages and the waypoints do not change.': '重置此页的设置。其他页面与路径点不会改变。',
  'Reset to defaults': '恢复默认设置',
  'Resets the position of the coordinate block if it has been dragged off screen': '如果坐标块被拖出屏幕外，将其位置重置回默认位置',
  "Saved %d characters to page '%s'": "已保存 %d 个字符（页面：'%s'）",
  'Saved pages: %s': '已保存的页面：%s',
  'Shared by all characters': '所有角色共用',
  'Show addon compartment button to open TomTom-Paste window': '在插件收纳菜单显示打开粘贴窗口的按钮',
  'Show minimap button to open TomTom-Paste window': '显示用于打开粘贴窗口的小地图按钮',
  'Showing the TomTom-Paste minimap button': '已显示 TomTom 粘贴窗口小地图按钮',
  'Super-tracked quest': '超级追踪任务',
  'Text color': '文本颜色',
  'The Crazy Arrow has no waypoint': '导航箭头当前没有路径点',
  'The profile that this character uses.': '当前角色使用的配置档。',
  'The saved waypoints. Each character has its own waypoints until you choose another profile. Characters on the same profile share their saved waypoints.': '已保存的路径点。除非选择其他配置档，否则每个角色拥有独立路径点；使用同一配置档的角色会共享路径点。',
  'The settings of TomTom. All characters use the shared profile until you choose another one.': 'TomTom 的设置。除非选择其他配置档，否则所有角色共用默认配置档。',
  "The super-tracked quest follows Blizzard's own quest arrow, with its route through portals and zone exits. The closest quest uses the watched quest with the closest objective.": '超级追踪任务会跟随暴雪原生任务箭头及其穿越传送门和区域出口的路线；最近任务则会选择目标距离最近的已追踪任务。',
  Theme: '主题',
  Themes: '主题外观',
  'There are a few different themes that you can apply to the waypoint arrow, use this section to configure.': '导航箭头提供多种可选主题，可在此处进行配置。',
  'There are a few different themes that you can apply to the waypoints, use this section to configure.': '路径点标记提供多种可选主题，可在此处进行配置。',
  'This character only': '仅限当前角色',
  'This class': '仅限当前职业',
  'Toggle the TomTom Paste Window': '切换 TomTom 粘贴窗口',
  'TomTom Paste': 'TomTom 粘贴窗口',
  'TomTom is capable of providing data sources via LibDataBroker, which allows them to be displayed in any LDB compatible display.  These options enable or disable the individual feeds.': 'TomTom 支持通过 LibDataBroker 提供数据源，以便在任意兼容 LDB 的信息条中显示。以下选项可分别开关各项数据源。',
  'TomTom supports setting multiple waypoints at the same time, and storing and loading pages of waypoints. This section enables you to configure some settings for this feature.': 'TomTom 支持同时设置多个路径点，并可保存和加载多组路径点页面。可在此处配置该功能的相关选项。',
  'TomTom/Block': 'TomTom 坐标块',
  'Turn in: %s': '交任务：%s',
  'Unlock crazy arrow': '解锁导航箭头',
  'Usage: /ttpaste [command]': '用法：/ttpaste [命令]',
  'Version:': '版本：',
  'When you enter combat, the coordinate block will be hidden from view. When you leave combat, it will be re-shown.': '进入战斗时自动隐藏坐标块，离开战斗后重新显示。',
  'When you enter combat, the crazy arrow will be hidden from view. When you leave combat, it will be re-shown.': '进入战斗时自动隐藏导航箭头，离开战斗后重新显示。',
  "You are at (%s) in '%s' (map: %s)": "你当前位于 (%s)，区域：'%s'（地图：%s）",
  'You can customize the display of the crazy arrow with a variety of themes.': '你可以使用多种主题来自定义导航箭头的显示外观。',
  'You can customize the display of the waypoints with a variety of themes.': '你可以使用多种主题来自定义路径点标记的显示外观。',
  '|cffffff78/ttpaste |r - Open a window to paste and execute multiple TomTom commands': '|cffffff78/ttpaste |r - 打开窗口以粘贴并批量执行多条 TomTom 命令',
  '|cffffff78/way arrow clear|r - Clears the waypoint from the Crazy Arrow': '|cffffff78/way arrow clear|r - 清除导航箭头当前指向的路径点',
  '|cffffff78/way arrow remove|r - Removes the waypoint on the Crazy Arrow': '|cffffff78/way arrow remove|r - 删除导航箭头当前指向的路径点',
  '|cffffff78/wayb [desc] |r - Save the current position with optional description': '|cffffff78/wayb [备注] |r - 保存当前位置，可附加备注描述',
  '|cffffff78TomTom |r/way /tway /tomtomway /cway /wayb /wayback /ttpase /tomtom |cffffff78Usage:|r': '|cffffff78TomTom |r/way /tway /tomtomway /cway /wayb /wayback /ttpaste /tomtom |cffffff78用法：|r',
  '|cffffff78TomTom |r/way arrow |cffffff78Usage:|r': '|cffffff78TomTom |r/way arrow |cffffff78用法：|r',
  '|cffffff78TomTom:|r The interface mode has changed. Type /reload so TomTom can update its world map waypoints.': '|cffffff78TomTom：|r 界面模式已变更，请输入 /reload 以更新世界地图路径点。',
  '|cffffff78TomTom|r: Could not send the waypoint (error: %s).': '|cffffff78TomTom|r：无法发送路径点（错误：%s）。',
  '|cffffff78TomTom|r: Could not send the waypoint. The game blocks addon messages inside instances.': '|cffffff78TomTom|r：无法发送路径点，游戏限制在副本内发送插件消息。',

  // --- 4 条上游 Localization.zhCN.lua 明显错译修正 ---
  'Automatically set a waypoint when I die': '死亡时自动设置路径点',
  'Allow control-right clicking on map to create new waypoint': '允许 Ctrl+右键点击地图来创建新的路径点',
  'Allow the corpse arrow to override other waypoints': '允许尸体箭头覆盖其他路径点',
  "%s: No coordinate information found for '%s' at this map level": "%s: 在当前地图层级未找到 '%s' 的坐标信息",
};

const PRINTF_SPECIFIER_RE = /%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z%]/g;

/**
 * 提取字符串中的 printf 格式占位符序列，校验中英文参数数量与类型一致。
 * @param {string} text
 * @returns {string[]}
 */
export function extractFormatSpecifiers(text) {
  return text.match(PRINTF_SPECIFIER_RE) || [];
}

/**
 * 将字符串安全转义为 Lua 双引号字面量。
 * @param {string} value
 * @returns {string}
 */
function quoteLuaString(value) {
  return (
    '"' +
    value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n') +
    '"'
  );
}

/**
 * 校验补丁词条不覆盖斜杠子命令字面量，且每条译文的 printf 占位符与原文一致。
 * @param {Record<string, string>} supplements
 */
export function validateTomTomSupplements(supplements = TOMTOM_ZHCN_SUPPLEMENTS) {
  const reservedSet = new Set(TOMTOM_RESERVED_COMMAND_KEYS);
  for (const [enKey, zhVal] of Object.entries(supplements)) {
    if (reservedSet.has(enKey)) {
      throw new Error(`禁止翻译 TomTom 斜杠子命令保留键：${enKey}`);
    }
    const enSpecs = extractFormatSpecifiers(enKey);
    const zhSpecs = extractFormatSpecifiers(zhVal);
    if (enSpecs.join(',') !== zhSpecs.join(',')) {
      throw new Error(
        `词条占位符不匹配：${enKey} (${enSpecs.join(',') || 'none'}) => ${zhVal} (${zhSpecs.join(',') || 'none'})`
      );
    }
  }
}

/**
 * 为 TomTom.toc 幂等补齐 `Title-zhCN`（保留上游已有 `Notes-zhCN`，缺失时兜底补写），
 * 保留原有换行风格，并校验 `## Interface:` 包含无限服 `16001`。
 * @param {string} tocText
 * @returns {string}
 */
export function patchTomTomToc(tocText) {
  const interfaceMatch = tocText.match(/^##\s*Interface\s*:\s*(.+)$/im);
  if (!interfaceMatch || !/\b16001\b/.test(interfaceMatch[1])) {
    throw new Error('TomTom.toc 的 Interface 字段未包含无限服版本 16001');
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
 * 幂等向 `i18n/Localization.zhCN.lua` 末尾追加简体中文补全与纠错块。
 * 注意：补全块通过 `addon:RegisterLocale('zhCN', { ... })` 覆盖/补充 `addon.L`，
 * 重复执行会先剔除旧的标记块再写入，保证结果完全一致。
 * @param {string} zhCnText
 * @param {Record<string, string>} [supplements]
 * @returns {string}
 */
export function patchTomTomZhCN(zhCnText, supplements = TOMTOM_ZHCN_SUPPLEMENTS) {
  if (!zhCnText.includes('GetLocale() ~= "zhCN"') || !zhCnText.includes('addon:RegisterLocale')) {
    throw new Error('Localization.zhCN.lua 内容异常：缺少 zhCN 判断或 RegisterLocale 调用');
  }
  validateTomTomSupplements(supplements);

  const eol = zhCnText.includes('\r\n') ? '\r\n' : '\n';
  const startIdx = zhCnText.indexOf(SUPPLEMENT_START);
  let base = zhCnText;
  if (startIdx !== -1) {
    const endIdx = zhCnText.indexOf(SUPPLEMENT_END, startIdx);
    if (endIdx !== -1) {
      base =
        zhCnText.slice(0, startIdx).replace(/(?:\r?\n)+$/, '') +
        zhCnText.slice(endIdx + SUPPLEMENT_END.length);
    } else {
      base = zhCnText.slice(0, startIdx).replace(/(?:\r?\n)+$/, '');
    }
  }
  base = base.replace(/(?:\r?\n)+$/, '');

  const entries = Object.entries(supplements).map(
    ([enKey, zhVal]) => `    [${quoteLuaString(enKey)}] = ${quoteLuaString(zhVal)},`
  );

  const block = [
    SUPPLEMENT_START,
    "addon:RegisterLocale('zhCN', {",
    ...entries,
    '})',
    SUPPLEMENT_END,
  ].join(eol);

  return `${base}${eol}${eol}${block}${eol}`;
}

/**
 * 校验并修补 TomTom 压缩包（幂等）。
 * @param {import('jszip')} zip
 * @returns {Promise<{ tocVersion: string | null, supplementedCount: number }>}
 */
export async function patchTomTom(zip) {
  for (const required of TOMTOM_REQUIRED_FILES) {
    if (!zip.file(required)) {
      throw new Error(`TomTom 压缩包缺少 ${required}`);
    }
  }

  const tocPath = `${ADDON_DIR}/${ADDON_DIR}.toc`;
  const tocText = await zip.file(tocPath).async('string');
  const patchedToc = patchTomTomToc(tocText);
  zip.file(tocPath, patchedToc);

  const zhCnPath = `${ADDON_DIR}/i18n/Localization.zhCN.lua`;
  const zhCnText = await zip.file(zhCnPath).async('string');
  const patchedZhCn = patchTomTomZhCN(zhCnText);
  zip.file(zhCnPath, patchedZhCn);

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
    supplementedCount: Object.keys(TOMTOM_ZHCN_SUPPLEMENTS).length,
  };
}
