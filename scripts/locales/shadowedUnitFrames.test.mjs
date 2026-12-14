// Shadowed Unit Frames Redux 简中补丁与清单校验单元测试
// 运行：npm run test:suf
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  MAIN_DIR,
  OPTIONS_DIR,
  REQUIRED_FILES,
  SUF_ZH_CN_PATCHES,
  patchShadowedUnitFrames,
  patchSufToc,
  patchSufZhCN,
} from './shadowedUnitFrames.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

function zhCnFixture({ bom = true, crlf = true } = {}) {
  const eol = crlf ? '\r\n' : '\n';
  const lines = [
    'if( GetLocale() ~= "zhCN" ) then return end',
    'local L = {}',
    'L["Target of Target"] = "目标的目标"',
    'L["Target of Target of Target"] = "目标的目标的目标"',
    'L["Focus Target"] = "焦点目标"',
    'L["How many people are assisting the unit, for example if you put this on yourself it will show how many people are targeting your target. This includes you in the count!"] = "有多少人在协助这个单位，例如如果你将这个设置为你自己则将显示与哦多少人以你的目标为目标. 这个数目包括你自身!"',
    '',
    'local ShadowUF = select(2, ...)',
    'ShadowUF.L = setmetatable(L, {__index = ShadowUF.L})',
    '',
  ];
  return (bom ? '\uFEFF' : '') + lines.join(eol);
}

function mainTocFixture({ iface = '120000,120107,16001', crlf = true, extraLine = '' } = {}) {
  const eol = crlf ? '\r\n' : '\n';
  const lines = [
    `## Interface: ${iface}`,
    '## Title: Shadowed Unit Frames',
    '## Notes: Moooooooooooooooooo',
    '## Author: Shadowed',
    '## Version: v4.6.17',
    '',
    'localization\\zhCN.lua',
    'ShadowedUnitFrames.lua',
  ];
  if (extraLine) lines.push(extraLine);
  lines.push('');
  return lines.join(eol);
}

function optionsTocFixture({ iface = '120000,120107,16001', crlf = true } = {}) {
  const eol = crlf ? '\r\n' : '\n';
  return [
    `## Interface: ${iface}`,
    '## Title: Shadowed UF (Options)',
    '## Notes: Configuration for Shadowed Unit Frames.',
    '## Dependencies: ShadowedUnitFrames',
    '',
    'config.lua',
    '',
  ].join(eol);
}

async function makeMockZip({ iface = '120000,120107,16001', extraMainScript = '' } = {}) {
  const zip = new JSZip();
  zip.file(`${MAIN_DIR}/${MAIN_DIR}.toc`, mainTocFixture({ iface, extraLine: extraMainScript }));
  zip.file(`${MAIN_DIR}/${MAIN_DIR}.lua`, 'local ShadowUF = select(2, ...)\n');
  zip.file(`${MAIN_DIR}/localization/zhCN.lua`, zhCnFixture());
  zip.file(`${OPTIONS_DIR}/${OPTIONS_DIR}.toc`, optionsTocFixture({ iface }));
  zip.file(`${OPTIONS_DIR}/config.lua`, 'local Config = {}\n');
  return zip;
}

function runZhCnInLua(luaSource) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);

  const setup = `
    function GetLocale() return "zhCN" end
    ShadowUF = { L = {} }
  `;
  const setupBytes = to_luastring(setup);
  assert.equal(lauxlib.luaL_loadbuffer(L, setupBytes, setupBytes.length, to_luastring('@setup.lua')), lua.LUA_OK);
  assert.equal(lua.lua_pcall(L, 0, 0, 0), lua.LUA_OK);

  const stripped = luaSource.replace(/^\uFEFF/, '');
  const bytes = to_luastring(stripped);
  const loadStatus = lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@zhCN.lua'));
  if (loadStatus !== lua.LUA_OK) {
    throw new Error('zhCN.lua 语法错误：' + lua.lua_tojsstring(L, -1));
  }
  lua.lua_pushstring(L, to_luastring('ShadowedUnitFrames'));
  lua.lua_getglobal(L, to_luastring('ShadowUF'));
  const callStatus = lua.lua_pcall(L, 2, 0, 0);
  if (callStatus !== lua.LUA_OK) {
    throw new Error('zhCN.lua 执行错误：' + lua.lua_tojsstring(L, -1));
  }

  return (key) => {
    lua.lua_getglobal(L, to_luastring('ShadowUF'));
    lua.lua_getfield(L, -1, to_luastring('L'));
    lua.lua_pushstring(L, to_luastring(key));
    lua.lua_gettable(L, -2);
    const val = lua.lua_isstring(L, -1) ? lua.lua_tojsstring(L, -1) : null;
    lua.lua_pop(L, 3);
    return val;
  };
}

test('patchSufZhCN 插入缺失词条、修正错别字、保持 BOM 与换行，且幂等', () => {
  const once = patchSufZhCN(zhCnFixture({ bom: true, crlf: true }));
  assert.ok(once.startsWith('\uFEFF'), '应保留 UTF-8 BOM');
  assert.ok(!/[^\r]\n/.test(once), 'CRLF 文件不应混入裸 LF');
  assert.ok(!once.includes('与哦多少人'), '既有错别字应被原地替换');
  for (const [k, v] of Object.entries(SUF_ZH_CN_PATCHES)) {
    assert.ok(once.includes(`L[${JSON.stringify(k)}] = ${JSON.stringify(v)}`), `应包含词条：${k}`);
  }

  const lfOnce = patchSufZhCN(zhCnFixture({ bom: false, crlf: false }));
  assert.ok(!lfOnce.startsWith('\uFEFF'));
  assert.ok(!lfOnce.includes('\r\n'), 'LF 文件不应混入 CRLF');

  const twice = patchSufZhCN(once);
  assert.equal(twice, once, '重复执行 patchSufZhCN 应完全幂等');
});

test('patchSufZhCN 缺少锚点时抛错', () => {
  assert.throws(
    () => patchSufZhCN('local L = {}\nL["A"] = "B"\n'),
    /select\(2, \.\.\.\)/
  );
});

test('打完补丁的 zhCN.lua 可在 fengari Lua 虚拟机正常加载并填充 ShadowUF.L', () => {
  const patched = patchSufZhCN(zhCnFixture());
  const lookup = runZhCnInLua(patched);

  for (const [k, expected] of Object.entries(SUF_ZH_CN_PATCHES)) {
    assert.equal(lookup(k), expected);
  }
  assert.equal(lookup('Target of Target'), '目标的目标');
  assert.equal(lookup('Target of Target of Target'), '目标的目标的目标');
  assert.equal(lookup('Focus Target'), '焦点目标');
});

test('patchSufToc 幂等补写并更新 Title-zhCN / Notes-zhCN，且保持 CRLF', () => {
  const meta = {
    titleZhCN: '|cff00ff00[界面]|r Shadowed Unit Frames Redux (经典头像框体)',
    notesZhCN: '中文说明',
  };
  const once = patchSufToc(mainTocFixture({ crlf: true }), meta);
  assert.ok(!/[^\r]\n/.test(once), 'CRLF TOC 不应混入裸 LF');
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(once.includes(`## Title-zhCN: ${meta.titleZhCN}`));
  assert.ok(once.includes(`## Notes-zhCN: ${meta.notesZhCN}`));

  const twice = patchSufToc(once, meta);
  assert.equal(twice, once);

  const updated = patchSufToc(once, { titleZhCN: meta.titleZhCN, notesZhCN: '新说明' });
  assert.equal(updated.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(updated.includes('## Notes-zhCN: 新说明'));
});

test('patchShadowedUnitFrames 端到端补丁成功且可重复执行', async () => {
  const zip = await makeMockZip();
  const { tocVersion } = await patchShadowedUnitFrames(zip);
  assert.equal(tocVersion, 'v4.6.17');

  for (const required of REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const mainTocOnce = await zip.file(`${MAIN_DIR}/${MAIN_DIR}.toc`).async('string');
  const optionsTocOnce = await zip.file(`${OPTIONS_DIR}/${OPTIONS_DIR}.toc`).async('string');
  const zhOnce = await zip.file(`${MAIN_DIR}/localization/zhCN.lua`).async('string');

  assert.match(mainTocOnce, /^## Title-zhCN: /m);
  assert.match(optionsTocOnce, /^## Title-zhCN: /m);
  assert.ok(zhOnce.includes('"单位姓氏"'));

  await patchShadowedUnitFrames(zip);
  assert.equal(await zip.file(`${MAIN_DIR}/${MAIN_DIR}.toc`).async('string'), mainTocOnce);
  assert.equal(await zip.file(`${OPTIONS_DIR}/${OPTIONS_DIR}.toc`).async('string'), optionsTocOnce);
  assert.equal(await zip.file(`${MAIN_DIR}/localization/zhCN.lua`).async('string'), zhOnce);
});

test('patchShadowedUnitFrames 遇到缺失必需文件、缺少 16001 或缺失 TOC 脚本时抛错', async () => {
  const missingFileZip = await makeMockZip();
  missingFileZip.remove(`${OPTIONS_DIR}/config.lua`);
  await assert.rejects(() => patchShadowedUnitFrames(missingFileZip), /config\.lua/);

  const retailOnlyZip = await makeMockZip({ iface: '120000,120107' });
  await assert.rejects(() => patchShadowedUnitFrames(retailOnlyZip), /16001/);

  const missingScriptZip = await makeMockZip({ extraMainScript: 'modules\\missing.lua' });
  await assert.rejects(() => patchShadowedUnitFrames(missingScriptZip), /missing\.lua/);
});
