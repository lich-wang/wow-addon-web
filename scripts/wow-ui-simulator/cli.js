/**
 * WoWF 隐藏任务的 UI 模拟器回归：在 Node 里真实运行插件 Lua，点击按钮并核对攻略内容与 CVar。
 *
 * 用法：node scripts/wow-ui-simulator/cli.js [--zip <wowf.zip>] [--no-html]
 *   --zip  测试已打包的产物（按包内 TOC 加载）；默认测试仓库源码
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { WoWSimulatorRuntime } from './runtime.js';
import { stripWoWFormatting } from './text-measure.js';
import { generateHtmlReport } from './html-report.js';
import { LUA_FILES } from '../locales/wowf.js';

const HTML_PATH = path.resolve('.cache/wow-ui-sim-report.html');

const args = process.argv.slice(2);
const zipPath = args.includes('--zip') ? path.resolve(args[args.indexOf('--zip') + 1]) : '';

async function loadFiles() {
  if (!zipPath) {
    return LUA_FILES.map((filename) => ({
      filename,
      content: fs.readFileSync(path.resolve('addons/WoWF', filename), 'utf8'),
    }));
  }
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
  const toc = await zip.file('WoWF/WoWF.toc').async('string');
  const names = toc.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return Promise.all(
    names.map(async (filename) => ({ filename, content: await zip.file(`WoWF/${filename}`).async('string') }))
  );
}

const CVAR_STUB = `
TEST_CVARS = {
  cameraDistanceMaxZoomFactor = "2", nameplateMaxDistance = "20",
}
TEST_DEFAULTS = {}
for k, v in pairs(TEST_CVARS) do TEST_DEFAULTS[k] = v end
C_CVar = {
  GetCVar = function(n) return TEST_CVARS[n] end,
  GetCVarDefault = function(n) return TEST_DEFAULTS[n] end,
  SetCVar = function(n, v) if n ~= TEST_REJECT then TEST_CVARS[n] = tostring(v) end return true end,
}
TEST_PINS = {}
C_Map.SetUserWaypoint = function(p) table.insert(TEST_PINS, p.uiMapID .. ":" .. p.position.x .. ":" .. p.position.y) end
C_Map.GetMapInfo = function() return nil end
C_Map.OpenWorldMap = function(id) TEST_MAP = id end
function CreateVector2D(x, y) return { x = x, y = y } end
function InCombatLockdown() return TEST_COMBAT == true end
TEST_SAY = {}
function SendChatMessage(msg, chatType) table.insert(TEST_SAY, { msg = msg, chatType = chatType }) end
`;

const files = await loadFiles();
const captures = [];

/** 启动一个独立运行时；setup 在插件加载前执行，用来布置 CVar 与存档；char 覆盖角色状态 */
function start(setup = '', char = {}) {
  const rt = new WoWSimulatorRuntime(char);
  assert.ok(rt.execLua(CVAR_STUB + setup, 'setup.lua'), '测试桩执行失败');
  assert.ok(rt.loadAddon('WoWF', files), `插件加载失败: ${JSON.stringify(rt.luaErrors)}`);
  return rt;
}

/** 在 Lua 里断言，失败时会记入 luaErrors */
function check(rt, expr) {
  assert.ok(rt.execLua(`assert(${expr})`, 'check.lua'), `Lua 断言失败: ${rt.luaErrors.at(-1)?.message}`);
}

function rowTitle(snap, row) {
  return stripWoWFormatting(snap.fontStrings[row.fontStrings[0]].text);
}

function findRow(rt, title) {
  const snap = rt.getSnapshot();
  const row = Object.values(snap.frames).find(
    (f) => f.backdrop && f.name !== 'WoWFMainFrame' && f.fontStrings.length === 2 && f.frameType === 'Frame' && rowTitle(snap, f).startsWith(title)
  );
  assert.ok(row, `找不到设置行: ${title}`);
  const buttons = row.childrenIds.map((id) => snap.frames[id]).filter((f) => f.frameType === 'Button');
  return { text: rowTitle(snap, row), buttons };
}

function button(rt, title, label) {
  const btn = findRow(rt, title).buttons.find((b) => b.text === label);
  assert.ok(btn, `「${title}」缺少按钮: ${label}`);
  return btn;
}

function click(rt, title, label) {
  const btn = button(rt, title, label);
  assert.notEqual(btn.enabled, false, `「${title}」的「${label}」不可点击`);
  rt.triggerFrameScript(btn.id, 'OnClick', 'LeftButton');
}

/** 当前可见的文字与按钮（父级隐藏的不算） */
function visible(rt) {
  const snap = rt.getSnapshot();
  const shown = (id) => {
    for (let f = snap.frames[id]; f; f = snap.frames[f.parentId]) if (!f.shown) return false;
    return true;
  };
  const root = Object.values(snap.frames).find((f) => f.name === 'WoWFMainFrame');
  const inWindow = (id) => {
    for (let f = snap.frames[id]; f; f = snap.frames[f.parentId]) if (f.id === root.id) return true;
    return false;
  };
  const frames = Object.values(snap.frames).filter((f) => inWindow(f.id) && shown(f.id));
  const text = frames
    .flatMap((f) => f.fontStrings.map((id) => snap.fontStrings[id]).filter((fs) => fs.shown).map((fs) => stripWoWFormatting(fs.text)))
    .join('\n');
  return { snap, text, buttons: frames.filter((f) => f.frameType === 'Button') };
}

function openChain(rt, title) {
  const { snap, buttons } = visible(rt);
  const row = buttons.find((b) => b.fontStrings.length === 3 && rowTitle(snap, b) === title);
  assert.ok(row, `列表里找不到任务链: ${title}`);
  rt.triggerFrameScript(row.id, 'OnClick', 'LeftButton');
  return visible(rt);
}

function clickText(rt, label) {
  const btn = visible(rt).buttons.find((b) => b.text.startsWith(label));
  assert.ok(btn, `找不到按钮: ${label}`);
  rt.triggerFrameScript(btn.id, 'OnClick', 'LeftButton');
}

/** 每个运行时销毁前都要确认没有 Lua 报错 */
function finish(rt) {
  const errors = rt.luaErrors;
  rt.destroy();
  assert.deepEqual(errors, [], 'Lua 运行时错误');
}

const chat = (rt) => rt.getSnapshot().chatMessages.map((m) => stripWoWFormatting(m.text)).join('\n');
const isOpen = (rt) => Object.values(rt.getSnapshot().frames).some((f) => f.name === 'WoWFMainFrame' && f.shown);

const TESTS = {
  '打开窗口并逐项切换设置'() {
    const rt = start();
    rt.runSlashCommand('/wowf');
    assert.ok(isOpen(rt));
    for (const [title, label, cvar, value] of [
      ['镜头最远距离', '4 档', 'cameraDistanceMaxZoomFactor', '4'],
      ['姓名板显示距离', '41 码', 'nameplateMaxDistance', '41'],
    ]) {
      click(rt, title, label);
      check(rt, `TEST_CVARS.${cvar} == "${value}"`);
      assert.ok(findRow(rt, title).text.endsWith(label), `${title} 未显示当前状态`);
      assert.equal(button(rt, title, label).enabled, false);
    }
    click(rt, '镜头最远距离', '默认');
    check(rt, 'TEST_CVARS.cameraDistanceMaxZoomFactor == "2"');
    rt.runSlashCommand('/wowf');
    assert.ok(!isOpen(rt), '再次输入 /wowf 应关闭窗口');
    return rt;
  },
  '坏值会提示并可重新选择修复'() {
    const rt = start('TEST_CVARS.nameplateMaxDistance = "41/console"');
    assert.match(chat(rt), /数值异常的设置.*姓名板显示距离/);
    rt.runSlashCommand('/wowf');
    assert.match(findRow(rt, '姓名板显示距离').text, /数值异常/);
    click(rt, '姓名板显示距离', '41 码');
    check(rt, 'TEST_CVARS.nameplateMaxDistance == "41"');
    return rt;
  },
  '客户端拒绝写入时如实提示'() {
    const rt = start('TEST_REJECT = "nameplateMaxDistance"');
    rt.runSlashCommand('/wowf');
    click(rt, '姓名板显示距离', '41 码');
    assert.match(chat(rt), /姓名板显示距离 设置未生效.*20/);
    return rt;
  },
  '战斗中不写入'() {
    const rt = start('TEST_COMBAT = true');
    rt.runSlashCommand('/wowf');
    click(rt, '镜头最远距离', '4 档');
    check(rt, 'TEST_CVARS.cameraDistanceMaxZoomFactor == "2"');
    assert.match(chat(rt), /战斗中不能修改/);
    return rt;
  },
  '客户端没有的 CVar 会禁用按钮'() {
    const rt = start('TEST_CVARS.nameplateMaxDistance = nil');
    rt.runSlashCommand('/wowf');
    const row = findRow(rt, '姓名板显示距离');
    assert.match(row.text, /不支持/);
    assert.ok(row.buttons.every((b) => b.enabled === false));
    return rt;
  },
  '数据完整：名称、地图与坐标都有效'() {
    const rt = start();
    check(rt, `(function()
      local D, keys = WoWF_HiddenQuests, {}
      local function item(id) assert(type(id) == "number", "物品 ID 无效") end
      for _, c in ipairs(D.chains) do
        assert(not keys[c.key], "重复的 key: " .. c.key); keys[c.key] = true
        assert(c.title and c.summary and c.level and #c.steps > 0, c.key)
        assert(c.status == "solved" or c.status == "partial" or c.status == "unsolved", c.key)
        for _, id in ipairs(c.rewards or {}) do item(id) end
        for i, s in ipairs(c.steps) do
          local at = c.key .. "#" .. i
          assert(s.title and #s.lines > 0, at)
          for _, id in ipairs(s.items or {}) do item(id) end
          for _, q in ipairs(type(s.q) == "table" and s.q or { s.q }) do assert(D.names.q[q], at .. " 任务缺名称 " .. q) end
          for _, l in ipairs(s.lines) do
            for k, id in string.gmatch(l, "{(%a):(%d+)}") do assert(D.names[k][tonumber(id)], at .. " 缺名称 " .. k .. id) end
          end
          for _, p in ipairs(s.pins or {}) do
            assert(D.maps[p[1]], at .. " 地图未登记")
            assert(p[2] > 0 and p[2] < 100 and p[3] > 0 and p[3] < 100 and p[4], at .. " 坐标无效")
          end
          for _, r in ipairs(s.refs or {}) do
            assert(r[1] == "quest" or r[1] == "df", at .. " 引用类型无效")
            if r[1] == "quest" then assert(D.names.q[r[2]], at .. " 前置任务缺名称 " .. tostring(r[2])) end
          end
        end
      end
      return true
    end)()`.replace(/\n\s*/g, ' '));
    return rt;
  },
  '每条任务链都能打开并显示全部步骤'() {
    const rt = start();
    rt.runSlashCommand('/wowf');
    const data = files.find((f) => f.filename === 'HiddenQuests.lua').content;
    const titles = [...data.matchAll(/^ {6}key = "\w+".*?title = "([^"]+)"/gm)].map((m) => m[1]);
    assert.ok(titles.length >= 29 && titles.includes('舒适的睡袋') && titles.includes('石刻钥匙'), `只解析到 ${titles.length} 条`);
    for (const title of titles) {
      const view = openChain(rt, title);
      assert.match(view.text, /1\. /, title);
      assert.doesNotMatch(view.text, /\{[niq]:|#\d/, `${title} 有未替换的名称`);
      captures.push({ label: title, snapshot: view.snap });
    }
    assert.match(openChain(rt, '低语恐魔的残渣').text, /你的阵营无法完成/);
    return rt;
  },
  '重新打开窗口会滚动到上次看的任务链'() {
    const rt = start('WoWFCharDB = { chain = "stonekey" }');
    rt.runSlashCommand('/wowf');
    check(rt, 'WoWFListScroll:GetVerticalScroll() > 0');
    assert.match(visible(rt).text, /1\. 读烧焦的书页/);
    return rt;
  },
  '睡袋链按任务 ID 显示进度'() {
    const rt = start('', { completedQuests: [79980] });
    rt.runSlashCommand('/wowf');
    assert.match(openChain(rt, '舒适的睡袋').text, /舒适的睡袋\n[^\n]*\n3\/6/);
    return rt;
  },
  '带任务 ID 的步骤显示任务 ID，已完成步骤自动折叠并可手动展开'() {
    const rt = start('', { completedQuests: [93450] });
    rt.runSlashCommand('/wowf');
    const view = openChain(rt, '幽灵太刀（武士刀）');
    // 标题中始终展示任务 ID（折叠态也能看到）
    assert.match(view.text, /\[任务ID: 93644\]/);
    assert.match(view.text, /\[任务ID: 93450\]/);
    assert.match(view.text, /\[任务ID: 93546\]/);
    assert.match(view.text, /\[任务ID: 96060\]/);
    // 未完成步骤保持展开并显示任务 ID 与状态
    assert.match(view.text, /任务：鬼铁矿石 \(ID: 93546 · 未完成\)/);
    // 已完成的前两步自动折叠（正文隐藏，提供「展开」按钮）
    assert.ok(!view.text.includes('务必把剑留在背包里'), '已完成的第 2 步应自动折叠隐藏正文');
    assert.equal(view.buttons.filter((b) => b.text === '展开').length, 2, '前两步均应显示「展开」按钮');
    // 点击「展开」可临时展开已完成步骤，再点击「收起」重新折叠
    clickText(rt, '展开');
    const expanded = visible(rt);
    assert.match(expanded.text, /任务：残破日志 \(ID: 93644 · 未完成\)/);
    assert.ok(expanded.buttons.some((b) => b.text === '收起'), '展开后应显示「收起」按钮');
    clickText(rt, '收起');
    assert.ok(!visible(rt).text.includes('白骨之谷一带'), '点击「收起」后应重新折叠');
    return rt;
  },
  '按阵营显示步骤和交任务地点'() {
    for (const [faction, own, other] of [['Alliance', '联盟', '部落'], ['Horde', '部落', '联盟']]) {
      const rt = start('', { faction });
      rt.runSlashCommand('/wowf');
      const { text } = openChain(rt, '黎明唤醒者');
      assert.ok(text.includes(`取得水球（${own}）`) && !text.includes(`取得水球（${other}）`));
      const pins = openChain(rt, '斯坦恩布莱德之谜').buttons.map((b) => b.text).join('|');
      assert.equal(pins.includes('南海镇交任务'), faction === 'Alliance');
      assert.equal(pins.includes('塔伦米尔交任务'), faction === 'Horde');
      if (faction === 'Horde') return rt;
      finish(rt);
    }
  },
  '点击坐标会设置地图标记'() {
    const rt = start();
    rt.runSlashCommand('/wowf');
    openChain(rt, '浪中银光');
    clickText(rt, '交任务 · ');
    check(rt, '#TEST_PINS == 1 and TEST_PINS[1] == "1432:0.403:0.393" and TEST_MAP == 1432');
    assert.match(chat(rt), /40\.3, 39\.3（交任务）/);
    return rt;
  },
  '进度来自任务完成状态，也可手动标记'() {
    const rt = start('', { completedQuests: [86614] });
    rt.runSlashCommand('/wowf');
    const { text, buttons } = openChain(rt, '浪中银光');
    assert.match(text, /浪中银光\n[^\n]*\n完成/);
    assert.ok(buttons.filter((b) => b.text === '已完成').length === 2);
    assert.ok(buttons.filter((b) => b.text === '已完成').every((b) => b.enabled === false));
    openChain(rt, '恶性根茎');
    clickText(rt, '标记完成');
    check(rt, 'WoWFCharDB.marks["root:1"] == true and WoWFCharDB.chain == "root"');
    assert.match(visible(rt).text, /恶性根茎\n[^\n]*\n1\/2/);
    clickText(rt, '已完成');
    check(rt, 'WoWFCharDB.marks["root:1"] == nil');
    return rt;
  },
  '窗口打开时交任务会刷新进度'() {
    const rt = start();
    rt.runSlashCommand('/wowf');
    openChain(rt, '浪中银光');
    rt.charState.completedQuests.push(86614);
    rt.callLuaGlobal('__WOW_DISPATCH_EVENT__', 'QUEST_TURNED_IN', 86614);
    assert.match(visible(rt).text, /浪中银光\n[^\n]*\n完成/);
    return rt;
  },
  '前置普通任务可跳转到 Questie 或无限副本手册'() {
    const rt = start(`
      TEST_QUESTIE_CALLS = {}
      QuestieLoader = {
        ImportModule = function(_, name)
          if name == "JourneyWindow" then
            return { OpenLink = function(kind, id) table.insert(TEST_QUESTIE_CALLS, kind .. ":" .. id) end }
          end
        end
      }
      TEST_DF_OPENED = 0
      SLASH_DUNGEONSFOREVER1 = "/df"
      SlashCmdList["DUNGEONSFOREVER"] = function() TEST_DF_OPENED = TEST_DF_OPENED + 1 end
    `);
    rt.runSlashCommand('/wowf');
    openChain(rt, '黎明唤醒者');
    clickText(rt, 'Questie · 基利斯');
    check(rt, '#TEST_QUESTIE_CALLS == 1 and TEST_QUESTIE_CALLS[1] == "quest:2721"');
    clickText(rt, '无限副本手册：厄运之槌');
    check(rt, 'TEST_DF_OPENED == 1');
    return rt;
  },
  '前置任务完成不会误标收集步骤'() {
    const rt = start('', { completedQuests: [3602] });
    rt.runSlashCommand('/wowf');
    assert.match(openChain(rt, '黎明唤醒者').text, /黎明唤醒者\n[^\n]*\n0\/14/);
    return rt;
  },
  '旧存档只保留图标位置，且只提示一次'() {
    const rt = start('WoWFDB = { schema = 2, minimapPos = 90, uiState = { activeTab = 2 } }');
    check(rt, 'WoWFDB.minimapPos == 90 and WoWFDB.uiState == nil and WoWFDB.schema == 3');
    assert.match(chat(rt), /已改为隐藏任务攻略/);
    const again = start('WoWFDB = { schema = 3, minimapPos = 90 }');
    assert.doesNotMatch(chat(again), /已改为/);
    finish(again);
    const mig = start('WoWFDB = { schema = 3 }; WoWFCharDB = { marks = { ["dawnwaker:2"] = true } }');
    check(mig, 'WoWFCharDB.marks["dawnwaker:1"] == true and WoWFCharDB.marks["dawnwaker:2"] == nil and WoWFCharDB.markSchema == 2');
    finish(mig);
    return rt;
  },
  'Boss 攻略页支持一键 /s 说出且每条不超过 255 字节'() {
    const rt = start();
    rt.runSlashCommand('/wowf guide');
    assert.ok(isOpen(rt));
    const view = visible(rt);
    assert.match(view.text, /寒嚎/);
    assert.match(view.text, /瓦塔拉克公爵/);
    // 点击单条「/s 说出」
    clickText(rt, '/s 说出');
    check(rt, '#TEST_SAY == 1 and TEST_SAY[1].chatType == "SAY" and #TEST_SAY[1].msg <= 255');
    // 切换到黑上召唤公爵并点击「/s 全部喊出」
    const { snap, buttons } = visible(rt);
    const dukeRow = buttons.find((b) => b.fontStrings.length === 2 && rowTitle(snap, b) === '瓦塔拉克公爵');
    assert.ok(dukeRow, '攻略列表里找不到瓦塔拉克公爵');
    rt.triggerFrameScript(dukeRow.id, 'OnClick', 'LeftButton');
    clickText(rt, '/s 全部喊出');
    check(rt, '#TEST_SAY == 5 and TEST_SAY[2].chatType == "SAY" and TEST_SAY[5].chatType == "SAY"');
    check(rt, '(function() for _, s in ipairs(TEST_SAY) do assert(#s.msg <= 255, "超长: " .. #s.msg) end return true end)()');
    return rt;
  },
  '任务和 NPC 链接悬停显示 GameTooltip 超链接提示'() {
    const rt = start();
    rt.runSlashCommand('/wowf');
    openChain(rt, '幽灵太刀（武士刀）');
    const view = visible(rt);
    const questBtn = view.buttons.find((b) => stripWoWFormatting(b.text).includes('任务 · 残破日志 (93644)'));
    const npcBtn = view.buttons.find((b) => stripWoWFormatting(b.text).includes('NPC · 维达尔 (254717)'));
    assert.ok(questBtn, '缺少任务悬停链接按钮');
    assert.ok(npcBtn, '缺少 NPC 悬停链接按钮');
    rt.triggerFrameScript(questBtn.id, 'OnEnter');
    const qTip = rt.getSnapshot().tooltip;
    assert.equal(qTip.shown, true);
    assert.ok(qTip.lines.some((l) => l.text.includes('quest:93644:0')), '任务悬停未触发 quest 超链接');
    assert.ok(qTip.lines.some((l) => l.text.includes('任务 ID: 93644')), '任务悬停缺少 ID 与状态');
    rt.triggerFrameScript(questBtn.id, 'OnLeave');
    assert.equal(rt.getSnapshot().tooltip.shown, false);
    rt.triggerFrameScript(npcBtn.id, 'OnEnter');
    const nTip = rt.getSnapshot().tooltip;
    assert.equal(nTip.shown, true);
    assert.ok(nTip.lines.some((l) => l.text.includes('unit:Creature-0-0-0-0-254717-0000000000')), 'NPC 悬停未触发 unit 超链接');
    assert.ok(nTip.lines.some((l) => l.text.includes('NPC ID: 254717')), 'NPC 悬停缺少 NPC ID');
    rt.triggerFrameScript(npcBtn.id, 'OnLeave');
    assert.equal(rt.getSnapshot().tooltip.shown, false);
    // 验证卡片正文内联超链接（OnHyperlinkEnter）同样触发 GameTooltip
    const cardFrame = Object.values(rt.getSnapshot().frames).find((f) => f.hyperlinksEnabled);
    assert.ok(cardFrame, '步骤卡片未开启 SetHyperlinksEnabled(true)');
    rt.triggerFrameScript(cardFrame.id, 'OnHyperlinkEnter', 'quest:93546:0', '鬼铁矿石');
    assert.equal(rt.getSnapshot().tooltip.shown, true);
    assert.ok(rt.getSnapshot().tooltip.lines.some((l) => l.text.includes('quest:93546:0')));
    rt.triggerFrameScript(cardFrame.id, 'OnHyperlinkEnter', 'wowfnpc:254717', '维达尔');
    assert.ok(rt.getSnapshot().tooltip.lines.some((l) => l.text.includes('unit:Creature-0-0-0-0-254717-0000000000')));
    rt.triggerFrameScript(cardFrame.id, 'OnHyperlinkLeave');
    assert.equal(rt.getSnapshot().tooltip.shown, false);
    return rt;
  },
};

let failed = 0;
for (const [name, run] of Object.entries(TESTS)) {
  try {
    const rt = run();
    finish(rt);
    console.log(`[✓] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[✗] ${name}\n    ${err.message}`);
  }
}

if (!args.includes('--no-html')) {
  fs.mkdirSync(path.dirname(HTML_PATH), { recursive: true });
  fs.writeFileSync(HTML_PATH, generateHtmlReport(captures));
  console.log(`HTML 预览: ${HTML_PATH}`);
}
console.log(`${Object.keys(TESTS).length - failed}/${Object.keys(TESTS).length} 通过`);
process.exit(failed ? 1 : 0);
