// ChatScrub 无限服 zhCN 文案补丁单元测试
// 运行：npm run test:chatscrub
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  REQUIRED_FILES,
  ZH_CN_TRANSLATIONS,
  ZH_CN_DEFAULT_KEYWORDS,
  patchChatScrub,
} from './chatscrub.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function tocFixture({ iface = '120105, 120107, 16001', license = 'MIT' } = {}) {
  return [
    `## Interface: ${iface}`,
    '## Title: ChatScrub',
    '## Notes: Hides chat lines that match your keywords or look like gold/boost spam. /scrub',
    '## Author: lonezebra',
    `## X-License: ${license}`,
    '## Version: 1.3.2',
    '## X-Curse-Project-ID: 1760465',
    '## SavedVariables: ChatScrubDB',
    '## SavedVariablesPerCharacter: ChatScrubCharDB',
    '## IconTexture: Interface\\AddOns\\ChatScrub\\Media\\Icon',
    '',
    'Locales.lua',
    'Rules.lua',
    'Repeats.lua',
    'Lists.lua',
    'Share.lua',
    'Core.lua',
    'Bubbles.lua',
    'Windows.lua',
    'Options.lua',
    'Menu.lua',
    'Minimap.lua',
    '',
  ].join('\r\n');
}

function localesFixture() {
  return [
    '-- trimmed upstream Locales.lua shape',
    'local _, ns = ...',
    'local L = setmetatable({}, { __index = function(_, key) return key end })',
    'ns.L = L',
    'local T = {}',
    'T.deDE = {',
    '    ["Close"] = "Schließen",',
    '}',
    'T.esMX = T.esES',
    '',
    'local locale = GetLocale and GetLocale()',
    'for key, value in pairs(T[locale] or {}) do',
    '    rawset(L, key, value)',
    'end',
    '',
  ].join('\n');
}

function coreFixture() {
  return [
    'local addonName, ns = ...',
    'local Rules, Lists = ns.Rules, ns.Lists',
    '',
    'local DEFAULTS = {',
    '    keywords = {},',
    '    trial = {},',
    '    minimap = {},',
    '}',
    '',
    '-- Switches, which a character can keep its own copy of (/scrub char on).',
    'local SETTINGS = {',
    '    enabled = true,',
    '    spamRules = true,',
    "    rules = {},          -- [rule id] = true/false, overrides the rule's default",
    '    repeats = true,',
    '}',
    '',
    'local HELP = {',
    '    "/scrub spam on|off, /scrub on|off, /scrub repeats on|off|<minutes>",',
    '}',
    'local commands = {}',
    'commands.spam = function(rest) toggle("spamRules", rest, "spam rules") end',
    '',
    'local function decide(event, msg, author, channelName, guid)',
    '    local s = cfg()',
    '    if isSelf(author) then',
    '        return false',
    '    end',
    '    local allowed = Lists.Find(db.allowPlayers, author, time())',
    '    if not allowed then',
    '        local where = event == "CHAT_MSG_CHANNEL" and channelName or event',
    '        return true',
    '    end',
    '    return false',
    'end',
    '',
  ].join('\n');
}

function optionsFixture() {
  return [
    'local _, ns = ...',
    'local L = ns.L',
    'local function createMain()',
    '    local s = ns.Settings',
    '    local spamBox, repeatBox = {}, {}',
    '    ns.Widgets.spamBox, ns.Widgets.repeatBox = spamBox, repeatBox',
    '',
    '    local keywords = listBox(panel,',
    '        L["Keywords, one per line (not case-sensitive; matches anywhere in the line; * is a wildcard):"],',
    '        420, 170, joined(function() return ns.GetDB().keywords end), ns.SetKeywords)',
    '    keywords:SetPoint("TOPLEFT", repeatBox, "BOTTOMLEFT", 0, -14)',
    'end',
    '',
  ].join('\n');
}

async function makeZip() {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture());
  zip.file(`${ADDON_DIR}/Locales.lua`, localesFixture());
  zip.file(`${ADDON_DIR}/Core.lua`, coreFixture());
  zip.file(`${ADDON_DIR}/Options.lua`, optionsFixture());
  for (const path of REQUIRED_FILES) {
    if (!zip.file(path)) zip.file(path, `-- ${path}\n`);
  }
  return zip;
}

function placeholderSequence(text) {
  return [...text.matchAll(/%[-+ #0]*\d*(?:\.\d+)?[sdifgqx%]/g)]
    .map(m => m[0])
    .filter(spec => spec !== '%%');
}

test('zhCN 文案覆盖 60 条界面文案且每条占位符与英文原文一致', () => {
  assert.equal(Object.keys(ZH_CN_TRANSLATIONS).length, 60);
  for (const [source, translated] of Object.entries(ZH_CN_TRANSLATIONS)) {
    assert.ok(translated.trim().length > 0, `空翻译：${source}`);
    assert.deepEqual(
      placeholderSequence(translated),
      placeholderSequence(source),
      `占位符不一致：${source}`
    );
  }
  assert.equal(ZH_CN_TRANSLATIONS['Filter chat'], '过滤聊天');
  assert.equal(ZH_CN_TRANSLATIONS['Hide repeated lines'], '隐藏重复消息');
  assert.equal(ZH_CN_TRANSLATIONS['Hide level 1 characters'], '屏蔽 1 级小号发言');
});

test('patchChatScrub 注入 T.zhCN、补齐 TOC 中文元数据并保持 CRLF 与版本号不变', async () => {
  const zip = await makeZip();
  await patchChatScrub(zip);

  const toc = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  assert.match(toc, /^## Interface: 120105, 120107, 16001$/m);
  assert.match(toc, /^## Version: 1\.3\.2$/m);
  assert.match(toc, /^## X-License: MIT$/m);
  assert.match(toc, /^## Title-zhCN: .*ChatScrub.*聊天刷屏过滤.*$/m);
  assert.match(toc, /^## Notes-zhCN: .*\/scrub options.*$/m);
  assert.equal(toc.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(toc.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(!/[^\r]\n/.test(toc), 'CRLF TOC 不应混入裸 LF');

  const locales = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');
  assert.match(locales, /^T\.zhCN = \{$/m);
  assert.equal(locales.match(/^T\.zhCN = \{$/gm).length, 1);
  assert.ok(locales.includes('["Filter chat"] = "过滤聊天"'));
  // 原有语言表与加载逻辑必须原样保留
  assert.ok(locales.includes('T.deDE = {'));
  assert.ok(locales.includes('for key, value in pairs(T[locale] or {}) do'));
});

test('patchChatScrub 幂等：重复调用不会重复注入 zhCN 或 TOC 字段', async () => {
  const zip = await makeZip();
  await patchChatScrub(zip);
  const localesOnce = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');
  const tocOnce = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');

  await patchChatScrub(zip);
  assert.equal(await zip.file(`${ADDON_DIR}/Locales.lua`).async('string'), localesOnce);
  assert.equal(await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string'), tocOnce);
});

test('注入后的 Locales.lua 是合法 Lua，并在 zhCN / enUS 下返回正确文案', async () => {
  const zip = await makeZip();
  await patchChatScrub(zip);
  const locales = await zip.file(`${ADDON_DIR}/Locales.lua`).async('string');

  for (const [locale, expected] of [
    ['zhCN', '过滤聊天'],
    ['enUS', 'Filter chat'],
  ]) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    const setLocale = `GetLocale = function() return ${JSON.stringify(locale)} end`;
    assert.equal(
      lauxlib.luaL_dostring(L, to_luastring(setLocale)),
      lua.LUA_OK,
      '设置 GetLocale 桩失败'
    );
    const bytes = to_luastring(locales);
    assert.equal(
      lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@ChatScrub/Locales.lua')),
      lua.LUA_OK,
      `Lua 语法错误：${lua.lua_tojsstring(L, -1)}`
    );
    lua.lua_pushstring(L, to_luastring('ChatScrub'));
    lua.lua_newtable(L);
    lua.lua_pushvalue(L, -1);
    lua.lua_setglobal(L, to_luastring('__chatscrub_ns'));
    assert.equal(lua.lua_pcall(L, 2, 0, 0), lua.LUA_OK, `Lua 执行错误：${lua.lua_tojsstring(L, -1)}`);

    lua.lua_getglobal(L, to_luastring('__chatscrub_ns'));
    lua.lua_getfield(L, -1, to_luastring('L'));
    lua.lua_getfield(L, -1, to_luastring('Filter chat'));
    assert.equal(lua.lua_tojsstring(L, -1), expected);
  }
});

test('缺少必要文件、缺少 16001 或缺少 MIT 许可证声明时抛错', async () => {
  const missing = await makeZip();
  missing.remove(`${ADDON_DIR}/Locales.lua`);
  await assert.rejects(() => patchChatScrub(missing), /Locales\.lua/);

  const noForever = await makeZip();
  noForever.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture({ iface: '120105, 120107' }));
  await assert.rejects(() => patchChatScrub(noForever), /16001/);

  const noLicense = await makeZip();
  noLicense.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture({ license: 'All Rights Reserved' }));
  await assert.rejects(() => patchChatScrub(noLicense), /X-License: MIT/);
});

test('中文客户端默认关键词仅在 zhCN/zhTW 下注入，英文客户端与原版过滤逻辑不变', async () => {
  assert.equal(ZH_CN_DEFAULT_KEYWORDS.length, 12);
  const zip = await makeZip();
  await patchChatScrub(zip);
  const core = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  assert.ok(core.includes('-- zhCN default keywords (added by wow-addon-web)'));
  assert.ok(core.includes('locale == "zhCN" or locale == "zhTW"'));
  for (const word of ZH_CN_DEFAULT_KEYWORDS) {
    assert.ok(core.includes(`"${word}"`), `缺少中文默认关键词：${word}`);
  }
  // 原有 DEFAULTS 字段与默认开关必须保持原样
  assert.match(core, /^    keywords = \{\},$/m);
  assert.match(core, /^    enabled = true,$/m);
  assert.match(core, /^    repeats = true,$/m);

  // 在 fengari 里用 zhCN 与 enUS 分别执行打补丁后的关键词块
  for (const [locale, count] of [
    ['zhCN', ZH_CN_DEFAULT_KEYWORDS.length],
    ['enUS', 0],
  ]) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    const snippet = core.replace('local addonName, ns = ...', 'local ns = {}');
    const code = `GetLocale = function() return ${JSON.stringify(locale)} end\n${snippet}\nGetLocaleResult = #DEFAULTS.keywords\n`;
    const bytes = to_luastring(code);
    assert.equal(lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@core.lua')), lua.LUA_OK);
    assert.equal(lua.lua_pcall(L, 0, 0, 0), lua.LUA_OK);
    lua.lua_getglobal(L, to_luastring('GetLocaleResult'));
    assert.equal(lua.lua_tojsstring(L, -1), String(count), `${locale} 默认关键词数量`);
  }
});

test('Core.lua 缺少 DEFAULTS 锚点时抛错', async () => {
  const zip = await makeZip();
  zip.file(`${ADDON_DIR}/Core.lua`, 'local addonName, ns = ...\n');
  await assert.rejects(() => patchChatScrub(zip), /DEFAULTS/);
});

test('真实上游 Core.lua 的 CRLF 换行保持不混入裸 LF', async () => {
  const zip = await makeZip();
  zip.file(`${ADDON_DIR}/Core.lua`, coreFixture().replace(/\n/g, '\r\n'));
  await patchChatScrub(zip);
  const core = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  assert.ok(core.includes('-- zhCN default keywords (added by wow-addon-web)'));
  assert.ok(!/[^\r]\n/.test(core), 'CRLF Core.lua 不应混入裸 LF');
  assert.equal((core.match(/zhCN default keywords/g) || []).length, 1);
});

test('patchChatScrub 注入「屏蔽 1 级小号发言」开关、过滤分支、选项与 /scrub lowlevel 命令', async () => {
  const zip = await makeZip();
  await patchChatScrub(zip);
  const core = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  const options = await zip.file(`${ADDON_DIR}/Options.lua`).async('string');

  assert.ok(core.includes('    hideLevelOne = true,'));
  assert.ok(core.includes('local function isLevelOne(guid)'));
  assert.ok(core.includes('GetPlayerInfoByGUID(guid)'));
  assert.ok(core.includes('if s.hideLevelOne and isLevelOne(guid) then'));
  assert.ok(core.includes('db.levelOneHidden = (db.levelOneHidden or 0) + 1'));
  assert.ok(core.includes('commands.lowlevel ='));
  assert.ok(core.includes('/scrub lowlevel on|off - hide messages from level 1 characters'));

  assert.ok(options.includes('L["Hide level 1 characters"], repeatBox'));
  assert.ok(options.includes('function() return s().hideLevelOne end'));
  assert.ok(options.includes('keywords:SetPoint("TOPLEFT", levelOneBox, "BOTTOMLEFT", 0, -14)'));
  assert.ok(!options.includes('keywords:SetPoint("TOPLEFT", repeatBox'));

  // 幂等：二次调用不重复插入任何新块
  const coreOnce = core;
  const optionsOnce = options;
  await patchChatScrub(zip);
  assert.equal(await zip.file(`${ADDON_DIR}/Core.lua`).async('string'), coreOnce);
  assert.equal(await zip.file(`${ADDON_DIR}/Options.lua`).async('string'), optionsOnce);
  assert.equal((coreOnce.match(/local function isLevelOne\(guid\)/g) || []).length, 1);
  assert.equal((coreOnce.match(/commands\.lowlevel =/g) || []).length, 1);
});

test('isLevelOne 读取 GetPlayerInfoByGUID 第 8 个返回值：1 级为真，其他等级/未知/异常/secret 为假', async () => {
  const zip = await makeZip();
  await patchChatScrub(zip);
  const core = await zip.file(`${ADDON_DIR}/Core.lua`).async('string');
  const start = core.indexOf('-- 1级小号发言过滤');
  const end = core.indexOf('local function decide(event', start);
  assert.ok(start >= 0 && end > start, '找不到注入的 isLevelOne 帮助函数');
  const helper = core.slice(start, end);

  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const luaCode = [
    'GetPlayerInfoByGUID = function(guid)',
    '    if guid == "Player-1-1" then return "Mage","MAGE","Human","Human",2,"Bob","",1 end',
    '    if guid == "Player-1-5" then return "Mage","MAGE","Human","Human",2,"Bob","",5 end',
    '    if guid == "Player-1-boom" then error("boom") end',
    '    return nil',
    'end',
    'issecretvalue = function() return false end',
    helper,
    'r_one = isLevelOne("Player-1-1")',
    'r_five = isLevelOne("Player-1-5")',
    'r_unknown = isLevelOne("Player-1-unknown")',
    'r_bad_type = isLevelOne(42)',
    'r_nil = isLevelOne(nil)',
    'r_boom = isLevelOne("Player-1-boom")',
    'issecretvalue = function() return true end',
    'r_secret = isLevelOne("Player-1-1")',
    '',
  ].join('\n');
  const bytes = to_luastring(luaCode);
  assert.equal(
    lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@isLevelOne.lua')),
    lua.LUA_OK,
    `Lua 语法错误：${lua.lua_tojsstring(L, -1)}`
  );
  assert.equal(lua.lua_pcall(L, 0, 0, 0), lua.LUA_OK, `Lua 执行错误：${lua.lua_tojsstring(L, -1)}`);
  for (const [name, expected] of [
    ['r_one', true],
    ['r_five', false],
    ['r_unknown', false],
    ['r_bad_type', false],
    ['r_nil', false],
    ['r_boom', false],
    ['r_secret', false],
  ]) {
    lua.lua_getglobal(L, to_luastring(name));
    assert.equal(lua.lua_toboolean(L, -1), expected, name);
    lua.lua_pop(L, 1);
  }
});
