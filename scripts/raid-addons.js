/**
 * 「打副本」核心插件的 Forever 打包规则与完整性校验。
 *
 * BigWigs 与 DBM 的 GitHub Release 同时面向正式服、经典旧世与无限服：
 * - 核心包自带大量正式服资料片模块，直接整包分发会白白增大下载体积；
 * - Forever 的首领模块由上游独立仓库/资产发布，需要与核心包合并。
 *
 * 这里只做「挑选官方文件并合并」，不改写任何 Lua；产物必须保留
 * Interface 16001 声明与官方简体中文资源，缺失时让构建直接失败。
 */
/** WoW Forever（无限服）在 TOC 中的 Interface 版本号 */
export const FOREVER_INTERFACE_ID = '16001';

/** BigWigs：核心包中与 Forever 有关的目录 */
export const BIGWIGS_CORE_FOLDERS = [
  'BigWigs',
  'BigWigs_Core',
  'BigWigs_Options',
  'BigWigs_Plugins',
];

/** BigWigs：官方 BigWigs_Forever 资产中的目录 */
export const BIGWIGS_FOREVER_FOLDERS = ['BigWigs_Forever'];

/** DBM：核心包中与 Forever 有关的目录（不携带正式服资料片与宠物对战模块） */
export const DBM_CORE_FOLDERS = ['DBM-Core', 'DBM-GUI', 'DBM-StatusBarTimers'];

/** DBM：官方 DBM-Vanilla_Forever 资产中的目录（Forever 团本、经典旧世团本、世界首领） */
export const DBM_FOREVER_FOLDERS = ['DBM-Raids-Forever', 'DBM-Raids-Vanilla', 'DBM-Azeroth'];

/**
 * 每个包的验收规则。
 * - allowedFolders：最终产物允许出现的顶层目录；不设置时允许上游新增官方扩展目录。
 * - interfaceTocs：必须存在且 `## Interface:` 包含 16001 的 TOC。
 * - versionTocs：其中必须带 Version 声明、用于写入更新检测清单的主清单（部分从属模块 TOC 没有 Version）。
 * - requiredFiles：必须存在的非 TOC 资源（入口脚本、官方简体中文等）。
 */
export const RAID_ADDON_RULES = {
  bigwigs: {
    label: 'BigWigs',
    allowedFolders: [...BIGWIGS_CORE_FOLDERS, ...BIGWIGS_FOREVER_FOLDERS],
    interfaceTocs: [
      'BigWigs/BigWigs.toc',
      'BigWigs_Core/BigWigs_Core.toc',
      'BigWigs_Options/BigWigs_Options.toc',
      'BigWigs_Plugins/BigWigs_Plugins.toc',
      'BigWigs_Forever/BigWigs_Forever.toc',
    ],
    versionTocs: ['BigWigs/BigWigs.toc', 'BigWigs_Forever/BigWigs_Forever.toc'],
    requiredFiles: [
      'BigWigs/Init_Camelot.lua',
      'BigWigs/Loader.lua',
      'BigWigs/Locales/zhCN.lua',
      'BigWigs/Locales/zhCN_common.lua',
      'BigWigs/Locales/zhCN_bosses.lua',
      'BigWigs_Forever/!Locales/zhCN.lua',
      'BigWigs_Forever/HyjalSummit/Alaro.lua',
      'BigWigs_Forever/TheBarrowDeeps/Umbrinoth.lua',
    ],
  },
  dbm: {
    label: 'Deadly Boss Mods (DBM)',
    allowedFolders: [...DBM_CORE_FOLDERS, ...DBM_FOREVER_FOLDERS],
    interfaceTocs: [
      'DBM-Core/DBM-Core.toc',
      'DBM-GUI/DBM-GUI.toc',
      'DBM-StatusBarTimers/DBM-StatusBarTimers.toc',
      'DBM-Azeroth/DBM-Azeroth.toc',
      'DBM-Raids-Forever/DBM-Raids-Forever.toc',
      'DBM-Raids-Vanilla/DBM-Raids-Vanilla.toc',
    ],
    versionTocs: ['DBM-Core/DBM-Core.toc', 'DBM-Raids-Forever/DBM-Raids-Forever.toc'],
    requiredFiles: [
      'DBM-Core/commonlocal.cn.lua',
      'DBM-Core/localization.cn.lua',
      'DBM-GUI/localization.cn.lua',
      'DBM-Azeroth/localization.cn.lua',
      'DBM-Raids-Forever/localization.cn.lua',
      'DBM-Raids-Vanilla/localization.cn.lua',
    ],
  },
  details: {
    label: 'Details! Damage Meter',
    interfaceTocs: [
      'Details/Details_Camelot.toc',
      'Details_Compare2/Details_Compare2_Camelot.toc',
      'Details_DataStorage/Details_DataStorage_Camelot.toc',
      'Details_EncounterDetails/Details_EncounterDetails_Camelot.toc',
      'Details_RaidCheck/Details_RaidCheck_Camelot.toc',
      'Details_Streamer/Details_Streamer_Camelot.toc',
      'Details_TinyThreat/Details_TinyThreat_Camelot.toc',
      'Details_Vanguard/Details_Vanguard_Camelot.toc',
    ],
    versionTocs: ['Details/Details_Camelot.toc'],
    requiredFiles: ['Details/locales/Details-zhCN.lua'],
  },
  threatclassic2: {
    label: 'ThreatClassic2',
    allowedFolders: ['ThreatClassic2'],
    interfaceTocs: ['ThreatClassic2/ThreatClassic2.toc'],
    versionTocs: ['ThreatClassic2/ThreatClassic2.toc'],
    requiredFiles: [
      'ThreatClassic2/ThreatClassic2.xml',
      'ThreatClassic2/locale/zhCN.lua',
    ],
  },
};

/**
 * @param {string} name - ZIP 条目路径
 * @returns {string} 顶层目录名；根目录文件返回空字符串
 */
export function getTopLevelFolder(name) {
  const normalized = String(name).replace(/\\/g, '/');
  const slash = normalized.indexOf('/');
  return slash === -1 ? '' : normalized.slice(0, slash);
}

/**
 * @param {JSZip} zip
 * @returns {string[]} 排序去重后的顶层目录名
 */
export function listTopLevelFolders(zip) {
  const folders = new Set();
  for (const name of Object.keys(zip.files)) {
    const top = getTopLevelFolder(name);
    if (top) folders.add(top);
  }
  return [...folders].sort();
}

/**
 * 把来源 ZIP 中指定顶层目录下的文件复制到目标 ZIP（保持原始字节，不重新编码）。
 * @param {JSZip} targetZip - 目标压缩包
 * @param {JSZip} sourceZip - 已通过 CRC 校验的来源压缩包
 * @param {string[]} folders - 需要复制的顶层目录白名单
 * @returns {Promise<{ files: number, skipped: number }>} 复制与跳过的条目统计
 */
export async function copyZipFolders(targetZip, sourceZip, folders) {
  const allowed = new Set(folders);
  let files = 0;
  let skipped = 0;
  for (const entry of Object.values(sourceZip.files)) {
    if (entry.dir) continue;
    if (!allowed.has(getTopLevelFolder(entry.name))) {
      skipped += 1;
      continue;
    }
    const data = await entry.async('nodebuffer');
    targetZip.file(entry.name, data, {
      binary: true,
      createFolders: false,
      ...(entry.date ? { date: entry.date } : {}),
    });
    files += 1;
  }
  return { files, skipped };
}

/**
 * 校验 TOC 的 Interface 列表是否显式包含无限服版本。
 * @param {string} tocText
 * @param {string} label
 */
export function assertForeverInterface(tocText, label) {
  const match = tocText.match(/^##\s*Interface:\s*(.+?)\s*$/m);
  if (!match) {
    throw new Error(`${label} 缺少 ## Interface 声明，无法确认支持无限服`);
  }
  const versions = match[1].split(',').map((v) => v.trim());
  if (!versions.includes(FOREVER_INTERFACE_ID)) {
    throw new Error(`${label} 的 Interface 不包含 ${FOREVER_INTERFACE_ID}：${match[1]}`);
  }
}

/**
 * 校验合并后的包是否满足「打副本」插件的 Forever 交付约束。
 * @param {keyof typeof RAID_ADDON_RULES} kind
 * @param {JSZip} zip
 * @returns {Promise<{ kind: string, label: string, folders: string[], files: number, tocs: string[] }>}
 */
export async function validateRaidAddonPack(kind, zip) {
  const rule = RAID_ADDON_RULES[kind];
  if (!rule) throw new Error(`未知的打副本插件包类型：${kind}`);

  const fileNames = new Set(Object.keys(zip.files));
  const folders = listTopLevelFolders(zip);

  if (rule.allowedFolders) {
    const allowed = new Set(rule.allowedFolders);
    const unexpected = folders.filter((folder) => !allowed.has(folder));
    if (unexpected.length > 0) {
      throw new Error(
        `${rule.label} 包含不属于 Forever 精简范围或未预期的顶层目录：${unexpected.join(', ')}`
      );
    }
  }

  for (const required of rule.requiredFiles) {
    if (!fileNames.has(required)) {
      throw new Error(`${rule.label} 缺少必需资源：${required}`);
    }
  }

  for (const tocPath of rule.interfaceTocs) {
    const tocFile = zip.file(tocPath);
    if (!tocFile) {
      throw new Error(`${rule.label} 缺少 TOC：${tocPath}`);
    }
    const tocText = await tocFile.async('string');
    assertForeverInterface(tocText, `${rule.label} (${tocPath})`);
    if (rule.versionTocs.includes(tocPath) && !/^##\s*Version:\s*\S+/m.test(tocText)) {
      throw new Error(`${rule.label} (${tocPath}) 缺少 Version 声明，无法写入更新检测版本清单`);
    }
    if (/^##\s*Version:\s*#@project-version@/m.test(tocText)) {
      throw new Error(`${rule.label} (${tocPath}) 仍是未打包的版本占位符`);
    }
  }

  // 官方简体中文资源必须真实包含中文（防止上游误放空文件或只留英文占位）
  for (const required of rule.requiredFiles) {
    if (!/zhCN|localization\.cn/i.test(required)) continue;
    const text = await zip.file(required).async('string');
    if (!/[\u3400-\u9fff]/.test(text)) {
      throw new Error(`${rule.label} 的简体中文资源 ${required} 不包含任何中文字符`);
    }
  }

  return {
    kind,
    label: rule.label,
    folders,
    files: Object.values(zip.files).filter((entry) => !entry.dir).length,
    tocs: [...rule.interfaceTocs],
  };
}
