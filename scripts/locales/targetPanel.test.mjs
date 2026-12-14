// TargetPanel 简中补丁与清单校验单元测试
// 运行：npm run test:targetpanel
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  REQUIRED_FILES,
  patchTargetPanel,
  patchTargetPanelCore,
  patchTargetPanelSettings,
  patchTargetPanelToc,
  patchTargetPanelUnits,
} from './targetPanel.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function tocFixture({ iface = '16001', crlf = true, extraLine = '' } = {}) {
  const eol = crlf ? '\r\n' : '\n';
  const lines = [
    `## Interface: ${iface}`,
    '## Title: TargetPanel (Forever)',
    '## Notes: Compact targeting unit frames for WoW Forever Beta.',
    '## Author: Sitttar',
    '## Version: 1.0.1-forever-beta',
    '',
    'Core.lua',
    'Units.lua',
    'Settings.lua',
  ];
  if (extraLine) lines.push(extraLine);
  lines.push('');
  return lines.join(eol);
}

function coreFixture() {
  return [
    'TargetPanel = TargetPanel or {}',
    'local addon = TargetPanel',
    'addon.defaults = { units = { "focus", "focustarget", "targettarget" } }',
    'addon.unitDefinitions = {',
    '  focus = {',
    '    name = "Focus",',
    '    unit = "focus",',
    '  },',
    '  focustarget = {',
    '    name = "Focus Target",',
    '    unit = "focustarget",',
    '  },',
    '  targettarget = {',
    '    name = "Target of Target",',
    '    unit = "targettarget",',
    '  },',
    '  target = {',
    '    name = "Target",',
    '    unit = "target",',
    '  },',
    '  pet = {',
    '    name = "Pet",',
    '    unit = "pet",',
    '  },',
    '  pettarget = {',
    '    name = "Pet Target",',
    '    unit = "pettarget",',
    '  },',
    '}',
    '',
  ].join('\r\n');
}

function unitsFixture() {
  return [
    'local UNIT_TAGS = { focus = "FO", focustarget = "FT", targettarget = "TT" }',
    'local RAID_MARKERS = {',
    '  { index = 8, name = "Skull", r = 1 },',
    '  { index = 7, name = "Cross", r = 1 },',
    '  { index = 6, name = "Square", r = 0.1 },',
    '  { index = 5, name = "Moon", r = 1 },',
    '  { index = 4, name = "Triangle", r = 0.1 },',
    '  { index = 3, name = "Diamond", r = 0.8 },',
    '  { index = 2, name = "Circle", r = 1 },',
    '  { index = 1, name = "Star", r = 1 },',
    '  { index = 0, name = "None", r = 1 },',
    '}',
    'local function WarnCombat()',
    '  print("Raid marker menu is unavailable during combat.")',
    'end',
    'local function ShowFocusTip(GameTooltip)',
    '  local badge = "F+"',
    '  GameTooltip:SetText(',
    '    "Focus"',
    '  )',
    '  GameTooltip:AddLine("Left-click: Set current target as Focus")',
    '  GameTooltip:AddLine("Right-click: Clear Focus")',
    '  GameTooltip:AddLine("Focus Target follows the focused unit\'s target.")',
    'end',
    'local status = "DEAD"',
    'local function ShowUnitTip(GameTooltip)',
    '  GameTooltip:AddLine("Left-click to target")',
    '  GameTooltip:AddLine("Right-click for raid marker")',
    '  GameTooltip:AddLine("No unit available")',
    'end',
    '',
  ].join('\r\n');
}

function settingsFixture() {
  return [
    'local function CheckCombat()',
    '  print("Settings cannot be changed during combat.")',
    '  print("Orientation cannot be changed during combat.")',
    '  print("Settings cannot be opened during combat.")',
    'end',
    'local labels = {',
    '  "Panel layout", "Show TargetPanel", "Hide Blizzard Focus Frame",',
    '  "Orientation", "Vertical", "Horizontal", "Width", "Height", "Frame spacing",',
    '  "Lock panel position", "Focus button", "Position", "Above", "Below",',
    '  "Show Focus button", "Focus button size", "Horizontal offset", "Vertical offset",',
    '  "Frame appearance", "Portrait size", "Health height", "Power height",',
    '  "HP -> Power gap", "Cast height", "Power -> Cast gap", "Cast icon size",',
    '  "Visible elements", "Show power", "Show cast", "Cast icon", "Cast name",',
    '  "Unit label", "Reaction", "Active frames", "Available frames",',
    '  "All available frames are active.", "Layout", "Appearance", "Frames",',
    '  "Compact targeting frames for WoW Forever", "Close",',
    '  "Left-click to open settings.", "Drag to move around the minimap.",',
    '}',
    'local cmds = { "/targetpanel", "/tp", "lock", "unlock", point = "CENTER" }',
    'local msgs = { "Position locked.", "Position unlocked." }',
    '',
  ].join('\r\n');
}

async function makeMockZip({ iface = '16001', extraScript = '', backslash = false } = {}) {
  const zip = new JSZip();
  const sep = backslash ? '\\' : '/';
  zip.file(`${ADDON_DIR}${sep}${ADDON_DIR}.toc`, tocFixture({ iface, extraLine: extraScript }));
  zip.file(`${ADDON_DIR}${sep}Core.lua`, coreFixture());
  zip.file(`${ADDON_DIR}${sep}Units.lua`, unitsFixture());
  zip.file(`${ADDON_DIR}${sep}Settings.lua`, settingsFixture());
  return zip;
}

function assertValidLuaSyntax(name, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const bytes = to_luastring(source);
  const status = lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring(`@${name}`));
  if (status !== lua.LUA_OK) {
    throw new Error(`${name} Lua 语法错误：${lua.lua_tojsstring(L, -1)}`);
  }
}

test('patchTargetPanelToc 幂等补写并更新 Title-zhCN / Notes-zhCN，保持 CRLF', () => {
  const once = patchTargetPanelToc(tocFixture({ crlf: true }));
  assert.ok(!/[^\r]\n/.test(once), 'CRLF TOC 不应混入裸 LF');
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);

  const twice = patchTargetPanelToc(once);
  assert.equal(twice, once);

  const preExisting = tocFixture() + '## Title-zhCN: 旧标题\r\n## Notes-zhCN: 旧说明\r\n';
  const normalized = patchTargetPanelToc(preExisting);
  assert.equal(normalized.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(normalized.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(!normalized.includes('旧标题'));
});

test('patchTargetPanelCore / Units / Settings 完整汉化且保留内部键、缩写与命令，且幂等', () => {
  const coreOnce = patchTargetPanelCore(coreFixture());
  assert.ok(coreOnce.includes('name = "焦点",'));
  assert.ok(coreOnce.includes('name = "焦点目标",'));
  assert.ok(coreOnce.includes('name = "目标的目标",'));
  assert.ok(coreOnce.includes('name = "宠物目标",'));
  assert.ok(coreOnce.includes('unit = "focustarget"'));
  assert.equal(patchTargetPanelCore(coreOnce), coreOnce);

  const unitsOnce = patchTargetPanelUnits(unitsFixture());
  assert.ok(unitsOnce.includes('name = "骷髅",'));
  assert.ok(unitsOnce.includes('name = "无标记",'));
  assert.ok(unitsOnce.includes('"焦点"'));
  assert.ok(unitsOnce.includes('"战斗中无法打开团队标记菜单。"'));
  assert.ok(unitsOnce.includes('"左键：选中该目标"'));
  assert.ok(unitsOnce.includes('"死亡"'));
  assert.ok(unitsOnce.includes('focus = "FO"'));
  assert.ok(unitsOnce.includes('"F+"'));
  assert.equal(patchTargetPanelUnits(unitsOnce), unitsOnce);

  const settingsOnce = patchTargetPanelSettings(settingsFixture());
  assert.ok(settingsOnce.includes('"隐藏暴雪原生焦点框体"'));
  assert.ok(settingsOnce.includes('"战斗中无法修改设置。"'));
  assert.ok(settingsOnce.includes('"已启用框体"'));
  assert.ok(settingsOnce.includes('"关闭"'));
  assert.ok(settingsOnce.includes('"/tp"'));
  assert.ok(settingsOnce.includes('"lock"'));
  assert.ok(settingsOnce.includes('point = "CENTER"'));
  assert.equal(patchTargetPanelSettings(settingsOnce), settingsOnce);

  assertValidLuaSyntax('Core.lua', coreOnce);
  assertValidLuaSyntax('Units.lua', unitsOnce);
  assertValidLuaSyntax('Settings.lua', settingsOnce);
});

test('patchTargetPanel 端到端补丁成功（含反斜杠路径归一化）且可重复执行', async () => {
  const zip = await makeMockZip({ backslash: true });
  const { tocVersion } = await patchTargetPanel(zip);
  assert.equal(tocVersion, '1.0.1-forever-beta');
  assert.ok(!Object.keys(zip.files).some((k) => k.includes('\\')), '反斜杠条目名应已归一化为 /');

  for (const required of REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const tocOnce = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  const coreOnce = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  const unitsOnce = await zip.file(`${ADDON_DIR}/Units.lua`).async('string');
  const settingsOnce = await zip.file(`${ADDON_DIR}/Settings.lua`).async('string');

  assert.match(tocOnce, /^## Title-zhCN: /m);
  assert.match(tocOnce, /^## Notes-zhCN: /m);

  await patchTargetPanel(zip);
  assert.equal(await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string'), tocOnce);
  assert.equal(await zip.file(`${ADDON_DIR}/Core.lua`).async('string'), coreOnce);
  assert.equal(await zip.file(`${ADDON_DIR}/Units.lua`).async('string'), unitsOnce);
  assert.equal(await zip.file(`${ADDON_DIR}/Settings.lua`).async('string'), settingsOnce);
});

test('patchTargetPanel 遇到缺失必需文件、缺少 16001 或缺失 TOC 脚本时抛错', async () => {
  const missingFileZip = await makeMockZip();
  missingFileZip.remove(`${ADDON_DIR}/Settings.lua`);
  await assert.rejects(() => patchTargetPanel(missingFileZip), /Settings\.lua/);

  const wrongFlavorZip = await makeMockZip({ iface: '120000' });
  await assert.rejects(() => patchTargetPanel(wrongFlavorZip), /16001/);

  const missingScriptZip = await makeMockZip({ extraScript: 'Missing.lua' });
  await assert.rejects(() => patchTargetPanel(missingScriptZip), /Missing\.lua/);
});
