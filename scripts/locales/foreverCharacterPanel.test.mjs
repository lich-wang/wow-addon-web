// ForeverCharacterPanel 简中补丁单元测试
// 运行：npm run test:fcp
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  FOREVER_CHARACTER_PANEL_REQUIRED_FILES,
  ZH_CN_ENCHANTS,
  ZH_CN_STRINGS,
  applyZhCnLocale,
  parseEnchantIds,
  parseEnglishTable,
  patchCore,
  patchEnchants,
  patchFonts,
  patchForeverCharacterPanel,
  patchToc,
} from './foreverCharacterPanel.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function compileLua(code, chunkName) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(L, to_luastring(code), Buffer.byteLength(code), to_luastring(`@${chunkName}`));
  if (status !== lua.LUA_OK) {
    throw new Error(`${chunkName} 语法错误：${lua.lua_tojsstring(L, -1)}`);
  }
  return L;
}

function localesFixture() {
  const entries = Object.entries(ZH_CN_STRINGS).map(([k]) => {
    if (k === 'TALENTS_OPEN') return '    TALENTS_OPEN = "Click to see %s\'s talents.",';
    if (k === 'TALENTS_HIDE') return '    TALENTS_HIDE = "Click to hide %s\'s talents.",';
    if (k === 'OPT_PREVIEW_TIP_KEY') return '    OPT_PREVIEW_TIP_KEY = "Open (%s).",';
    if (k === 'MANA_REGEN_TIP') return '    MANA_REGEN_TIP = "Not casting: %s\\nCasting: %s",';
    if (k === 'DURA_PCT') return '    DURA_PCT = "%d%%",';
    if (k === 'OPT_MISSING') return '    OPT_MISSING = "\\"No enchant\\" at level 60",';
    return `    ${k} = "EN_${k}",`;
  });
  return [
    'local ADDON, ns = ...',
    'local L = {',
    '    TALENTS = TALENTS or "Talents",',
    ...entries,
    '}',
    'local english = {}',
    'for k, v in pairs(L) do english[k] = v end',
    'function ns.ApplyLocale(locale)',
    '    for k, v in pairs(english) do L[k] = v end',
    '    if locale == "frFR" then',
    '        L.NO_ENCHANT = "Non enchanté"',
    '    end',
    'end',
    '',
    'ns.ApplyLocale(GetLocale())',
    'ns.L = L',
    '',
  ].join('\n');
}

function enchantsFixture() {
  const rows = Object.keys(ZH_CN_ENCHANTS)
    .map(Number)
    .sort((a, b) => a - b)
    .map((id) => `    [${id}] = { "EN_${id}", "FR_${id}", "Full EN ${id}", "Full FR ${id}" },`);
  return ['local ADDON, ns = ...', 'ns.Enchants = {', ...rows, '}', ''].join('\n');
}

function coreFixture() {
  return [
    'local ADDON, ns = ...',
    'ns.VERSION = "1.9.8"',
    'ns.FR = GetLocale() == "frFR"',
    'local function TooltipEnchant(unit, slot, link)',
    '    return "Fallback Tooltip"',
    'end',
    'function ns.EnchantText(id, unit, slot, link)',
    '    local e = ns.Enchants and ns.Enchants[id]',
    '    if e then',
    '        if ns.FR then return e[2], e[4] end',
    '        return e[1], e[3]',
    '    end',
    '    local text = TooltipEnchant(unit, slot, link)',
    '    if text then return text, text end',
    '    return ns.L.ENCHANTED, ns.L.ENCHANTED',
    'end',
    '',
  ].join('\n');
}

function fontsFixture() {
  return [
    'local ADDON, ns = ...',
    'local media = "Interface\\\\AddOns\\\\" .. ADDON .. "\\\\Media\\\\"',
    'local regular = media .. "RobotoCondensed-Regular.ttf"',
    'local bold = media .. "RobotoCondensed-Bold.ttf"',
    'function ns.ResolveFont(fontName, emphasis)',
    '    local entry = { regular = "Fonts\\\\FRIZQT__.TTF" }',
    '    local path = emphasis and entry.bold or entry.regular',
    '    return path, path == regular or path == bold',
    'end',
    '',
  ].join('\n');
}

function tocFixture() {
  return [
    '## Interface: 16001',
    '## Title: |cffe6cc80Forever|rCharacterPanel',
    '## Notes: Retail-style character sheet.',
    '## Notes-frFR: La fiche de personnage.',
    '## Author: Asmo',
    '## Version: 1.9.8',
    '## X-Curse-Project-ID: 1824304',
    '',
    'Locales.lua',
    'Core.lua',
    'Fonts.lua',
    'Data\\Enchants.lua',
    '',
  ].join('\n');
}

async function makeAddonZip() {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture());
  zip.file(`${ADDON_DIR}/Locales.lua`, localesFixture());
  zip.file(`${ADDON_DIR}/Core.lua`, coreFixture());
  zip.file(`${ADDON_DIR}/Fonts.lua`, fontsFixture());
  zip.file(`${ADDON_DIR}/Data/Enchants.lua`, enchantsFixture());
  zip.file(`${ADDON_DIR}/LICENSE`, 'MIT License\n');
  return zip;
}

test('parseEnglishTable 提取 local L 且不被 frFR 分支污染', () => {
  const table = parseEnglishTable(localesFixture());
  assert.equal(table.NO_ENCHANT, 'EN_NO_ENCHANT');
  assert.equal(table.TALENTS_OPEN, "Click to see %s's talents.");
  assert.ok(!('TALENTS' in table), '不应包含 TALENTS or ... 非字面量表达式');
  assert.ok(!Object.values(table).includes('Non enchanté'));
});

test('applyZhCnLocale 注入 zhCN 分支、保留 frFR 且幂等', () => {
  const raw = localesFixture();
  const en = parseEnglishTable(raw);
  const once = applyZhCnLocale(raw, en);
  assert.match(once, /if locale == "frFR" then/);
  assert.match(once, /if locale == "zhCN" then/);
  assert.ok(once.includes("L.NO_ENCHANT = '未附魔'"));
  assert.ok(once.includes('\\n'), 'MANA_REGEN_TIP 换行应转义为 \\n');

  const twice = applyZhCnLocale(once, en);
  assert.equal(twice, once);
});

test('applyZhCnLocale 保留 CRLF 且不产生孤立回车', () => {
  const crlf = localesFixture().replace(/\n/g, '\r\n');
  const en = parseEnglishTable(crlf);
  const patched = applyZhCnLocale(crlf, en);
  assert.ok(patched.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(patched), 'CRLF 文件不应混入裸 LF');
  assert.ok(!/\r\r/.test(patched), '不应出现连续双 \\r');
});

test('applyZhCnLocale 缺键或占位符不符时报错', () => {
  const raw = localesFixture();
  const enMissing = parseEnglishTable(raw);
  enMissing.NEW_UNTRANSLATED_KEY = 'Hello';
  assert.throws(() => applyZhCnLocale(raw, enMissing), /NEW_UNTRANSLATED_KEY/);

  const enMismatch = parseEnglishTable(raw);
  enMismatch.TALENTS_OPEN = '%s %s';
  assert.throws(() => applyZhCnLocale(raw, enMismatch), /占位符/);
});

test('ZH_CN_STRINGS 占位符数量与原版契约一致', () => {
  const placeholderKeys = Object.entries(ZH_CN_STRINGS)
    .filter(([, v]) => /%(?:s|d|%)/.test(v))
    .map(([k]) => k)
    .sort();
  assert.deepEqual(placeholderKeys, [
    'DURA_PCT',
    'MANA_REGEN_TIP',
    'OPT_PREVIEW_TIP_KEY',
    'TALENTS_HIDE',
    'TALENTS_OPEN',
  ]);
  assert.equal((ZH_CN_STRINGS.MANA_REGEN_TIP.match(/%s/g) || []).length, 2);
  assert.ok(ZH_CN_STRINGS.DURA_PCT.includes('%d%%'));
});

test('ZH_CN_ENCHANTS 包含全部 233 条非空附魔中文对照', () => {
  const entries = Object.entries(ZH_CN_ENCHANTS);
  assert.equal(entries.length, 233);
  for (const [id, pair] of entries) {
    assert.ok(Array.isArray(pair) && pair.length === 2, `ID ${id} 格式应为 [short, full]`);
    assert.ok(pair[0].trim().length > 0 && pair[1].trim().length > 0, `ID ${id} 不可为空`);
  }
});

test('patchEnchants 幂等注入 ns.EnchantsZH，新 ID 仅告警不抛错', () => {
  const raw = enchantsFixture();
  const once = patchEnchants(raw);
  assert.equal(once.enchantCount, 233);
  assert.deepEqual(once.missingEnchants, []);
  assert.match(once.text, /ns\.EnchantsZH\s*=/);

  const twice = patchEnchants(once.text);
  assert.equal(twice.text, once.text);
  assert.equal(parseEnchantIds(once.text).length, 233);

  const withExtra = raw.replace('ns.Enchants = {\n', 'ns.Enchants = {\n    [99999] = { "New", "Nouveau", "New", "Nouveau" },\n');
  const res = patchEnchants(withExtra);
  assert.deepEqual(res.missingEnchants, [99999]);
});

test('patchCore 与 patchFonts 幂等且锚点缺失时抛错', () => {
  const coreOnce = patchCore(coreFixture());
  assert.match(coreOnce, /ns\.ZH = GetLocale\(\) == "zhCN"/);
  assert.match(coreOnce, /ns\.EnchantsZH/);
  assert.equal(patchCore(coreOnce), coreOnce);
  assert.throws(() => patchCore('local x = 1\n'), /ns\.FR/);

  const fontsOnce = patchFonts(fontsFixture());
  assert.match(fontsOnce, /Fonts\\\\FRIZQT__\.TTF/);
  assert.match(fontsOnce, /Fonts\\\\ARIALN\.TTF/);
  assert.equal(patchFonts(fontsOnce), fontsOnce);
  assert.throws(() => patchFonts('local x = 1\n'), /ResolveFont/);
});

test('patchToc 幂等补写中文标题与说明，并保留 CRLF', () => {
  const crlf = tocFixture().replace(/\n/g, '\r\n');
  const once = patchToc(crlf);
  assert.match(once, /^## Title-zhCN: /m);
  assert.match(once, /^## Notes-zhCN: /m);
  assert.ok(!/[^\r]\n/.test(once));
  assert.equal(patchToc(once), once);
});

test('patchForeverCharacterPanel 端到端且补丁后脚本可通过 fengari 编译与运行', async () => {
  const zip = await makeAddonZip();
  const result = await patchForeverCharacterPanel(zip);
  assert.equal(result.tocVersion, '1.9.8');
  assert.equal(result.enchantCount, 233);
  assert.deepEqual(result.missingEnchants, []);
  for (const req of FOREVER_CHARACTER_PANEL_REQUIRED_FILES) {
    assert.ok(zip.file(req), `缺少 ${req}`);
  }

  // 1) 在真实 Lua VM 中运行 Locales.lua / Data/Enchants.lua / Core.lua（模拟 zhCN 客户端）
  const locales = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');
  const enchants = await zip.file(`${ADDON_DIR}/Data/Enchants.lua`).async('string');
  const core = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  const runHarness = [
    'GetLocale = function() return "zhCN" end',
    'local ns = {}',
    'assert((load or loadstring)([===[' + locales + ']===]))("ForeverCharacterPanel", ns)',
    'assert((load or loadstring)([===[' + core + ']===]))("ForeverCharacterPanel", ns)',
    'assert((load or loadstring)([===[' + enchants + ']===]))("ForeverCharacterPanel", ns)',
    'assert(ns.L.NO_ENCHANT == "未附魔")',
    'assert(ns.L.ILVL == "装等")',
    'local formatted = string.format(ns.L.MANA_REGEN_TIP, "86", "46")',
    'assert(formatted:find("86") and formatted:find("46"))',
    'local short, full = ns.EnchantText(1900)',
    'assert(short == "十字军" and full == "十字军")',
    'local fbShort, fbFull = ns.EnchantText(999999)',
    'assert(fbShort == "Fallback Tooltip" and fbFull == "Fallback Tooltip")',
  ].join('\n');
  const L = compileLua(runHarness, 'RuntimeHarness.lua');
  const rc = lua.lua_pcall(L, 0, 0, 0);
  if (rc !== lua.LUA_OK) {
    assert.fail(`Lua 运行失败 (${rc}): ${lua.lua_tojsstring(L, -1)}`);
  }

  // 2) 编译验证 Fonts.lua（含 CJK 回退补丁）
  const fonts = await zip.file(`${ADDON_DIR}/Fonts.lua`).async('string');
  compileLua(fonts, 'Fonts.lua');
});

test('patchForeverCharacterPanel 缺少必需文件时抛错', async () => {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture());
  await assert.rejects(() => patchForeverCharacterPanel(zip), /Locales\.lua/);
});
