// TomTom 简体中文补全、错译修正与 TOC 元数据补丁测试
// 运行：npm run test:tomtom
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  ADDON_DIR,
  TOMTOM_REQUIRED_FILES,
  TOMTOM_RESERVED_COMMAND_KEYS,
  TOMTOM_ZHCN_SUPPLEMENTS,
  patchTomTom,
  patchTomTomToc,
  patchTomTomZhCN,
  validateTomTomSupplements,
} from './tomtom.js';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

function tocFixture({ withNotesZh = true, interfaceLine = '120107, 11509, 16001' } = {}) {
  const lines = [
    `## Interface: ${interfaceLine}`,
    '## Title: TomTom',
    '## Version: v4.5.0-release',
    '## Notes: Acts as your portable navigation assistant',
  ];
  if (withNotesZh) {
    lines.push('## Notes-zhCN:一个简单的导航助手。');
  }
  lines.push(
    '## SavedVariables: TomTomDB, TomTomWaypointsM',
    '',
    'AddonCore.lua',
    'i18n\\Localization.enUS.lua',
    'i18n\\Localization.zhCN.lua',
    'core\\core.lua',
    'core\\waypoints.lua',
    'modules\\slash.lua',
    'modules\\crazy_arrow\\crazy_arrow.lua',
    ''
  );
  return lines.join('\n');
}

function zhCnFixture() {
  return [
    '--Localization.zhCN.lua',
    '',
    'if GetLocale() ~= "zhCN" then return end',
    '',
    'local addonName, addon = ...',
    'local baseLocale = {',
    '    ["%d yards"] = "%d 码",',
    '    ["Automatically set a waypoint when I die"] = "发呆时自动设置路径点",',
    '    ["Allow control-right clicking on map to create new waypoint"] = "允许使用右键点击地图来创建新的路径点",',
    '}',
    '',
    "addon:RegisterLocale('zhCN', baseLocale)",
    '',
  ].join('\n');
}

function makeTomTomZip({ tocOpts } = {}) {
  const zip = new JSZip();
  zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`, tocFixture(tocOpts));
  zip.file(`${ADDON_DIR}/AddonCore.lua`, 'local _, addon = ...\n');
  zip.file(`${ADDON_DIR}/i18n/Localization.enUS.lua`, 'local _, addon = ...\n');
  zip.file(`${ADDON_DIR}/i18n/Localization.zhCN.lua`, zhCnFixture());
  zip.file(`${ADDON_DIR}/core/core.lua`, 'local _, addon = ...\n');
  zip.file(`${ADDON_DIR}/core/waypoints.lua`, 'local _, addon = ...\n');
  zip.file(`${ADDON_DIR}/modules/slash.lua`, 'local _, addon = ...\n');
  zip.file(`${ADDON_DIR}/modules/crazy_arrow/crazy_arrow.lua`, 'local _, addon = ...\n');
  return zip;
}

/**
 * 在 fengari Lua 虚拟机中执行 Localization.zhCN.lua 并返回注册到 addon.L 的表。
 */
function runZhCnInLua(code) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const bootstrap = `
    function GetLocale() return "zhCN" end
    __test_addon = {
      L = {},
      RegisterLocale = function(self, locale, tbl)
        if locale == "zhCN" then
          for k, v in pairs(tbl) do self.L[k] = v end
        end
      end
    }
  `;
  assert.equal(lauxlib.luaL_dostring(L, to_luastring(bootstrap)), lua.LUA_OK);

  const loadStatus = lauxlib.luaL_loadbuffer(
    L,
    to_luastring(code),
    Buffer.byteLength(code),
    to_luastring('@Localization.zhCN.lua')
  );
  assert.equal(
    loadStatus,
    lua.LUA_OK,
    `Localization.zhCN.lua 语法错误: ${loadStatus === lua.LUA_OK ? '' : to_jsstring(lua.lua_tostring(L, -1))}`
  );

  // 传入 vararg: ("TomTom", __test_addon)
  lua.lua_pushstring(L, to_luastring('TomTom'));
  lua.lua_getglobal(L, to_luastring('__test_addon'));
  const callStatus = lua.lua_pcall(L, 2, 0, 0);
  assert.equal(
    callStatus,
    lua.LUA_OK,
    `Localization.zhCN.lua 运行错误: ${callStatus === lua.LUA_OK ? '' : to_jsstring(lua.lua_tostring(L, -1))}`
  );

  lua.lua_getglobal(L, to_luastring('__test_addon'));
  lua.lua_getfield(L, -1, to_luastring('L'));
  const result = {};
  lua.lua_pushnil(L);
  while (lua.lua_next(L, -2) !== 0) {
    const key = to_jsstring(lua.lua_tostring(L, -2));
    const val = to_jsstring(lua.lua_tostring(L, -1));
    result[key] = val;
    lua.lua_pop(L, 1);
  }
  return result;
}

test('patchTomTomToc 补齐 Title-zhCN、保留上游 Notes-zhCN 且幂等并保持 CRLF', () => {
  const crlf = tocFixture({ withNotesZh: true }).replace(/\n/g, '\r\n');
  const once = patchTomTomToc(crlf);
  assert.match(once, /^## Title-zhCN: .*TomTom/m);
  assert.match(once, /^## Notes-zhCN:一个简单的导航助手。$/m);
  assert.equal(once.match(/^## Title-zhCN:/gm).length, 1);
  assert.equal(once.match(/^## Notes-zhCN:/gm).length, 1);
  assert.ok(once.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(once), 'CRLF 文件不应混入裸 LF');

  const twice = patchTomTomToc(once);
  assert.equal(twice, once);
});

test('patchTomTomToc 在上游缺失 Notes-zhCN 时补全兜底中文说明', () => {
  const once = patchTomTomToc(tocFixture({ withNotesZh: false }));
  assert.match(once, /^## Title-zhCN: /m);
  assert.match(once, /^## Notes-zhCN: .+\/tomtom 打开设置/m);
  assert.equal(patchTomTomToc(once), once);
});

test('patchTomTomToc 在 Interface 缺少 16001 时抛错', () => {
  assert.throws(
    () => patchTomTomToc(tocFixture({ interfaceLine: '120107, 11509' })),
    /16001/
  );
});

test('TOMTOM_ZHCN_SUPPLEMENTS 不覆盖斜杠命令保留键，且占位符全部匹配', () => {
  for (const reserved of TOMTOM_RESERVED_COMMAND_KEYS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(TOMTOM_ZHCN_SUPPLEMENTS, reserved),
      false,
      `不应翻译斜杠子命令保留键: ${reserved}`
    );
  }
  assert.doesNotThrow(() => validateTomTomSupplements(TOMTOM_ZHCN_SUPPLEMENTS));
  assert.throws(
    () => validateTomTomSupplements({ list: '列表' }),
    /保留键/
  );
  assert.throws(
    () => validateTomTomSupplements({ 'Found %d items': '找到物品' }),
    /占位符不匹配/
  );
});

test('patchTomTomZhCN 幂等、保持换行风格并修正错译', () => {
  const crlf = zhCnFixture().replace(/\n/g, '\r\n');
  const once = patchTomTomZhCN(crlf);
  assert.ok(once.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(once), 'CRLF 文件不应混入裸 LF');
  assert.match(once, /死亡时自动设置路径点/);
  assert.equal(once.match(/\[wow\.lich\.tech zhCN supplement start\]/g).length, 1);

  const twice = patchTomTomZhCN(once);
  assert.equal(twice, once);
});

test('patchTomTom 端到端校验必需文件、补全块在 Lua 中可执行且保留原词条与补全词条', async () => {
  const zip = makeTomTomZip();
  const res = await patchTomTom(zip);
  assert.equal(res.tocVersion, 'v4.5.0-release');
  assert.equal(res.supplementedCount, Object.keys(TOMTOM_ZHCN_SUPPLEMENTS).length);

  for (const required of TOMTOM_REQUIRED_FILES) {
    assert.ok(zip.file(required), `缺少 ${required}`);
  }

  const toc = await zip.file(`${ADDON_DIR}/${ADDON_DIR}.toc`).async('string');
  assert.match(toc, /^## Title-zhCN: /m);

  const zhCnLua = await zip.file(`${ADDON_DIR}/i18n/Localization.zhCN.lua`).async('string');
  const localeTable = runZhCnInLua(zhCnLua);
  // 上游原词条保留
  assert.equal(localeTable['%d yards'], '%d 码');
  // 错译修正生效
  assert.equal(localeTable['Automatically set a waypoint when I die'], '死亡时自动设置路径点');
  assert.equal(
    localeTable['Allow control-right clicking on map to create new waypoint'],
    '允许 Ctrl+右键点击地图来创建新的路径点'
  );
  // 新增缺失词条生效
  assert.equal(localeTable['%d yards away'], '距离 %d 码');
  assert.equal(localeTable['Paste window'], '粘贴窗口');
  assert.equal(localeTable['Hide during combat'], '战斗中隐藏');
  // 命令保留键未被注入
  for (const reserved of TOMTOM_RESERVED_COMMAND_KEYS) {
    assert.equal(localeTable[reserved], undefined, `保留键不应出现在补丁结果中: ${reserved}`);
  }
});

test('patchTomTom 在缺少核心文件或 TOC 引用缺失文件时抛错', async () => {
  const missingCore = makeTomTomZip();
  missingCore.remove(`${ADDON_DIR}/modules/slash.lua`);
  await assert.rejects(() => patchTomTom(missingCore), /slash\.lua/);

  const missingListed = makeTomTomZip();
  missingListed.remove(`${ADDON_DIR}/core/core.lua`);
  await assert.rejects(() => patchTomTom(missingListed), /core\.lua/);
});
