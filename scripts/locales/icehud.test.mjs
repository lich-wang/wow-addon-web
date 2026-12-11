// IceHUD zhCN 覆盖补丁测试
// 运行：npm run test:icehud
//
// 起因：上游 IceHUD 的 CastBar 模块默认 showBlizzCast = false，会把暴雪原生施法条
// 的施法条 UnregisterAllEvents 掉；而 zhCN.lua 把 Show default cast bar 错译成
// 「显示减益施放条」，玩家根本找不到恢复原生施法条的开关。
//
// 因此除了补缺失（ICEHUD_TRANSLATIONS），还需要一层能覆盖错译/未译的
// ICEHUD_OVERRIDES。这些用例锁定三件事：
//   1. 覆盖表里的键只要存在就必须被替换成译文（含 CRLF 行尾保持）；
//   2. 不存在的键不能被凭空追加（避免与上游键集合漂移）；
//   3. 打完补丁的 zhCN.lua 仍是合法 Lua，且不产生重复键。
import test from 'node:test';
import assert from 'node:assert/strict';
import fengari from 'fengari-web';
import {
  ICEHUD_OVERRIDES,
  ICEHUD_TRANSLATIONS,
  applyIceHUDOverrides,
  patchIceHUDZhCN,
} from './icehud.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;

/** 与上游 zhCN.lua 同构的最小样本（CRLF 行尾，含注释前缀 / 错译 / true / 多行长括号） */
function upstreamFixture() {
  return [
    'local L = LibStub("AceLocale-3.0"):NewLocale("IceHUD", "zhCN")',
    'if not L then return end',
    '',
    '--[[Translation missing --]]',
    'L["A custom bar has been created and can be configured through Module Settings => MyCustomBar. It is highly recommended that you change the bar name of this module so that it\'s easier to identify."] = "A custom bar has been created and can be configured through Module Settings => MyCustomBar. It is highly recommended that you change the bar name of this module so that it\'s easier to identify."',
    'L["Show default cast bar"] = "显示减益施放条"',
    'L["Whether or not to show the default cast bar."] = "无论是不是显示默认值施放条"',
    'L["Reverse channeling"] = "翻转通道"',
    'L["Respect lag tolerance"] = "Respect lag tolerance"',
    'L["Failed"] = true',
    'L["Abbreviate health"] = "缩短治疗"',
    'L[ [=[DogTag-formatted string to use for the left side of the bar.',
    '',
    'Nothing here should be matched.]=] ] = [=[DogTag-formatted string to use for the left side of the bar.]=]',
    '',
  ].join('\r\n');
}

/** 在 fengari 里加载 zhCN.lua（用 AceLocale 桩，查不到的键返回键名） */
function loadZhCN(luaSource) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const stub = `LibStub = function(_, silent)
    return { NewLocale = function(_, locale)
      return setmetatable({}, { __index = function(_, k) return k end })
    end }
  end`;
  for (const code of [stub, luaSource]) {
    const bytes = to_luastring(code);
    const status = lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@zhCN.lua'));
    if (status !== lua.LUA_OK) {
      throw new Error('zhCN.lua 语法错误：' + lua.lua_tojsstring(L, -1));
    }
    if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) {
      throw new Error('zhCN.lua 执行错误：' + lua.lua_tojsstring(L, -1));
    }
  }
  return L;
}

/** 取出打完补丁后某个键的 Lua 字面值行 */
function lineFor(luaSource, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = luaSource.match(new RegExp(`^L\\["${escaped}"\\][ \\t]*=[ \\t]*(.*)$`, 'm'));
  return match ? match[1] : null;
}

test('施法条开关的错译必须被覆盖成「显示暴雪默认施法条」', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());

  assert.equal(lineFor(patched, 'Show default cast bar'), '"显示暴雪默认施法条"');
  assert.match(lineFor(patched, 'Whether or not to show the default cast bar.'), /暴雪自带的默认施法条/);
  // 覆盖必须打在上游原文上，不能留下旧错译
  assert.ok(!patched.includes('显示减益施放条'));
  assert.ok(!patched.includes('无论是不是显示默认值施放条'));
});

test('覆盖表里仍是英文的条目必须被翻译', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());

  assert.equal(lineFor(patched, 'Reverse channeling'), '"引导法术反向填充"');
  assert.equal(lineFor(patched, 'Respect lag tolerance'), '"沿用游戏自带的延迟容限"');
});

test('覆盖表不会落到未被上游翻译为 true 的既有译文上', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());
  // Abbreviate health 不在覆盖表里，必须原样保留
  assert.equal(lineFor(patched, 'Abbreviate health'), '"缩短治疗"');
});

test('CRLF 行尾在覆盖后保持不变', () => {
  const source = upstreamFixture();
  const patched = patchIceHUDZhCN(source);

  // 唯一允许的行数变化是被补全的 Translation missing 注释行被吃掉
  assert.ok(!/[^\r]\n/.test(patched), '补丁不应引入单独的 LF 行尾');
  for (const line of patched.split('\r\n')) {
    assert.ok(!line.endsWith('\r'), '不应出现双 CR');
  }
  assert.match(patched, /\r\n/);
});

test('缺失翻译补全后不会残留 Translation missing 注释', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());
  const firstKey = Object.keys(ICEHUD_TRANSLATIONS).find((k) => k.startsWith('A custom bar'));
  assert.ok(firstKey, '样例必须命中 ICEHUD_TRANSLATIONS 中的键');
  assert.equal(lineFor(patched, firstKey), JSON.stringify(ICEHUD_TRANSLATIONS[firstKey]));
  assert.ok(!patched.includes('--[[Translation missing --]]\nL["A custom bar'));
});

test('上游不存在的键不会被凭空追加', () => {
  const minimal = 'local L = LibStub("AceLocale-3.0"):NewLocale("IceHUD", "zhCN")\r\nif not L then return end\r\n';
  const patched = applyIceHUDOverrides(minimal);
  for (const key of Object.keys(ICEHUD_OVERRIDES)) {
    assert.equal(lineFor(patched, key), null, `${key} 不应被追加`);
  }
});

test('同一个键出现多次时每一处都必须被覆盖（否则旧译文会盖掉新译文）', () => {
  const source = [
    'local L = LibStub("AceLocale-3.0"):NewLocale("IceHUD", "zhCN")',
    'if not L then return end',
    '--[[Translation missing --]]',
    'L["Reverse channeling"] = "Reverse channeling"',
    'L["Reverse channeling"] = "翻转通道"',
    '',
  ].join('\r\n');

  const patched = patchIceHUDZhCN(source);
  const occurrences = (patched.match(/^L\["Reverse channeling"\]/gm) || []).length;
  assert.equal(occurrences, 2, '原有两行都应保留原位置，只是值被覆盖');
  for (const line of patched.split('\r\n').filter((l) => l.startsWith('L["Reverse channeling"]'))) {
    assert.equal(line.split('=').slice(1).join('=').trim(), '"引导法术反向填充"');
  }
});

test('打完补丁的 zhCN.lua 仍是合法 Lua', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());
  assert.doesNotThrow(() => loadZhCN(patched));
});

test('多行长括号条目不应被覆盖逻辑破坏', () => {
  const patched = patchIceHUDZhCN(upstreamFixture());
  assert.ok(patched.includes('L[ [=[DogTag-formatted string to use for the left side of the bar.'));
  assert.ok(patched.includes('Nothing here should be matched.]=] ]'));
});
