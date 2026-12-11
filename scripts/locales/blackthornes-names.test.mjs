// Blackthornes zhCN 名字补丁测试
// 运行：npm run test:btnames
//
// 前半部分是纯 JS 侧的辅助函数与补丁本身的自洽性检查；
// 后半部分用 Fengari 在 Node 里真实加载 Core/Names.lua 打出来的 Lua 模块，
// 直接执行 Names.GetTitle / Names.Place —— 光断言补丁文本不足以说明行为正确。
//
// 用例来自实际存档里的数据：箭头标题存的是 "名字 (配方名)" 复合串，
// 而且名字后面可能跟物品链接，不能被模式匹配截断。
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import fengari from 'fengari-web';
import {
  BT_ROOT,
  NAMES_MODULE,
  applyTextPatches,
  btDisplayPatches,
  loadBtNames,
  luaString,
  renderNameLines,
} from './blackthornes-names.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

/**
 * 起一个最小 Lua 环境，加载真实的 Core/Names.lua 补丁模块（不是复制品），
 * 这样 GetTitle / Place 的行为才真的被测到。
 * @param {Record<string, string>} translations 注入 L 表的「英文 → 中文」条目
 */
function loadNamesModule(translations = {}) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);

  // 模拟 Locale/zhCN.lua 建好的 L 表：查不到的键原样返回（与真实插件一致）
  runLua(
    L,
    `__ns = { L = setmetatable({ Format = string.format }, {
        __index = function(_, key) return key end,
     }) }`,
    'boot'
  );

  for (const [en, zh] of Object.entries(translations)) {
    runLua(L, `__ns.L[${luaString(en)}] = ${luaString(zh)}`, 'translation');
  }

  // 模块头部是 `local _, ns = ...`，按插件加载时的约定传入 addonName 与共享表
  const bytes = to_luastring(NAMES_MODULE);
  const status = lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@Core/Names.lua'));
  if (status !== lua.LUA_OK) {
    const err = lua.lua_tojsstring(L, -1);
    lua.lua_pop(L, 1);
    throw new Error(`加载 Core/Names.lua 失败：${err}`);
  }
  lua.lua_pushnil(L);
  lua.lua_getglobal(L, to_luastring('__ns'));
  const callStatus = lua.lua_pcall(L, 2, 0, 0);
  if (callStatus !== lua.LUA_OK) {
    const err = lua.lua_tojsstring(L, -1);
    lua.lua_pop(L, 1);
    throw new Error(`执行 Core/Names.lua 失败：${err}`);
  }
  return L;
}

/** 执行一段 Lua 并取回它的字符串结果 */
function runLua(L, code, chunkName = 'chunk.lua') {
  const bytes = to_luastring(code);
  const status = lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@' + chunkName));
  if (status !== lua.LUA_OK) {
    const err = lua.lua_tojsstring(L, -1);
    lua.lua_pop(L, 1);
    throw new Error(`${chunkName} 语法错误：${err}`);
  }
  const callStatus = lua.lua_pcall(L, 0, 1, 0);
  if (callStatus !== lua.LUA_OK) {
    const err = lua.lua_tojsstring(L, -1);
    lua.lua_pop(L, 1);
    throw new Error(`${chunkName} 运行错误：${err}`);
  }
  const value = lua.lua_tojsstring(L, -1);
  lua.lua_pop(L, 1);
  return value;
}

const FIXTURES = {
  'Lorelae Wintersong': '罗莱尔·冬歌',
  Pexmit: '佩克斯米特',
  Mulgore: '莫高雷',
  'Thunder Bluff': '雷霆崖',
};

test('luaString 转义引号、反斜杠与换行', () => {
  assert.equal(luaString('plain'), '"plain"');
  assert.equal(luaString('say "hi"'), '"say \\"hi\\""');
  assert.equal(luaString('back\\slash'), '"back\\\\slash"');
  assert.equal(luaString('two\nlines'), '"two\\nlines"');
});

test('renderNameLines 跳过空值与重复键', () => {
  const text = renderNameLines({
    npc: { 'Karn Stonehoof': '卡恩·石蹄', Empty: '', 'Karn Stonehoof ': '' },
    place: { 'Karn Stonehoof': '不应覆盖', Mulgore: '莫高雷' },
  });
  assert.equal(text, 'L["Karn Stonehoof"] = "卡恩·石蹄"\nL["Mulgore"] = "莫高雷"');
});

test('loadBtNames 在文件缺失时返回空表而不是抛错', () => {
  const names = loadBtNames(() => {
    throw new Error('ENOENT');
  });
  assert.deepEqual(names, { npc: {}, place: {} });
});

test('loadBtNames 忽略形状不对的 JSON', () => {
  const names = loadBtNames(() => JSON.stringify({ npc: 'nope', place: { A: 'B' } }));
  assert.deepEqual(names, { npc: {}, place: { A: 'B' } });
});

test('applyTextPatches 换算行尾并只替换一次', async () => {
  const zip = new JSZip();
  zip.file(`${BT_ROOT}/Logic/LearnNext.lua`, 'function X()\r\n    return 1\r\nend\r\n');
  const applied = await applyTextPatches(
    zip,
    [{ label: 'x', file: 'Logic/LearnNext.lua', from: 'return 1', to: 'return 2' }],
    () => {}
  );
  assert.equal(applied, 1);
  const text = await zip.file(`${BT_ROOT}/Logic/LearnNext.lua`).async('string');
  assert.equal(text, 'function X()\r\n    return 2\r\nend\r\n');
});

test('applyTextPatches 未命中时告警而不是静默通过', async () => {
  const zip = new JSZip();
  zip.file(`${BT_ROOT}/Logic/LearnNext.lua`, 'nothing here\n');
  const warnings = [];
  const applied = await applyTextPatches(
    zip,
    [{ label: 'missing', file: 'Logic/LearnNext.lua', from: 'absent', to: 'x' }],
    (msg) => warnings.push(msg)
  );
  assert.equal(applied, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /missing/);
});

test('显示点补丁本身自洽（from/to 不同、路径都在 Blackthornes_TS 下）', () => {
  const patches = btDisplayPatches();
  assert.ok(patches.length > 0);
  const labels = new Set();
  for (const patch of patches) {
    assert.notEqual(patch.from, patch.to, `${patch.label} 没有改动`);
    assert.ok(patch.file.endsWith('.lua'), `${patch.label} 的路径不像 Lua 文件`);
    assert.ok(!patch.file.startsWith(`${BT_ROOT}/`), `${patch.label} 的路径不要带包名前缀`);
    assert.ok(!labels.has(patch.label), `补丁标签重复：${patch.label}`);
    labels.add(patch.label);
  }
});

test('箭头标题的存档值必须在读取时翻译（旧存档也要变中文）', () => {
  const patch = btDisplayPatches().find((p) => p.label === 'WayArrow:Place');
  assert.ok(patch, '缺少 WayArrow:Place 补丁');
  // 必须走 Names.Place（返回副本），不能直接改存档里那张表
  assert.match(patch.to, /ns\.Names\.Place\(place\)/);
  assert.doesNotMatch(patch.to, /place\.name\s*=\s*ns\.Names/, '不能原地改写存档里的表');
});

test('Names.GetTitle 只翻名字，括号备注与物品链接原样保留', () => {
  const L = loadNamesModule(FIXTURES);
  const cases = [
    // 实际存档里的值：名字 + 配方名
    [
      'Lorelae Wintersong (公式：附魔披风 - 强防护)',
      '罗莱尔·冬歌 (公式：附魔披风 - 强防护)',
    ],
    // 名字后面跟的是物品链接，模式匹配不能把链接截断或丢掉
    [
      'Pexmit (|Hitem:254124::::::::60:::::|h[图样：符文布护腕]|h|r)',
      '佩克斯米特 (|Hitem:254124::::::::60:::::|h[图样：符文布护腕]|h|r)',
    ],
    // 整串就是名字
    ['Lorelae Wintersong', '罗莱尔·冬歌'],
    // 名字不在表里：原样返回，绝不把括号里的内容翻坏
    ['Unknown Vendor (配方名)', 'Unknown Vendor (配方名)'],
    // 已经是中文：L 表查不到就不动它
    ['罗莱尔·冬歌 (配方名)', '罗莱尔·冬歌 (配方名)'],
    ['', ''],
  ];
  for (const [input, expected] of cases) {
    const code = `return __ns.Names.GetTitle(${luaString(input)})`;
    assert.equal(runLua(L, code, 'GetTitle'), expected, `GetTitle(${JSON.stringify(input)})`);
  }
});

test('Names.Place 返回翻译副本：不改原表，且重复读取拿同一个副本', () => {
  const L = loadNamesModule(FIXTURES);
  const code = `
    -- 模拟角色存档里的表：名字是英文复合串
    local saved = { name = "Lorelae Wintersong (公式：附魔披风 - 强防护)", zone = "Mulgore",
                    map = 1413, x = 51.2, y = 33.8, inside = "Thunder Bluff" }
    saved.x, saved.y = 51.2, 33.8
    local first = __ns.Names.Place(saved)
    local second = __ns.Names.Place(saved)
    -- 存档表必须保持英文原样（否则中文会被写进 WTF）
    local savedName = saved.name
    local savedZone = saved.zone
    -- 副本上其余字段要完整带过来
    local okFields = first.map == 1413 and first.x == 51.2 and first.y == 33.8 and first.inside == "Thunder Bluff"
    -- 同一个原表两次读取必须是同一个副本（State() 按表身份比较）
    local sameIdentity = first == second
    -- 副本是可写的普通表
    first.extra = 1
    local writable = first.extra == 1
    local fresh = __ns.Names.Place({ name = "Pexmit", zone = "Mulgore" })
    return table.concat({
      first.name, first.zone, savedName, savedZone,
      tostring(okFields), tostring(sameIdentity), tostring(writable),
      fresh.name, fresh.zone,
    }, "|")
  `;
  const out = runLua(L, code, 'Place').split('|');
  assert.deepEqual(out, [
    '罗莱尔·冬歌 (公式：附魔披风 - 强防护)', // 副本：标题被翻译
    '莫高雷', // 副本：地区被翻译
    'Lorelae Wintersong (公式：附魔披风 - 强防护)', // 存档原值未被改写
    'Mulgore', // 存档地区未被改写
    'true', // 其余字段完整保留
    'true', // 重复读取返回同一副本
    'true', // 副本可写
    '佩克斯米特', // 另一个表：名字翻译
    '莫高雷', // 另一个表：地区翻译
  ]);
});

test('Names.Place 对非表输入原样返回（nil / 字符串都不炸）', () => {
  const L = loadNamesModule(FIXTURES);
  const code = `
    local function show(v) return tostring(__ns.Names.Place(v)) end
    return table.concat({ show(nil), show("Mulgore"), show(42) }, "|")
  `;
  assert.equal(runLua(L, code, 'Place-nonTable'), 'nil|Mulgore|42');
});

