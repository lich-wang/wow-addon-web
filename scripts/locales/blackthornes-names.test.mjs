// Blackthornes zhCN 名字补丁：GetTitle / Place 的行为测试
// 运行：node --test scripts/locales/blackthornes-names.test.mjs
//
// 这两组用例来自实际存档里的数据：箭头标题存的是 "名字 (配方名)" 复合串，
// 而且名字里可能带物品链接，不能被模式匹配截断。
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  BT_ROOT,
  applyTextPatches,
  btDisplayPatches,
  loadBtNames,
  luaString,
  renderNameLines,
} from './blackthornes-names.js';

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
