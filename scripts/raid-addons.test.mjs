// 「打副本」核心插件 Forever 打包规则、目录白名单与完整性校验测试
// 运行：npm run test:raid
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  BIGWIGS_CORE_FOLDERS,
  BIGWIGS_FOREVER_FOLDERS,
  DBM_CORE_FOLDERS,
  DBM_FOREVER_FOLDERS,
  FOREVER_INTERFACE_ID,
  RAID_ADDON_RULES,
  assertForeverInterface,
  copyZipFolders,
  getTopLevelFolder,
  listTopLevelFolders,
  validateRaidAddonPack,
} from './raid-addons.js';

const ALL_KINDS = Object.keys(RAID_ADDON_RULES);

/**
 * 按规则构造一个最小可用的 Forever 插件包。
 * @param {keyof typeof RAID_ADDON_RULES} kind
 * @param {{ interfaceText?: string, versionText?: string, omitFile?: string, extraFiles?: Record<string, string>, overrideFiles?: Record<string, string> }} [options]
 */
function makePack(kind, options = {}) {
  const rule = RAID_ADDON_RULES[kind];
  const zip = new JSZip();
  for (const tocPath of rule.interfaceTocs) {
    zip.file(
      tocPath,
      [
        `## Interface: ${options.interfaceText ?? `11509, ${FOREVER_INTERFACE_ID}, 120107`}`,
        `## Version: ${options.versionText ?? '1.0.0'}`,
        '',
      ].join('\n')
    );
  }
  for (const filePath of rule.requiredFiles) {
    if (filePath === options.omitFile) continue;
    const isChinese = /zhCN|localization\.cn/i.test(filePath);
    const content = options.overrideFiles?.[filePath] ?? (isChinese ? '-- 官方简体中文资源\n' : '-- module\n');
    zip.file(filePath, content);
  }
  for (const [path, content] of Object.entries(options.extraFiles ?? {})) {
    zip.file(path, content);
  }
  return zip;
}

test('四款打副本插件均要求 Forever Interface 16001', () => {
  assert.equal(FOREVER_INTERFACE_ID, '16001');
  assert.deepEqual(ALL_KINDS.sort(), ['bigwigs', 'dbm', 'details', 'threatclassic2']);
  for (const kind of ALL_KINDS) {
    const rule = RAID_ADDON_RULES[kind];
    assert.ok(rule.interfaceTocs.length > 0, `${kind} 缺少 TOC 规则`);
    assert.ok(rule.interfaceTocs.some((p) => p.includes('Camelot') || p.includes('Forever') || p.includes('Raids-Forever') || p.includes('DBM-Core') || p.includes('ThreatClassic2')), `${kind} 未校验 Forever/Camelot 入口`);
    assert.ok(rule.requiredFiles.some((p) => /zhCN|localization\.cn/i.test(p)), `${kind} 未要求简体中文资源`);
  }
});

test('BigWigs 精简目录：保留核心/选项/插件与官方 Forever 模块，不含正式服资料片', () => {
  assert.deepEqual(BIGWIGS_CORE_FOLDERS, ['BigWigs', 'BigWigs_Core', 'BigWigs_Options', 'BigWigs_Plugins']);
  assert.deepEqual(BIGWIGS_FOREVER_FOLDERS, ['BigWigs_Forever']);
  const allowed = RAID_ADDON_RULES.bigwigs.allowedFolders;
  assert.ok(allowed.includes('BigWigs_Forever'));
  for (const officialRetailModule of ['BigWigs_MidnightWorld', 'BigWigs_TheVenomousAbyss', 'BigWigs_MistsOfPandaria']) {
    assert.ok(!allowed.includes(officialRetailModule), `不应把 ${officialRetailModule} 打进 Forever 包`);
  }
});

test('DBM 精简目录：保留核心/GUI/计时器与 Vanilla-Forever 三类模块，剔除正式服与宠物对战', () => {
  assert.deepEqual(DBM_CORE_FOLDERS, ['DBM-Core', 'DBM-GUI', 'DBM-StatusBarTimers']);
  assert.deepEqual(DBM_FOREVER_FOLDERS, ['DBM-Raids-Forever', 'DBM-Raids-Vanilla', 'DBM-Azeroth']);
  const allowed = RAID_ADDON_RULES.dbm.allowedFolders;
  for (const excluded of ['DBM-Midnight', 'DBM-Raids-Midnight', 'DBM-Lairs-Midnight', 'DBM-Brawlers', 'DBM-VPVEM']) {
    assert.ok(!allowed.includes(excluded), `不应把 ${excluded} 打进 Forever 包`);
  }
  for (const required of ['DBM-Raids-Forever', 'DBM-Raids-Vanilla', 'DBM-Azeroth']) {
    assert.ok(allowed.includes(required), `缺少 ${required}`);
  }
});

for (const kind of ALL_KINDS) {
  test(`${kind}: 规则生成的最小完整包通过校验`, async () => {
    const result = await validateRaidAddonPack(kind, makePack(kind));
    assert.equal(result.kind, kind);
    assert.equal(result.label, RAID_ADDON_RULES[kind].label);
    assert.deepEqual(result.tocs, RAID_ADDON_RULES[kind].interfaceTocs);
    assert.ok(result.files >= RAID_ADDON_RULES[kind].interfaceTocs.length + RAID_ADDON_RULES[kind].requiredFiles.length);
    assert.ok(result.folders.length > 0);
  });

  test(`${kind}: TOC 不含 16001 时拒绝发布`, async () => {
    const zip = makePack(kind, { interfaceText: '11509, 120107' });
    await assert.rejects(() => validateRaidAddonPack(kind, zip), /Interface 不包含 16001/);
  });

  test(`${kind}: TOC 缺少 Interface 行时拒绝发布`, async () => {
    const zip = makePack(kind);
    for (const tocPath of RAID_ADDON_RULES[kind].interfaceTocs) {
      zip.file(tocPath, '## Version: 1.0.0\n');
    }
    await assert.rejects(() => validateRaidAddonPack(kind, zip), /缺少 ## Interface 声明/);
  });

  test(`${kind}: 缺少必需文件时拒绝发布`, async () => {
    const target = kind === 'details' ? 'Details/locales/Details-zhCN.lua' : RAID_ADDON_RULES[kind].requiredFiles[0];
    await assert.rejects(
      () => validateRaidAddonPack(kind, makePack(kind, { omitFile: target })),
      new RegExp(`缺少必需资源：${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    );
  });

  test(`${kind}: 缺少任一必需 TOC 时拒绝发布`, async () => {
    const zip = makePack(kind);
    const target = RAID_ADDON_RULES[kind].interfaceTocs[0];
    zip.remove(target);
    await assert.rejects(() => validateRaidAddonPack(kind, zip), /缺少 TOC/);
  });
}

test('未完整打包的 #@project-version@ 占位符被拦截', async () => {
  const zip = makePack('details', { versionText: '#@project-version@' });
  await assert.rejects(() => validateRaidAddonPack('details', zip), /仍是未打包的版本占位符/);
});

test('TOC 缺少 Version 声明时拒绝发布（避免更新检测拿到空版本）', async () => {
  const zip = makePack('threatclassic2', { versionText: '' });
  await assert.rejects(() => validateRaidAddonPack('threatclassic2', zip), /缺少 Version 声明/);
});

test('简体中文资源只有英文/空占位时被拦截', async () => {
  const zip = makePack('bigwigs', {
    overrideFiles: { 'BigWigs_Forever/!Locales/zhCN.lua': '-- English placeholder only\n' },
  });
  await assert.rejects(
    () => validateRaidAddonPack('bigwigs', zip),
    /BigWigs_Forever\/!Locales\/zhCN\.lua 不包含任何中文字符/
  );
});

test('精简白名单内的包出现正式服资料片目录时被拦截', async () => {
  const zip = makePack('bigwigs', {
    extraFiles: { 'BigWigs_MidnightWorld/Encounter.lua': '-- retail only\n' },
  });
  await assert.rejects(
    () => validateRaidAddonPack('bigwigs', zip),
    /包含不属于 Forever 精简范围或未预期的顶层目录：BigWigs_MidnightWorld/
  );

  const dbmZip = makePack('dbm', {
    extraFiles: { 'DBM-Brawlers/DBM-Brawlers.toc': '## Interface: 16001\n' },
  });
  await assert.rejects(() => validateRaidAddonPack('dbm', dbmZip), /DBM-Brawlers/);
});

test('Details! 允许官方包新增扩展模块目录（不设顶层目录白名单）', async () => {
  const zip = makePack('details', {
    extraFiles: { 'Details_NewOfficialPlugin/Details_NewOfficialPlugin_Camelot.toc': '## Interface: 16001\n' },
  });
  const result = await validateRaidAddonPack('details', zip);
  assert.ok(result.folders.includes('Details_NewOfficialPlugin'));
});

test('copyZipFolders 只复制白名单顶层目录的原始字节，并统计跳过的模块', async () => {
  const source = new JSZip();
  const binary = Buffer.from([0x4c, 0x75, 0x61, 0x00, 0xff, 0x10, 0xe4, 0xb8, 0xad]);
  source.file('BigWigs/Core.bin', binary);
  source.file('BigWigs/Locales/zhCN.lua', '-- 简体中文\n');
  source.file('BigWigs_MidnightWorld/Encounter.lua', '-- retail\n');
  source.file('README.md', 'root file');
  source.folder('BigWigs_Forever/');

  const target = new JSZip();
  const stats = await copyZipFolders(target, source, ['BigWigs']);

  assert.deepEqual(stats, { files: 2, skipped: 2 });
  assert.deepEqual(Object.keys(target.files).filter((n) => !target.files[n].dir).sort(), [
    'BigWigs/Core.bin',
    'BigWigs/Locales/zhCN.lua',
  ]);
  assert.ok((await target.file('BigWigs/Core.bin').async('nodebuffer')).equals(binary));
  assert.equal(target.file('BigWigs_MidnightWorld/Encounter.lua'), null);
  assert.equal(target.file('README.md'), null);
});

test('copyZipFolders + validateRaidAddonPack 模拟 BigWigs 双包合并', async () => {
  const core = makePack('bigwigs');
  core.file('BigWigs_MidnightWorld/Retail.lua', '-- retail');
  core.remove('BigWigs_Forever/BigWigs_Forever.toc');
  for (const path of [...RAID_ADDON_RULES.bigwigs.requiredFiles]) {
    if (path.startsWith('BigWigs_Forever/')) core.remove(path);
  }
  const modulePatch = makePack('bigwigs');
  const moduleZip = new JSZip();
  for (const path of Object.keys(modulePatch.files)) {
    const entry = modulePatch.files[path];
    if (!entry.dir && path.startsWith('BigWigs_Forever/')) {
      moduleZip.file(path, await entry.async('nodebuffer'));
    }
  }

  const merged = new JSZip();
  await copyZipFolders(merged, core, BIGWIGS_CORE_FOLDERS);
  await copyZipFolders(merged, moduleZip, BIGWIGS_FOREVER_FOLDERS);
  const result = await validateRaidAddonPack('bigwigs', merged);
  assert.ok(!result.folders.includes('BigWigs_MidnightWorld'));
  assert.ok(result.folders.includes('BigWigs_Forever'));
});

test('getTopLevelFolder / listTopLevelFolders 正确处理正反斜杠与根文件', () => {
  assert.equal(getTopLevelFolder('BigWigs/Core/Loader.lua'), 'BigWigs');
  assert.equal(getTopLevelFolder('BigWigs\\Init_Camelot.lua'), 'BigWigs');
  assert.equal(getTopLevelFolder('README.md'), '');
  const zip = new JSZip();
  zip.file('B/2.lua', '');
  zip.file('A/1.lua', '');
  zip.file('root.txt', '');
  assert.deepEqual(listTopLevelFolders(zip), ['A', 'B']);
});

test('assertForeverInterface 接受多版本列表并拒绝缺失声明', () => {
  assert.doesNotThrow(() => assertForeverInterface('## Interface: 11509, 16001, 120107\n', 'Test'));
  assert.throws(() => assertForeverInterface('## Interface: 11509,160010\n', 'Test'), /Interface 不包含 16001/);
  assert.throws(() => assertForeverInterface('## Version: 1.0\n', 'Test'), /缺少 ## Interface 声明/);
});
