-- ============================================================================
-- 巫妖王的无限隐藏任务（WoWF）
-- 隐藏任务链的分步攻略（数据见 HiddenQuests.lua），外加两项没有界面入口的客户端设置。
-- 其他插件已经覆盖的内容不在这里重复。
-- ============================================================================

local TITLE = "巫妖王的无限隐藏任务"
local PREFIX = "|cff00ffcc[" .. TITLE .. "]|r "

WoWFDB = WoWFDB or {}
WoWFCharDB = WoWFCharDB or {}

-- options 的 value 为写入 CVar 的字符串；每行另有「默认」按钮，取客户端自带默认值
local SETTINGS = {
  {
    cvar = "cameraDistanceMaxZoomFactor",
    title = "镜头最远距离",
    desc = "4 档约 50 码，低配机器建议 3 档",
    options = { { label = "4 档", value = "4" }, { label = "3 档", value = "3" } },
  },
  {
    cvar = "nameplateMaxDistance",
    title = "姓名板显示距离",
    desc = "更早发现敌人，客户端可能限制上限",
    options = { { label = "41 码", value = "41" } },
  },
}

local function Print(msg)
  DEFAULT_CHAT_FRAME:AddMessage(PREFIX .. msg)
end

-- ============================================================================
-- Boss 动态宏：内置深穴预设，允许用户编辑，脱战按当前目标自动切换单个宏内容
-- ============================================================================

local BOSS_MACRO_PRESETS = {
  {
    id = "chillhowl",
    boss = "寒嚎",
    subtitle = "深穴老一",
    triggers = { "chillhowl", "寒嚎" },
    desc = "跑完吸人/躲雪球后一键重新锁定寒嚎，避免误切到尸体或友方目标。",
    code = table.concat({
      "/cleartarget [noharm][dead]",
      "/tar [noharm][dead] Chillhowl",
    }, "\n"),
  },
  {
    id = "tangleclaw",
    boss = "长者纠爪",
    subtitle = "深穴老二",
    triggers = { "elder tangleclaw", "tangleclaw", "长者纠爪", "纠爪" },
    desc = "法师输出优先级：水球(Crushing Waters) → 火图腾 → 水图腾 → 风图腾 → 土图腾，自动跳过尸体与友方萨满图腾。",
    code = table.concat({
      "/cleartarget",
      "/tar Crushing Waters",
      "/tar [noharm][dead] Fire Totem",
      "/tar [noharm][dead] Water Totem",
      "/tar [noharm][dead] Wind Totem",
      "/tar [noharm][dead] Earth Totem",
      "/cleartarget [noharm][dead]",
    }, "\n"),
  },
  {
    id = "khalith",
    boss = "恐网者卡利斯",
    subtitle = "深穴老三",
    triggers = { "broodweaver arrax", "khalith the dreadspinner", "arrax", "khalith", "恐网者", "阿拉克斯", "卡利斯" },
    desc = "优先转火蛛网茧(Coiled Gallows)救人；场上无茧时自动切回大蜘蛛 Arrax。",
    code = table.concat({
      "/cleartarget",
      "/tar Coiled Gallows",
      "/tar [noharm][dead] Arrax",
      "/cleartarget [noharm][dead]",
    }, "\n"),
  },
  {
    id = "well_of_sorrow",
    boss = "悲伤之井",
    subtitle = "深穴老四",
    triggers = { "well of sorrow", "悲伤之井", "悲恸之井" },
    desc = "优先转火泪滴软泥(Corrupted Tear)铺绿水消层；场上无软泥时自动切回 Boss。",
    code = table.concat({
      "/cleartarget",
      "/tar Corrupted Tear",
      "/tar [noharm][dead] Well of Sorrow",
      "/cleartarget [noharm][dead]",
    }, "\n"),
  },
  {
    id = "amethrax",
    boss = "阿梅斯拉克斯",
    subtitle = "深穴老五",
    triggers = { "amethrax", "阿梅斯拉克斯" },
    desc = "沿墙带位/躲避正面技能后一键重新锁定阿梅斯拉克斯。",
    code = table.concat({
      "/cleartarget [noharm][dead]",
      "/tar [noharm][dead] Amethrax",
    }, "\n"),
  },
}

-- 团队速讲 Boss 攻略：点击单条「/s 说出」或「/s 全部喊出」直接通过 SAY 发送到聊天
local BOSS_GUIDES = {
  {
    id = "chillhowl",
    dungeon = "深穴 · 老一",
    boss = "寒嚎",
    lines = {
      "【深穴老1 寒嚎】远程分散躲雪球与冰刺，近战贴背面输出。",
      "【深穴老1 寒嚎】Boss吸人到脚下后所有人立刻向外跑离冰圈，切勿贪读条。",
      "【深穴老1 寒嚎】T叠霜寒重击高层（15层+）开减伤或要防骑牺牲，治疗稳住T血。",
    },
  },
  {
    id = "tangleclaw",
    dungeon = "深穴 · 老二",
    boss = "长者纠爪",
    lines = {
      "【深穴老2 长者纠爪】全团分散站位防闪电链连劈。",
      "【深穴老2 长者纠爪】转火顺序：水牢/水球 > 火图腾 > 水/风/土图腾 > Boss，出图腾和水牢第一时间转火！",
    },
  },
  {
    id = "khalith",
    dungeon = "深穴 · 老三",
    boss = "恐网者卡利斯",
    lines = {
      "【深穴老3 恐网者卡利斯】队友被蛛网裹成茧时，全团立刻转火打茧救人！",
      "【深穴老3 恐网者卡利斯】被小蜘蛛点名往没网的空地风筝，T拉稳大蜘蛛即可。",
    },
  },
  {
    id = "well_of_sorrow",
    dungeon = "深穴 · 老四",
    boss = "悲伤之井",
    lines = {
      "【深穴老4 悲伤之井】中泪滴点名立刻散开，全团优先转火泪滴软泥（踩绿水消层）。",
      "【深穴老4 悲伤之井】Boss读条「洪流」前，治疗务必把全团血线抬满。",
    },
  },
  {
    id = "amethrax",
    dungeon = "深穴 · 老五",
    boss = "阿梅斯拉克斯",
    lines = {
      "【深穴老5 阿梅斯拉克斯】T沿外圈带位，全团严禁站Boss正面防直线喷射。",
      "【深穴老5 阿梅斯拉克斯】出紫水晶区域全团立刻撤离；击退后T第一时间接回仇恨。",
    },
  },
  {
    id = "delinar",
    dungeon = "深穴 · 老六",
    boss = "德利纳尔·歌木",
    lines = {
      "【深穴老6 德利纳尔·歌木】远程保持合理间距，及时躲开地面蔓延的藤蔓与自然AOE。",
      "【深穴老6 德利纳尔·歌木】高伤害阶段治疗交减伤稳住全团血线，按节奏压本体。",
    },
  },
  {
    id = "twins",
    dungeon = "深穴 · 老七双子",
    boss = "拉弗斯与达莉莎",
    lines = {
      "【深穴老7 双子】两只Boss必须同步压低血线，避免先打死一只导致另一只狂暴。",
      "【深穴老7 双子】全程保持致死/减疗效果不断，T拉稳双目标仇恨。",
    },
  },
  {
    id = "sonia",
    dungeon = "深穴 · 老八尾王",
    boss = "索尼娅·暗影之谷",
    lines = {
      "【深穴老8 索尼娅】P1/P2躲好地面暗影圈与点名，稳步压血至25%。",
      "【深穴老8 索尼娅】25%进黑暗阶段出高伤法系小怪+无敌分身射暗影球：嗜血/大招全留这里RUSH，吃暗抗药水+交团队减伤！",
    },
  },
  {
    id = "umbrinoth",
    dungeon = "深穴 · 隐藏老九",
    boss = "乌姆布里诺斯",
    lines = {
      "【深穴隐藏老9 乌姆布里诺斯】击败老8后对其尸体复活触发；硬狂暴约8分30秒，DPS压力极大。",
      "【深穴隐藏老9 乌姆布里诺斯】躲好混乱之雨/虚空撕裂与点名印记，优先清小鬼/地狱火；有「拉文洛克的战角」可召NPC吃急速光环。",
    },
  },
  {
    id = "valthalak",
    dungeon = "黑上 · 召唤公爵",
    boss = "瓦塔拉克公爵",
    lines = {
      "【黑上 瓦塔拉克公爵】战前清光比斯巨兽及大厅小怪；全团加暗抗并严格分散（防暗影之怒连跳增伤并给Boss回血），治疗备好大蓝。",
      "【黑上 瓦塔拉克公爵】P1(100%-40%)：Boss不抽治疗蓝，但我们要抽Boss蓝！猎人蝰蛇/牧师烧蓝/术士吸蓝控干Boss蓝，战士保持致死。",
      "【黑上 瓦塔拉克公爵】P1核心：Boss定期召2只低血影子锁人（10秒秒杀并变新影子，可晕断），影子一出所有DPS立刻停Boss瞬间秒掉！",
      "【黑上 瓦塔拉克公爵】P2(40%以下)：不再出影子但攻速大增，全团爆发RUSH；切勿减员（死人Boss回血），打完对尸体用「瓦塔拉克的饰品」！",
    },
  },
}

local function GetBossMacroDB()
  WoWFDB = WoWFDB or {}
  if type(WoWFDB.bossMacros) ~= "table" then
    WoWFDB.bossMacros = {}
  end
  local db = WoWFDB.bossMacros
  if db.enabled == nil then db.enabled = true end
  if db.notify == nil then db.notify = true end
  if type(db.macroName) ~= "string" or string.gsub(db.macroName, "%s+", "") == "" then
    db.macroName = "WoWF_Boss"
  end
  if type(db.overrides) ~= "table" then
    db.overrides = {}
  end
  return db
end

local function NormalizeMacroSlotName(name)
  local trimmed = string.gsub(tostring(name or ""), "^%s*(.-)%s*$", "%1")
  if trimmed == "" then return "WoWF_Boss" end
  if #trimmed <= 16 then return trimmed end
  -- 按 UTF-8 字符边界截断在 16 字节以内，避免把多字节汉字截断成乱码
  local i, lastEnd = 1, 0
  while i <= #trimmed do
    local b = string.byte(trimmed, i)
    local charLen = (b >= 240 and 4) or (b >= 224 and 3) or (b >= 192 and 2) or 1
    if i + charLen - 1 > 16 then break end
    lastEnd = i + charLen - 1
    i = lastEnd + 1
  end
  if lastEnd <= 0 then return "WoWF_Boss" end
  return string.sub(trimmed, 1, lastEnd)
end

local function GetBossMacroCode(preset)
  local db = GetBossMacroDB()
  local custom = db.overrides[preset.id]
  if type(custom) == "string" and custom ~= "" then
    return custom, true
  end
  return preset.code or "", false
end

local function MatchBossMacroPreset(unitName)
  if type(unitName) ~= "string" or unitName == "" then return nil end
  local lower = string.lower(unitName)
  for _, preset in ipairs(BOSS_MACRO_PRESETS) do
    for _, trigger in ipairs(preset.triggers or {}) do
      if string.find(lower, trigger, 1, true) then
        return preset
      end
    end
  end
  return nil
end

local function ApplyBossMacroCode(macroName, macroCode, allowCreate, label)
  if InCombatLockdown and InCombatLockdown() then
    return false, "combat"
  end
  if not (GetMacroIndexByName and EditMacro) then
    return false, "api"
  end
  local shortName = NormalizeMacroSlotName(macroName)
  local code = tostring(macroCode or "")
  if #code > 255 then
    return false, "too_long"
  end
  local existingIdx = GetMacroIndexByName(shortName)
  if existingIdx and existingIdx > 0 then
    local curBody = GetMacroBody and GetMacroBody(existingIdx) or nil
    if curBody == code then
      return true, "unchanged"
    end
    EditMacro(existingIdx, shortName, "INV_Misc_QuestionMark", code)
    if label and GetBossMacroDB().notify then
      Print(string.format("动态宏 |cffffd100[%s]|r 已切换 → |cff00ff96%s|r", shortName, label))
    end
    return true, "updated"
  elseif allowCreate and CreateMacro then
    local _, numChar = 0, 0
    if GetNumMacros then
      _, numChar = GetNumMacros()
    end
    local perChar = (numChar and numChar < 18) and 1 or nil
    local ok, idx = pcall(CreateMacro, shortName, "INV_Misc_QuestionMark", code, perChar)
    if ok and idx then
      Print(string.format("已创建动态宏 |cffffd100[%s]|r（输入 |cffffd100/macro|r 拖到动作条即可）。", shortName))
      return true, "created"
    end
    return false, "create_failed"
  end
  return false, "missing"
end

local function TryAutoSwitchBossMacro()
  local db = GetBossMacroDB()
  if not db.enabled then return end
  if InCombatLockdown and InCombatLockdown() then return end
  if not (UnitExists and UnitName and UnitExists("target")) then return end
  if UnitIsPlayer and UnitIsPlayer("target") then return end
  local preset = MatchBossMacroPreset(UnitName("target"))
  if not preset then return end
  local code = GetBossMacroCode(preset)
  ApplyBossMacroCode(db.macroName, code, false, preset.boss .. "（" .. preset.subtitle .. "）")
end

-- ============================================================================
-- CVar 读写
-- ============================================================================

local function ReadCVar(name)
  local getter = (C_CVar and C_CVar.GetCVar) or GetCVar
  if not getter then return nil end
  local ok, value = pcall(getter, name)
  if ok and value ~= nil then return tostring(value) end
  return nil
end

local function ReadDefault(name)
  local getter = (C_CVar and C_CVar.GetCVarDefault) or GetCVarDefault
  if not getter then return nil end
  local ok, value = pcall(getter, name)
  if ok and value ~= nil then return tostring(value) end
  return nil
end

local function SameValue(a, b)
  if a == nil or b == nil then return false end
  local na, nb = tonumber(a), tonumber(b)
  if na and nb then return math.abs(na - nb) < 0.001 end
  return a == b
end

-- 本插件涉及的 CVar 全是数值；多行命令被粘成一行时会存成 "0/console" 这类坏值
local function IsBroken(value)
  return value ~= nil and tonumber(value) == nil
end

-- 写入后回读确认：客户端可能拒绝或改写数值，不能只看调用有没有报错
local function WriteCVar(name, value)
  local setter = (C_CVar and C_CVar.SetCVar) or SetCVar
  if not setter or value == nil then return false end
  if not pcall(setter, name, value) then return false end
  return SameValue(ReadCVar(name), value)
end

local function BlockedByCombat()
  if InCombatLockdown and InCombatLockdown() then
    Print("|cffff5555战斗中不能修改客户端设置，请脱战后再试。|r")
    return true
  end
  return false
end

local function ApplySetting(setting, value, label)
  if BlockedByCombat() then return end
  if WriteCVar(setting.cvar, value) then
    Print(string.format("%s 已设为 |cffffd100%s|r。", setting.title, label))
  else
    Print(string.format("|cffff5555%s 设置未生效|r，客户端当前值: %s", setting.title, tostring(ReadCVar(setting.cvar))))
  end
end

-- ============================================================================
-- 隐藏任务：名称、进度与地图
-- ============================================================================

local DATA = WoWF_HiddenQuests
local STATUS = {
  solved = "|cff00ff96可完成|r",
  partial = "|cffffd100部分解开|r",
  unsolved = "|cffff9955尚未解开|r",
}
local FACTION = { A = "|cff73adfa联盟|r", H = "|cfff2807a部落|r" }
local CLASS = {
  WARRIOR = "战士", PALADIN = "圣骑士", HUNTER = "猎人", ROGUE = "潜行者",
  PRIEST = "牧师", SHAMAN = "萨满祭司", MAGE = "法师", WARLOCK = "术士", DRUID = "德鲁伊",
}

local function ClassText(class)
  if type(class) ~= "table" then return CLASS[class] or tostring(class) end
  local names = {}
  for _, c in ipairs(class) do names[#names + 1] = CLASS[c] or tostring(c) end
  return table.concat(names, "/")
end
local nameCache = { n = {}, i = {}, q = {} }

-- 官方名称由客户端异步加载，拿到后缓存；拿不到就用数据文件里的兜底名
local LOOKUP = {
  q = function(id)
    return C_QuestLog and C_QuestLog.GetTitleForQuestID and C_QuestLog.GetTitleForQuestID(id)
  end,
  i = function(id)
    return C_Item and C_Item.GetItemNameByID and C_Item.GetItemNameByID(id)
  end,
  n = function(id)
    if not (C_TooltipInfo and C_TooltipInfo.GetHyperlink) then return nil end
    local tip = C_TooltipInfo.GetHyperlink("unit:Creature-0-0-0-0-" .. id .. "-0000000000")
    return tip and tip.lines and tip.lines[1] and tip.lines[1].leftText
  end,
}

local function NameOf(kind, id)
  if nameCache[kind][id] then return nameCache[kind][id] end
  local ok, name = pcall(LOOKUP[kind], id)
  if ok and type(name) == "string" and name ~= "" then
    nameCache[kind][id] = name
    return name
  end
  return DATA.names[kind][id] or ("#" .. id)
end

local function Expand(text)
  return (string.gsub(text, "{([niq]):(%d+)}", function(kind, id)
    local num = tonumber(id)
    local name = NameOf(kind, num)
    if kind == "q" then
      return string.format("|cffffff00|Hquest:%d:0|h%s|h|r", num, name)
    elseif kind == "n" then
      return string.format("|cff00ffcc|Hwowfnpc:%d|h%s|h|r", num, name)
    elseif kind == "i" then
      return string.format("|cff1eff00|Hitem:%d|h%s|h|r", num, name)
    end
    return "|cffffd100" .. name .. "|r"
  end))
end

local function ZoneName(mapID)
  local ok, info = pcall(function() return C_Map.GetMapInfo(mapID) end)
  if ok and type(info) == "table" and info.name and info.name ~= "" then return info.name end
  return DATA.maps[mapID] or tostring(mapID)
end

local function PlayerFaction()
  return UnitFactionGroup("player") == "Horde" and "H" or "A"
end

local function QuestDone(q)
  if not q or not (C_QuestLog and C_QuestLog.IsQuestFlaggedCompleted) then return false end
  for _, id in ipairs(type(q) == "table" and q or { q }) do
    if C_QuestLog.IsQuestFlaggedCompleted(id) then return true end
  end
  return false
end

local function QuestActive(q)
  if not q or not (C_QuestLog and C_QuestLog.IsOnQuest) then return false end
  for _, id in ipairs(type(q) == "table" and q or { q }) do
    if C_QuestLog.IsOnQuest(id) then return true end
  end
  return false
end

-- 当前阵营能做的步骤。index 是数据里的原始序号，手动标记按它保存
local function VisibleSteps(chain)
  local faction, list = PlayerFaction(), {}
  for index, step in ipairs(chain.steps) do
    if not step.faction or step.faction == faction then
      list[#list + 1] = { step = step, index = index, mark = chain.key .. ":" .. index }
    end
  end
  local laterDone = false
  for i = #list, 1, -1 do
    local entry = list[i]
    entry.auto = QuestDone(entry.step.q) or (chain.linear == true and laterDone)
    entry.done = entry.auto or WoWFCharDB.marks[entry.mark] == true
    entry.active = not entry.done and QuestActive(entry.step.q)
    laterDone = laterDone or entry.auto
  end
  return list
end

local function Progress(chain)
  local steps, done = VisibleSteps(chain), 0
  for _, entry in ipairs(steps) do
    if entry.done then done = done + 1 end
  end
  return done, #steps
end

local function RunSlash(cmd, arg)
  if not SlashCmdList then return false end
  local target = string.lower(cmd)
  for key, handler in pairs(SlashCmdList) do
    local i = 1
    while true do
      local alias = _G["SLASH_" .. key .. i]
      if not alias then break end
      if string.lower(alias) == target then
        return pcall(handler, arg or "")
      end
      i = i + 1
    end
  end
  return false
end

local function OpenQuestieQuest(qid)
  if BlockedByCombat() then return end
  if QuestieLoader and QuestieLoader.ImportModule then
    local okW, jw = pcall(QuestieLoader.ImportModule, QuestieLoader, "JourneyWindow")
    if okW and type(jw) == "table" and jw.OpenLink and pcall(jw.OpenLink, "quest", qid) then
      return
    end
    local okJ, qj = pcall(QuestieLoader.ImportModule, QuestieLoader, "QuestieJourney")
    if okJ and type(qj) == "table" and qj.OpenTab and pcall(qj.OpenTab, "search") then
      Print(string.format("已打开 Questie，请搜索任务「%s」（#%d）。", NameOf("q", qid), qid))
      return
    end
  end
  if RunSlash("/questie", "journey") then
    Print(string.format("已打开 Questie，请搜索任务「%s」（#%d）。", NameOf("q", qid), qid))
    return
  end
  Print(string.format("未检测到 Questie，请安装 Questie Forever 查看前置任务「%s」（#%d）。", NameOf("q", qid), qid))
end

local function OpenQuestieNpc(nid)
  if BlockedByCombat() then return end
  if QuestieLoader and QuestieLoader.ImportModule then
    local okW, jw = pcall(QuestieLoader.ImportModule, QuestieLoader, "JourneyWindow")
    if okW and type(jw) == "table" and jw.OpenLink and pcall(jw.OpenLink, "npc", nid) then
      return
    end
  end
  Print(string.format("NPC「%s」（ID: %d）", NameOf("n", nid), nid))
end

local function ClickQuestLink(qid)
  if IsShiftKeyDown and IsShiftKeyDown() then
    local link = string.format("|cffffff00|Hquest:%d:0|h[%s]|h|r", qid, NameOf("q", qid))
    if ChatEdit_InsertLink and ChatEdit_InsertLink(link) then return end
    if ChatFrame_OpenChat then
      ChatFrame_OpenChat(link)
      return
    end
  end
  OpenQuestieQuest(qid)
end

local function ShowQuestTooltip(owner, qid)
  GameTooltip:SetOwner(owner, "ANCHOR_RIGHT")
  GameTooltip:ClearLines()
  local ok = pcall(GameTooltip.SetHyperlink, GameTooltip, "quest:" .. qid .. ":0")
  if not ok or (GameTooltip.NumLines and GameTooltip:NumLines() == 0) then
    GameTooltip:AddLine(NameOf("q", qid), 1, 0.82, 0)
  end
  local done = QuestDone(qid)
  local active = not done and QuestActive(qid)
  local statusText = done and "|cff00ff96已完成|r" or (active and "|cffffd100进行中|r" or "|cffaaaaaa未完成|r")
  GameTooltip:AddLine(string.format("任务 ID: %d  ·  状态: %s", qid, statusText), 0.75, 0.85, 0.95)
  GameTooltip:AddLine("左键：在 Questie 查看  ·  Shift+左键：发送到聊天", 0.6, 0.6, 0.6)
  GameTooltip:Show()
end

local function ShowNpcTooltip(owner, nid)
  GameTooltip:SetOwner(owner, "ANCHOR_RIGHT")
  GameTooltip:ClearLines()
  local ok = pcall(GameTooltip.SetHyperlink, GameTooltip, "unit:Creature-0-0-0-0-" .. nid .. "-0000000000")
  if not ok or (GameTooltip.NumLines and GameTooltip:NumLines() == 0) then
    GameTooltip:AddLine(NameOf("n", nid), 0, 1, 0.8)
  end
  GameTooltip:AddLine(string.format("NPC ID: %d", nid), 0.75, 0.85, 0.95)
  GameTooltip:AddLine("左键：在 Questie 查看", 0.6, 0.6, 0.6)
  GameTooltip:Show()
end

local function OpenHandbook()
  if BlockedByCombat() then return end
  if RunSlash("/df") or RunSlash("/dungeonsforever") then return end
  Print("未检测到无限副本手册（DungeonsForever），请在插件市场安装后重试。")
end

local function OpenRef(ref)
  if ref[1] == "quest" then
    ClickQuestLink(ref[2])
  elseif ref[1] == "df" then
    OpenHandbook()
  end
end

local function OpenPin(pin)
  local mapID, x, y, label = pin[1], pin[2], pin[3], pin[4]
  local place = string.format("%s %.1f, %.1f（%s）", ZoneName(mapID), x, y, label)
  local canPin = C_Map and C_Map.SetUserWaypoint and CreateVector2D
    and (not C_Map.CanSetUserWaypointOnMap or C_Map.CanSetUserWaypointOnMap(mapID))
  if canPin then
    local ok = pcall(C_Map.SetUserWaypoint, { uiMapID = mapID, position = CreateVector2D(x / 100, y / 100) })
    if ok and C_SuperTrack and C_SuperTrack.SetSuperTrackedUserWaypoint then
      pcall(C_SuperTrack.SetSuperTrackedUserWaypoint, true)
    end
  end
  if TomTom and TomTom.AddWaypoint then
    pcall(TomTom.AddWaypoint, TomTom, mapID, x / 100, y / 100, { title = label, persistent = false, from = "WoWF" })
  end
  if C_Map and C_Map.OpenWorldMap and not (InCombatLockdown and InCombatLockdown()) then
    pcall(C_Map.OpenWorldMap, mapID)
  end
  Print(place)
end

-- ============================================================================
-- 主窗口：左侧任务链列表，右侧逐步攻略，底部两项客户端设置
-- ============================================================================

local FRAME_WIDTH, PADDING = 860, 14
local LIST_WIDTH, PANE_HEIGHT = 236, 430
local ROW_WIDTH, ROW_STEP = LIST_WIDTH - 24, 48 -- 右侧留给滚动条
local DETAIL_WIDTH = FRAME_WIDTH - PADDING * 2 - LIST_WIDTH - 10 - 24
local CARD_PAD = 10

local mainFrame, detail, list, macroPane, guidePane
local settingRows, chainRows, cards, macroRows, guideRows, guideCards = {}, {}, {}, {}, {}, {}
local selected, selectedMacro, selectedGuide, activeView = 1, 1, 1, "quests"
local viewTabQuests, viewTabGuides, viewTabMacros

local function CreatePanel(parent, width, height)
  local panel = CreateFrame("Frame", nil, parent, "BackdropTemplate")
  panel:SetSize(width, height)
  panel:SetBackdrop({ bgFile = "Interface\\Buttons\\WHITE8X8" })
  panel:SetBackdropColor(1, 1, 1, 0.05)
  return panel
end

local function CreateText(parent, font, width)
  local fs = parent:CreateFontString(nil, "OVERLAY", font)
  fs:SetJustifyH("LEFT")
  fs:SetJustifyV("TOP")
  if width then fs:SetWidth(width) end
  return fs
end

local function CreateButton(parent, width, label, onClick)
  local btn = CreateFrame("Button", nil, parent, "UIPanelButtonTemplate")
  btn:SetSize(width, 22)
  btn:SetText(label)
  btn:SetScript("OnClick", onClick)
  return btn
end

local function CreateItemButton(parent)
  local btn = CreateFrame("Button", nil, parent)
  btn:SetSize(26, 26)
  btn.icon = btn:CreateTexture(nil, "ARTWORK")
  btn.icon:SetAllPoints()
  btn:SetScript("OnEnter", function(self)
    GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
    GameTooltip:SetHyperlink("item:" .. self.itemID)
    GameTooltip:Show()
  end)
  btn:SetScript("OnLeave", function() GameTooltip:Hide() end)
  return btn
end

-- 按需取用第 n 个控件，不够就新建；控件只增不删，重绘时复用
local function Take(pool, n, create)
  if not pool[n] then pool[n] = create() end
  pool[n]:Show()
  return pool[n]
end

local function HideFrom(pool, n)
  for i = n, #pool do pool[i]:Hide() end
end

local function LayoutItems(parent, pool, items, y)
  for i, id in ipairs(items or {}) do
    local btn = Take(pool, i, function() return CreateItemButton(parent) end)
    btn.itemID = id
    local icon = C_Item and C_Item.GetItemIconByID and C_Item.GetItemIconByID(id)
    btn.icon:SetTexture(icon or "Interface\\Icons\\INV_Misc_QuestionMark")
    btn:ClearAllPoints()
    btn:SetPoint("TOPLEFT", parent, "TOPLEFT", CARD_PAD + (i - 1) * 30, y)
  end
  HideFrom(pool, #(items or {}) + 1)
  return (items and #items > 0) and y - 32 or y
end

local function LayoutPins(card, pins, y)
  local x, used, faction = CARD_PAD, 0, PlayerFaction()
  for _, pin in ipairs(pins or {}) do
    if not pin[5] or pin[5] == faction then
      used = used + 1
      local btn = Take(card.pins, used, function()
        return CreateButton(card, 100, "", function(self) OpenPin(self.pin) end)
      end)
      btn.pin = pin
      btn:SetText(string.format("%s · %s %.1f, %.1f", pin[4], ZoneName(pin[1]), pin[2], pin[3]))
      local width = math.min(btn:GetTextWidth() + 24, DETAIL_WIDTH - CARD_PAD * 2)
      if x > CARD_PAD and x + width > DETAIL_WIDTH - CARD_PAD then
        x, y = CARD_PAD, y - 26
      end
      btn:SetWidth(width)
      btn:ClearAllPoints()
      btn:SetPoint("TOPLEFT", card, "TOPLEFT", x, y)
      x = x + width + 6
    end
  end
  HideFrom(card.pins, used + 1)
  return used > 0 and y - 28 or y
end

local function LayoutRefs(card, refs, y)
  local x, used, faction = CARD_PAD, 0, PlayerFaction()
  for _, ref in ipairs(refs or {}) do
    if not ref[3] or ref[3] == faction then
      used = used + 1
      local btn = Take(card.refs, used, function()
        local b = CreateButton(card, 100, "", function(self) OpenRef(self.ref) end)
        b:SetScript("OnEnter", function(self)
          if self.ref and self.ref[1] == "quest" then
            ShowQuestTooltip(self, self.ref[2])
          end
        end)
        b:SetScript("OnLeave", function() GameTooltip:Hide() end)
        return b
      end)
      btn.ref = ref
      if ref[1] == "quest" then
        local prefix = QuestDone(ref[2]) and "|cff00ff96✓|r " or ""
        btn:SetText(string.format("%sQuestie · %s (ID: %d)", prefix, NameOf("q", ref[2]), ref[2]))
      else
        btn:SetText(ref[2] or "打开无限副本手册")
      end
      local width = math.min(btn:GetTextWidth() + 24, DETAIL_WIDTH - CARD_PAD * 2)
      if x > CARD_PAD and x + width > DETAIL_WIDTH - CARD_PAD then
        x, y = CARD_PAD, y - 26
      end
      btn:SetWidth(width)
      btn:ClearAllPoints()
      btn:SetPoint("TOPLEFT", card, "TOPLEFT", x, y)
      x = x + width + 6
    end
  end
  HideFrom(card.refs, used + 1)
  return used > 0 and y - 28 or y
end

local function CollectStepLinks(step)
  local links, seen = {}, {}
  local refQuests = {}
  local faction = PlayerFaction()
  for _, ref in ipairs(step.refs or {}) do
    if ref[1] == "quest" and (not ref[3] or ref[3] == faction) then
      refQuests[ref[2]] = true
    end
  end
  local function add(kind, id)
    if not id then return end
    if kind == "q" and refQuests[id] then return end
    local key = kind .. ":" .. id
    if seen[key] then return end
    seen[key] = true
    links[#links + 1] = { kind = kind, id = id }
  end
  for _, qid in ipairs(type(step.q) == "table" and step.q or (type(step.q) == "number" and { step.q } or {})) do
    add("q", qid)
  end
  for _, line in ipairs(step.lines or {}) do
    for kind, rawId in string.gmatch(line, "{([nq]):(%d+)}") do
      add(kind, tonumber(rawId))
    end
  end
  return links
end

local function LayoutStepLinks(card, step, y)
  local links = CollectStepLinks(step)
  local x, used = CARD_PAD, 0
  for _, item in ipairs(links) do
    used = used + 1
    local btn = Take(card.links, used, function()
      local b = CreateButton(card, 100, "", function(self)
        if not self.linkItem then return end
        if self.linkItem.kind == "q" then
          ClickQuestLink(self.linkItem.id)
        else
          OpenQuestieNpc(self.linkItem.id)
        end
      end)
      b:SetScript("OnEnter", function(self)
        if not self.linkItem then return end
        if self.linkItem.kind == "q" then
          ShowQuestTooltip(self, self.linkItem.id)
        else
          ShowNpcTooltip(self, self.linkItem.id)
        end
      end)
      b:SetScript("OnLeave", function() GameTooltip:Hide() end)
      return b
    end)
    btn.linkItem = item
    if item.kind == "q" then
      local done = QuestDone(item.id)
      local active = not done and QuestActive(item.id)
      local prefix = done and "|cff00ff96✓|r " or (active and "|cffffd100●|r " or "")
      btn:SetText(string.format("%s任务 · %s (%d)", prefix, NameOf("q", item.id), item.id))
    else
      btn:SetText(string.format("|cff00ffccNPC|r · %s (%d)", NameOf("n", item.id), item.id))
    end
    local width = math.min(btn:GetTextWidth() + 24, DETAIL_WIDTH - CARD_PAD * 2)
    if x > CARD_PAD and x + width > DETAIL_WIDTH - CARD_PAD then
      x, y = CARD_PAD, y - 26
    end
    btn:SetWidth(width)
    btn:ClearAllPoints()
    btn:SetPoint("TOPLEFT", card, "TOPLEFT", x, y)
    x = x + width + 6
  end
  HideFrom(card.links, used + 1)
  return used > 0 and y - 28 or y
end

local Refresh
local expandedDone = {}

local function QuestIds(q)
  if type(q) == "table" then return q end
  if type(q) == "number" then return { q } end
  return {}
end

local function FormatQuestIdTag(q)
  local ids = QuestIds(q)
  if #ids == 0 then return "" end
  local parts = {}
  for _, id in ipairs(ids) do parts[#parts + 1] = tostring(id) end
  return string.format("  |cff88bbff[任务ID: %s]|r", table.concat(parts, "/"))
end

local function FormatQuestStatusLine(q)
  local ids = QuestIds(q)
  if #ids == 0 then return nil end
  local parts = {}
  for _, id in ipairs(ids) do
    local done = QuestDone(id)
    local active = not done and QuestActive(id)
    local statusText = done and "|cff00ff96已完成|r" or (active and "|cffffd100进行中|r" or "|cffaaaaaa未完成|r")
    parts[#parts + 1] = string.format("|cffffff00|Hquest:%d:0|h%s|h|r (ID: %d · %s)", id, NameOf("q", id), id, statusText)
  end
  return "|cff888888任务：|r" .. table.concat(parts, " / ")
end

local function CreateCard()
  local card = CreatePanel(detail.child, DETAIL_WIDTH, 60)
  card.pins, card.refs, card.links, card.items = {}, {}, {}, {}
  if card.SetHyperlinksEnabled then card:SetHyperlinksEnabled(true) end
  card:SetScript("OnHyperlinkEnter", function(self, link)
    local kind, rawId = string.match(link or "", "^(%a+):(%d+)")
    local id = tonumber(rawId)
    if not id then return end
    if kind == "quest" then
      ShowQuestTooltip(self, id)
    elseif kind == "wowfnpc" then
      ShowNpcTooltip(self, id)
    elseif kind == "item" then
      GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
      GameTooltip:SetHyperlink("item:" .. id)
      GameTooltip:Show()
    end
  end)
  card:SetScript("OnHyperlinkLeave", function() GameTooltip:Hide() end)
  card:SetScript("OnHyperlinkClick", function(_, link)
    local kind, rawId = string.match(link or "", "^(%a+):(%d+)")
    local id = tonumber(rawId)
    if not id then return end
    if kind == "quest" then
      ClickQuestLink(id)
    elseif kind == "wowfnpc" then
      OpenQuestieNpc(id)
    elseif kind == "item" and IsShiftKeyDown and IsShiftKeyDown() then
      local itemLink = (C_Item and C_Item.GetItemLink and C_Item.GetItemLink(id))
        or string.format("|cff1eff00|Hitem:%d|h[%s]|h|r", id, NameOf("i", id))
      if ChatEdit_InsertLink and ChatEdit_InsertLink(itemLink) then return end
      if ChatFrame_OpenChat then ChatFrame_OpenChat(itemLink) end
    end
  end)
  card.title = CreateText(card, "GameFontNormal", DETAIL_WIDTH - 156)
  card.title:SetPoint("TOPLEFT", card, "TOPLEFT", CARD_PAD, -9)
  card.body = CreateText(card, "GameFontHighlight", DETAIL_WIDTH - CARD_PAD * 2)
  card.body:SetSpacing(3)
  card.mark = CreateButton(card, 76, "", function()
    local nextDone = not card.entry.done
    WoWFCharDB.marks[card.entry.mark] = nextDone or nil
    if not nextDone then expandedDone[card.entry.mark] = nil end
    Refresh()
  end)
  card.mark:SetPoint("TOPRIGHT", card, "TOPRIGHT", -6, -5)
  card.toggle = CreateButton(card, 48, "展开", function()
    local key = card.entry and card.entry.mark
    if not key then return end
    expandedDone[key] = not expandedDone[key] or nil
    Refresh()
  end)
  card.toggle:SetPoint("RIGHT", card.mark, "LEFT", -4, 0)
  return card
end

local function LayoutCard(card, number, entry)
  local step = entry.step
  card.entry = entry
  if not entry.done then expandedDone[entry.mark] = nil end
  local collapsed = entry.done and not expandedDone[entry.mark]
  local state = entry.done and "|cff00ff96" or (entry.active and "|cffffd100" or "|cffffffff")
  card.title:SetText(string.format("%s%d. %s|r%s%s", state, number, step.title,
    FormatQuestIdTag(step.q),
    step.level and string.format("  |cff888888%d 级|r", step.level) or ""))
  card.mark:SetText(entry.done and "已完成" or (entry.active and "进行中" or "标记完成"))
  card.mark:SetEnabled(not entry.auto)
  card.toggle:SetShown(entry.done)
  if entry.done then card.toggle:SetText(collapsed and "展开" or "收起") end

  if collapsed then
    card.body:Hide()
    HideFrom(card.links, 1)
    HideFrom(card.pins, 1)
    HideFrom(card.refs, 1)
    HideFrom(card.items, 1)
    card:SetHeight(math.max(32, card.title:GetStringHeight() + 18))
    return
  end

  local lines = {}
  local questLine = FormatQuestStatusLine(step.q)
  if questLine then lines[1] = questLine end
  for _, line in ipairs(step.lines) do lines[#lines + 1] = Expand(line) end
  card.body:Show()
  card.body:SetText(table.concat(lines, "\n"))
  local y = -9 - card.title:GetStringHeight() - 8
  card.body:ClearAllPoints()
  card.body:SetPoint("TOPLEFT", card, "TOPLEFT", CARD_PAD, y)
  y = y - card.body:GetStringHeight() - 8
  y = LayoutStepLinks(card, step, y)
  y = LayoutPins(card, step.pins, y)
  y = LayoutRefs(card, step.refs, y)
  y = LayoutItems(card, card.items, step.items, y)
  card:SetHeight(-y + 2)
end

local function RequirementText(chain)
  local parts = { STATUS[chain.status], string.format("%d 级起", chain.level) }
  if chain.faction then parts[#parts + 1] = FACTION[chain.faction] .. "专属" end
  if chain.class then parts[#parts + 1] = ClassText(chain.class) .. "专属" end
  if chain.group then parts[#parts + 1] = chain.group end
  return table.concat(parts, "  ·  ")
end

local function LayoutDetail()
  local chain = DATA.chains[selected]
  detail.title:SetText(chain.title)
  detail.meta:SetText(RequirementText(chain))
  local text = { chain.summary }
  if chain.faction and chain.faction ~= PlayerFaction() then
    text[#text + 1] = "|cffff5555你的阵营无法完成这条任务链。|r"
  end
  for _, note in ipairs(chain.notes or {}) do text[#text + 1] = "|cffff9955注意：|r" .. note end
  if chain.rewards then text[#text + 1] = "|cff888888主要奖励：|r" end
  detail.intro:SetText(table.concat(text, "\n"))

  local y = -50 - detail.intro:GetStringHeight() - 8
  y = LayoutItems(detail.child, detail.rewards, chain.rewards, y)
  local steps = VisibleSteps(chain)
  for i, entry in ipairs(steps) do
    local card = Take(cards, i, CreateCard)
    LayoutCard(card, i, entry)
    card:ClearAllPoints()
    card:SetPoint("TOPLEFT", detail.child, "TOPLEFT", 0, y)
    y = y - card:GetHeight() - 6
  end
  HideFrom(cards, #steps + 1)
  detail.child:SetHeight(-y)
end

local function DescribeValue(setting, value)
  if value == nil then return "|cff888888当前客户端不支持|r" end
  if IsBroken(value) then return "|cffff5555数值异常: " .. value .. "，请重新选择|r" end
  for _, opt in ipairs(setting.options) do
    if SameValue(opt.value, value) then return "|cff00ff96" .. opt.label .. "|r" end
  end
  return "|cffffffff" .. value .. "|r"
end

local function RefreshMacroPane(reloadEditor)
  if not macroPane then return end
  local db = GetBossMacroDB()
  local slotName = NormalizeMacroSlotName(db.macroName)
  local hasSlot = GetMacroIndexByName and (GetMacroIndexByName(slotName) or 0) > 0
  macroPane.toggleBtn:SetText(db.enabled and "自动切换: 开" or "自动切换: 关")
  if not (macroPane.nameBox.HasFocus and macroPane.nameBox:HasFocus()) and macroPane.nameBox:GetText() ~= slotName then
    macroPane.nameBox:SetText(slotName)
  end
  macroPane.slotStatus:SetText(hasSlot and "|cff00ff96宏已存在|r" or "|cffff9955未创建宏|r")

  for i, row in ipairs(macroRows) do
    local p = row.preset
    local code, isCustom = GetBossMacroCode(p)
    row.title:SetText(p.boss)
    row.tag:SetText(isCustom and "|cffffd100已编辑|r" or "|cff888888预设|r")
    row.meta:SetText(string.format("%s · %d/255B", p.subtitle, #code))
    row:SetBackdropColor(1, 1, 1, i == selectedMacro and 0.18 or 0.05)
  end

  local preset = BOSS_MACRO_PRESETS[selectedMacro] or BOSS_MACRO_PRESETS[1]
  if preset then
    local code, isCustom = GetBossMacroCode(preset)
    macroPane.bossTitle:SetText(string.format("%s  |cff888888(%s · %s)|r", preset.boss, preset.subtitle, isCustom and "已编辑" or "预设"))
    macroPane.bossDesc:SetText(preset.desc or "")
    if reloadEditor or macroPane.loadedPresetId ~= preset.id then
      macroPane.loadedPresetId = preset.id
      macroPane.editBox:SetText(code)
    end
    local len = #(macroPane.editBox:GetText() or "")
    macroPane.byteText:SetText(string.format("%s%d / 255 字节|r", len > 255 and "|cffff5555" or "|cff00ffcc", len))
  end
end

local function SayLine(text)
  if type(text) ~= "string" or text == "" then return end
  if SendChatMessage then
    pcall(SendChatMessage, text, "SAY")
  else
    Print("/s " .. text)
  end
end

local function CreateGuideLineCard()
  local cardW = FRAME_WIDTH - PADDING * 2 - LIST_WIDTH - 10 - 24
  local card = CreatePanel(guidePane.detail.child, cardW, 44)
  card.text = CreateText(card, "GameFontHighlight", cardW - 92)
  card.text:SetPoint("TOPLEFT", card, "TOPLEFT", CARD_PAD, -9)
  card.text:SetSpacing(3)
  card.sayBtn = CreateButton(card, 72, "/s 说出", function()
    if card.lineText then SayLine(card.lineText) end
  end)
  card.sayBtn:SetPoint("TOPRIGHT", card, "TOPRIGHT", -6, -6)
  return card
end

local function RefreshGuidePane()
  if not guidePane then return end
  for i, row in ipairs(guideRows) do
    local g = row.guide
    row.title:SetText(g.boss)
    row.meta:SetText(string.format("%s · %d 条", g.dungeon, #g.lines))
    row:SetBackdropColor(1, 1, 1, i == selectedGuide and 0.18 or 0.05)
  end
  local guide = BOSS_GUIDES[selectedGuide] or BOSS_GUIDES[1]
  if not guide then return end
  guidePane.bossTitle:SetText(string.format("%s  |cff888888(%s)|r", guide.boss, guide.dungeon))
  local y = 0
  for i, line in ipairs(guide.lines) do
    local card = Take(guideCards, i, CreateGuideLineCard)
    card.lineText = line
    card.text:SetText(string.format("|cff00ffcc%d.|r %s", i, line))
    local h = math.max(36, card.text:GetStringHeight() + 18)
    card:SetHeight(h)
    card:ClearAllPoints()
    card:SetPoint("TOPLEFT", guidePane.detail.child, "TOPLEFT", 0, y)
    y = y - h - 6
  end
  HideFrom(guideCards, #guide.lines + 1)
  guidePane.detail.child:SetHeight(math.max(1, -y))
end

local function SetActiveView(view)
  if view == "macros" or view == "guides" then
    activeView = view
  else
    activeView = "quests"
  end
  if not mainFrame then return end
  local isQuests = (activeView == "quests")
  local isGuides = (activeView == "guides")
  local isMacros = (activeView == "macros")
  if list then list:SetShown(isQuests) end
  if detail then detail:SetShown(isQuests) end
  if guidePane then guidePane:SetShown(isGuides) end
  if macroPane then macroPane:SetShown(isMacros) end
  if viewTabQuests then viewTabQuests:SetEnabled(not isQuests) end
  if viewTabGuides then viewTabGuides:SetEnabled(not isGuides) end
  if viewTabMacros then viewTabMacros:SetEnabled(not isMacros) end
  Refresh()
end

function Refresh()
  if not mainFrame or not mainFrame:IsShown() then return end
  if activeView == "macros" then
    RefreshMacroPane()
  elseif activeView == "guides" then
    RefreshGuidePane()
  else
    local faction, level = PlayerFaction(), UnitLevel("player") or 1
    for i, row in ipairs(chainRows) do
      local chain = row.chain
      local done, total = Progress(chain)
      local usable = not chain.faction or chain.faction == faction
      row.title:SetText((usable and "" or "|cff888888") .. chain.title .. (usable and "" or "|r"))
      local levelColor = chain.level > level and "|cffff5555" or "|cffaaaaaa"
      row.meta:SetText(string.format("%s%d 级|r  %s  %s", levelColor, chain.level, STATUS[chain.status],
        chain.faction and FACTION[chain.faction] or (chain.class and ClassText(chain.class) or "")))
      row.progress:SetText(done == total and "|cff00ff96完成|r" or string.format("%d/%d", done, total))
      row:SetBackdropColor(1, 1, 1, i == selected and 0.18 or 0.05)
    end
    LayoutDetail()
  end
  for _, row in ipairs(settingRows) do
    local value = ReadCVar(row.setting.cvar)
    row.title:SetText(row.setting.title .. "  " .. DescribeValue(row.setting, value))
    for _, btn in ipairs(row.buttons) do
      btn:SetEnabled(value ~= nil and btn.value ~= nil and not SameValue(btn.value, value))
    end
  end
end

-- 名称是异步加载的：先请求，稍后重绘一次
local function LoadNames(chain)
  local function request(q, items)
    for _, id in ipairs(type(q) == "table" and q or { q }) do
      if C_QuestLog and C_QuestLog.RequestLoadQuestByID then pcall(C_QuestLog.RequestLoadQuestByID, id) end
    end
    for _, id in ipairs(items or {}) do
      if C_Item and C_Item.RequestLoadItemDataByID then pcall(C_Item.RequestLoadItemDataByID, id) end
    end
  end
  request(nil, chain.rewards)
  for _, step in ipairs(chain.steps) do
    request(step.q, step.items)
    for _, ref in ipairs(step.refs or {}) do
      if ref[1] == "quest" then request(ref[2]) end
    end
    for _, line in ipairs(step.lines) do
      for kind, id in string.gmatch(line, "{([iq]):(%d+)}") do
        id = tonumber(id)
        if kind == "q" then request(id) else request(nil, { id }) end
      end
    end
  end
  C_Timer.After(1, function() Refresh() end)
end

local function SelectChain(index)
  selected = index
  expandedDone = {}
  WoWFCharDB.chain = DATA.chains[index].key
  detail:SetVerticalScroll(0)
  Refresh()
  LoadNames(DATA.chains[index])
end

local function CreateChainList(f)
  list = CreateFrame("ScrollFrame", "WoWFListScroll", f, "UIPanelScrollFrameTemplate")
  list:SetSize(ROW_WIDTH, PANE_HEIGHT)
  list:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING, -42)
  list.child = CreateFrame("Frame", nil, list)
  list.child:SetSize(ROW_WIDTH, #DATA.chains * ROW_STEP)
  list:SetScrollChild(list.child)
  for i, chain in ipairs(DATA.chains) do
    local row = CreateFrame("Button", nil, list.child, "BackdropTemplate")
    row:SetSize(ROW_WIDTH, 44)
    row:SetPoint("TOPLEFT", list.child, "TOPLEFT", 0, -(i - 1) * ROW_STEP)
    row:SetBackdrop({ bgFile = "Interface\\Buttons\\WHITE8X8" })
    row.chain = chain
    row.title = CreateText(row, "GameFontNormal", ROW_WIDTH - 50)
    row.title:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -7)
    row.meta = CreateText(row, "GameFontHighlightSmall", ROW_WIDTH - 16)
    row.meta:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -26)
    row.progress = CreateText(row, "GameFontHighlightSmall")
    row.progress:SetPoint("TOPRIGHT", row, "TOPRIGHT", -8, -8)
    row:SetScript("OnClick", function() SelectChain(i) end)
    chainRows[i] = row
  end
end

local function CreateDetail(f)
  detail = CreateFrame("ScrollFrame", "WoWFDetailScroll", f, "UIPanelScrollFrameTemplate")
  detail:SetSize(DETAIL_WIDTH, PANE_HEIGHT)
  detail:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING + LIST_WIDTH + 10, -42)
  detail.child = CreateFrame("Frame", nil, detail)
  detail.child:SetSize(DETAIL_WIDTH, PANE_HEIGHT)
  detail:SetScrollChild(detail.child)
  detail.rewards = {}
  detail.title = CreateText(detail.child, "GameFontNormalLarge", DETAIL_WIDTH)
  detail.title:SetPoint("TOPLEFT", detail.child, "TOPLEFT", CARD_PAD, -4)
  detail.meta = CreateText(detail.child, "GameFontHighlightSmall", DETAIL_WIDTH - CARD_PAD * 2)
  detail.meta:SetPoint("TOPLEFT", detail.child, "TOPLEFT", CARD_PAD, -28)
  detail.intro = CreateText(detail.child, "GameFontHighlight", DETAIL_WIDTH - CARD_PAD * 2)
  detail.intro:SetSpacing(3)
  detail.intro:SetPoint("TOPLEFT", detail.child, "TOPLEFT", CARD_PAD, -50)
end

local function CreateSettings(f, y)
  local width = (FRAME_WIDTH - PADDING * 2 - 8) / 2
  for index, setting in ipairs(SETTINGS) do
    local row = CreatePanel(f, width, 48)
    row:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING + (index - 1) * (width + 8), y)
    row.setting, row.buttons = setting, {}
    row.title = CreateText(row, "GameFontNormal")
    row.title:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -8)
    row.desc = CreateText(row, "GameFontHighlightSmall", width - 190)
    row.desc:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -28)
    row.desc:SetText(setting.desc)
    local function addButton(offset, label, value)
      local btn = CreateButton(row, 52, label, function()
        ApplySetting(setting, value, label)
        Refresh()
      end)
      btn:SetPoint("RIGHT", row, "RIGHT", -offset, 0)
      btn.value = value
      row.buttons[#row.buttons + 1] = btn
    end
    addButton(8, "默认", ReadDefault(setting.cvar))
    for i = #setting.options, 1, -1 do
      local opt = setting.options[i]
      addButton(8 + (#setting.options - i + 1) * 56, opt.label, opt.value)
    end
    settingRows[index] = row
  end
end

local function CreateMacroPane(f)
  local totalW = FRAME_WIDTH - PADDING * 2
  local rightW = totalW - LIST_WIDTH - 10
  local pane = CreateFrame("Frame", nil, f)
  pane:SetSize(totalW, PANE_HEIGHT)
  pane:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING, -42)
  pane:Hide()
  macroPane = pane

  -- 左侧 Boss 预设列表
  local mList = CreateFrame("ScrollFrame", "WoWFMacroListScroll", pane, "UIPanelScrollFrameTemplate")
  mList:SetSize(ROW_WIDTH, PANE_HEIGHT)
  mList:SetPoint("TOPLEFT", pane, "TOPLEFT", 0, 0)
  mList.child = CreateFrame("Frame", nil, mList)
  mList.child:SetSize(ROW_WIDTH, #BOSS_MACRO_PRESETS * ROW_STEP)
  mList:SetScrollChild(mList.child)
  for i, preset in ipairs(BOSS_MACRO_PRESETS) do
    local row = CreateFrame("Button", nil, mList.child, "BackdropTemplate")
    row:SetSize(ROW_WIDTH, 44)
    row:SetPoint("TOPLEFT", mList.child, "TOPLEFT", 0, -(i - 1) * ROW_STEP)
    row:SetBackdrop({ bgFile = "Interface\\Buttons\\WHITE8X8" })
    row.preset = preset
    row.title = CreateText(row, "GameFontNormal", ROW_WIDTH - 56)
    row.title:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -7)
    row.tag = CreateText(row, "GameFontHighlightSmall")
    row.tag:SetPoint("TOPRIGHT", row, "TOPRIGHT", -8, -8)
    row.meta = CreateText(row, "GameFontHighlightSmall", ROW_WIDTH - 16)
    row.meta:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -26)
    if row.meta.SetWordWrap then row.meta:SetWordWrap(false) end
    row:SetScript("OnClick", function()
      selectedMacro = i
      RefreshMacroPane(true)
    end)
    macroRows[i] = row
  end

  -- 右侧配置与编辑区
  local right = CreateFrame("Frame", nil, pane)
  right:SetSize(rightW, PANE_HEIGHT)
  right:SetPoint("TOPLEFT", pane, "TOPLEFT", LIST_WIDTH + 10, 0)

  local topBar = CreatePanel(right, rightW, 64)
  topBar:SetPoint("TOPLEFT", right, "TOPLEFT", 0, 0)

  local toggleBtn = CreateButton(topBar, 102, "自动切换: 开", function()
    local db = GetBossMacroDB()
    db.enabled = not db.enabled
    Print("Boss 动态宏自动切换已" .. (db.enabled and "|cff00ff96启用|r" or "|cffff5555停用|r"))
    RefreshMacroPane()
  end)
  toggleBtn:SetPoint("TOPLEFT", topBar, "TOPLEFT", 8, -8)
  pane.toggleBtn = toggleBtn

  local nameLabel = CreateText(topBar, "GameFontHighlightSmall")
  nameLabel:SetPoint("LEFT", toggleBtn, "RIGHT", 12, 0)
  nameLabel:SetText("目标宏名:")

  local nameBg = CreateFrame("Frame", nil, topBar, "BackdropTemplate")
  nameBg:SetSize(118, 22)
  nameBg:SetPoint("LEFT", nameLabel, "RIGHT", 6, 0)
  nameBg:SetBackdrop({
    bgFile = "Interface\\Buttons\\WHITE8X8",
    edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
    edgeSize = 8,
    insets = { left = 2, right = 2, top = 2, bottom = 2 },
  })
  nameBg:SetBackdropColor(0.02, 0.03, 0.05, 0.95)
  nameBg:SetBackdropBorderColor(0.3, 0.5, 0.6, 0.8)

  local nameBox = CreateFrame("EditBox", nil, nameBg)
  nameBox:SetMaxLetters(16)
  nameBox:SetFontObject(ChatFontNormal)
  nameBox:SetPoint("TOPLEFT", 6, -3)
  nameBox:SetPoint("BOTTOMRIGHT", -6, 3)
  nameBox:SetAutoFocus(false)
  nameBox:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
  nameBox:SetScript("OnEnterPressed", function(self)
    local db = GetBossMacroDB()
    db.macroName = NormalizeMacroSlotName(self:GetText())
    self:ClearFocus()
    RefreshMacroPane()
  end)
  pane.nameBox = nameBox

  local slotStatus = CreateText(topBar, "GameFontHighlightSmall")
  slotStatus:SetPoint("LEFT", nameBg, "RIGHT", 8, 0)
  pane.slotStatus = slotStatus

  local hint = CreateText(topBar, "GameFontHighlightSmall", rightW - 16)
  hint:SetPoint("TOPLEFT", topBar, "TOPLEFT", 8, -38)
  hint:SetText("|cff99ccee脱战选中对应 Boss 自动改写上述宏；进战后只执行宏本身，不触碰战斗保护。|r")

  local editorPanel = CreatePanel(right, rightW, PANE_HEIGHT - 72)
  editorPanel:SetPoint("TOPLEFT", topBar, "BOTTOMLEFT", 0, -8)

  local bossTitle = CreateText(editorPanel, "GameFontNormalLarge", rightW - 130)
  bossTitle:SetPoint("TOPLEFT", editorPanel, "TOPLEFT", CARD_PAD, -10)
  pane.bossTitle = bossTitle

  local byteText = CreateText(editorPanel, "GameFontHighlightSmall")
  byteText:SetPoint("TOPRIGHT", editorPanel, "TOPRIGHT", -CARD_PAD, -14)
  pane.byteText = byteText

  local bossDesc = CreateText(editorPanel, "GameFontHighlightSmall", rightW - CARD_PAD * 2)
  bossDesc:SetPoint("TOPLEFT", editorPanel, "TOPLEFT", CARD_PAD, -34)
  bossDesc:SetSpacing(2)
  pane.bossDesc = bossDesc

  local editBg = CreateFrame("Frame", nil, editorPanel, "BackdropTemplate")
  editBg:SetPoint("TOPLEFT", editorPanel, "TOPLEFT", CARD_PAD, -68)
  editBg:SetPoint("BOTTOMRIGHT", editorPanel, "BOTTOMRIGHT", -CARD_PAD, 42)
  editBg:SetBackdrop({
    bgFile = "Interface\\Buttons\\WHITE8X8",
    edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
    edgeSize = 10,
    insets = { left = 3, right = 3, top = 3, bottom = 3 },
  })
  editBg:SetBackdropColor(0.02, 0.03, 0.05, 0.96)
  editBg:SetBackdropBorderColor(0.3, 0.5, 0.6, 0.85)

  local eb = CreateFrame("EditBox", nil, editBg)
  eb:SetMultiLine(true)
  eb:SetMaxLetters(512)
  eb:SetFontObject(ChatFontNormal)
  eb:SetPoint("TOPLEFT", 8, -8)
  eb:SetPoint("BOTTOMRIGHT", -8, 8)
  eb:SetAutoFocus(false)
  eb:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
  eb:SetScript("OnTextChanged", function(self)
    local len = #(self:GetText() or "")
    pane.byteText:SetText(string.format("%s%d / 255 字节|r", len > 255 and "|cffff5555" or "|cff00ffcc", len))
  end)
  pane.editBox = eb

  local function saveCurrent(alsoApply)
    local preset = BOSS_MACRO_PRESETS[selectedMacro]
    if not preset then return end
    local txt = string.gsub(pane.editBox:GetText() or "", "\r\n", "\n")
    if #txt > 255 then
      Print("|cffff5555保存失败：宏内容超过 255 字节上限！|r")
      return
    end
    local db = GetBossMacroDB()
    local newName = NormalizeMacroSlotName(pane.nameBox:GetText())
    db.macroName = newName
    local effectiveBody
    if txt == "" or txt == preset.code then
      db.overrides[preset.id] = nil
      effectiveBody = preset.code or ""
    else
      db.overrides[preset.id] = txt
      effectiveBody = txt
    end
    if alsoApply then
      local ok, reason = ApplyBossMacroCode(newName, effectiveBody, true, preset.boss .. "（" .. preset.subtitle .. "）")
      if not ok then
        if reason == "combat" then
          Print("|cffff5555战斗中无法写入宏，已保存编辑内容，脱战后再试。|r")
        else
          Print("|cffff5555写入宏失败，请检查游戏内宏槽位是否已满。|r")
        end
      elseif reason == "unchanged" then
        Print(string.format("宏 |cffffd100[%s]|r 已是最新内容。", newName))
      end
    else
      Print(string.format("已保存 |cffffd100%s|r 的宏配置（目标宏槽: %s）。", preset.boss, newName))
    end
    RefreshMacroPane(true)
  end

  local saveBtn = CreateButton(editorPanel, 76, "保存", function() saveCurrent(false) end)
  saveBtn:SetPoint("BOTTOMLEFT", editorPanel, "BOTTOMLEFT", CARD_PAD, 10)

  local applyBtn = CreateButton(editorPanel, 120, "保存并立即写入", function() saveCurrent(true) end)
  applyBtn:SetPoint("LEFT", saveBtn, "RIGHT", 8, 0)

  local resetBtn = CreateButton(editorPanel, 84, "恢复预设", function()
    local preset = BOSS_MACRO_PRESETS[selectedMacro]
    if preset then
      pane.editBox:SetText(preset.code or "")
    end
  end)
  resetBtn:SetPoint("LEFT", applyBtn, "RIGHT", 8, 0)
end

local function CreateGuidePane(f)
  local totalW = FRAME_WIDTH - PADDING * 2
  local rightW = totalW - LIST_WIDTH - 10
  local pane = CreateFrame("Frame", nil, f)
  pane:SetSize(totalW, PANE_HEIGHT)
  pane:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING, -42)
  pane:Hide()
  guidePane = pane

  local gList = CreateFrame("ScrollFrame", "WoWFGuideListScroll", pane, "UIPanelScrollFrameTemplate")
  gList:SetSize(ROW_WIDTH, PANE_HEIGHT)
  gList:SetPoint("TOPLEFT", pane, "TOPLEFT", 0, 0)
  gList.child = CreateFrame("Frame", nil, gList)
  gList.child:SetSize(ROW_WIDTH, #BOSS_GUIDES * ROW_STEP)
  gList:SetScrollChild(gList.child)
  for i, guide in ipairs(BOSS_GUIDES) do
    local row = CreateFrame("Button", nil, gList.child, "BackdropTemplate")
    row:SetSize(ROW_WIDTH, 44)
    row:SetPoint("TOPLEFT", gList.child, "TOPLEFT", 0, -(i - 1) * ROW_STEP)
    row:SetBackdrop({ bgFile = "Interface\\Buttons\\WHITE8X8" })
    row.guide = guide
    row.title = CreateText(row, "GameFontNormal", ROW_WIDTH - 16)
    row.title:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -7)
    row.meta = CreateText(row, "GameFontHighlightSmall", ROW_WIDTH - 16)
    row.meta:SetPoint("TOPLEFT", row, "TOPLEFT", 8, -26)
    if row.meta.SetWordWrap then row.meta:SetWordWrap(false) end
    row:SetScript("OnClick", function()
      selectedGuide = i
      pane.detail:SetVerticalScroll(0)
      RefreshGuidePane()
    end)
    guideRows[i] = row
  end

  local right = CreateFrame("Frame", nil, pane)
  right:SetSize(rightW, PANE_HEIGHT)
  right:SetPoint("TOPLEFT", pane, "TOPLEFT", LIST_WIDTH + 10, 0)

  local topBar = CreatePanel(right, rightW, 56)
  topBar:SetPoint("TOPLEFT", right, "TOPLEFT", 0, 0)

  local bossTitle = CreateText(topBar, "GameFontNormalLarge", rightW - 130)
  bossTitle:SetPoint("TOPLEFT", topBar, "TOPLEFT", CARD_PAD, -8)
  pane.bossTitle = bossTitle

  local sayAllBtn = CreateButton(topBar, 104, "/s 全部喊出", function()
    local guide = BOSS_GUIDES[selectedGuide]
    if not guide then return end
    for _, line in ipairs(guide.lines) do SayLine(line) end
  end)
  sayAllBtn:SetPoint("TOPRIGHT", topBar, "TOPRIGHT", -8, -8)

  local hint = CreateText(topBar, "GameFontHighlightSmall", rightW - 16)
  hint:SetPoint("TOPLEFT", topBar, "TOPLEFT", CARD_PAD, -32)
  hint:SetText("|cff99ccee点击单条「/s 说出」或右上角「/s 全部喊出」，直接用白字说给队友看。|r")

  local gDetail = CreateFrame("ScrollFrame", "WoWFGuideDetailScroll", right, "UIPanelScrollFrameTemplate")
  gDetail:SetSize(rightW - 24, PANE_HEIGHT - 64)
  gDetail:SetPoint("TOPLEFT", topBar, "BOTTOMLEFT", 0, -8)
  gDetail.child = CreateFrame("Frame", nil, gDetail)
  gDetail.child:SetSize(rightW - 24, PANE_HEIGHT - 64)
  gDetail:SetScrollChild(gDetail.child)
  pane.detail = gDetail
end

local function CreateMainWindow()
  local f = CreateFrame("Frame", "WoWFMainFrame", UIParent, "BackdropTemplate")
  f:SetPoint("CENTER", UIParent, "CENTER", 0, 0)
  f:SetSize(FRAME_WIDTH, 42 + PANE_HEIGHT + 10 + 48 + PADDING)
  f:SetFrameStrata("HIGH")
  f:SetToplevel(true)
  f:SetClampedToScreen(true)
  f:EnableMouse(true)
  f:SetMovable(true)
  f:RegisterForDrag("LeftButton")
  f:SetScript("OnDragStart", f.StartMoving)
  f:SetScript("OnDragStop", f.StopMovingOrSizing)
  f:SetBackdrop({
    bgFile = "Interface\\Buttons\\WHITE8X8",
    edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
    edgeSize = 14,
    insets = { left = 3, right = 3, top = 3, bottom = 3 },
  })
  f:SetBackdropColor(0.04, 0.06, 0.09, 0.95)
  f:SetBackdropBorderColor(0.3, 0.6, 0.7, 1)

  local title = f:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
  title:SetPoint("TOPLEFT", f, "TOPLEFT", PADDING, -12)
  title:SetText(TITLE)
  local close = CreateFrame("Button", nil, f, "UIPanelCloseButton")
  close:SetPoint("TOPRIGHT", f, "TOPRIGHT", -4, -4)
  close:SetScript("OnClick", function() f:Hide() end)

  viewTabMacros = CreateButton(f, 96, "Boss 动态宏", function() SetActiveView("macros") end)
  viewTabMacros:SetPoint("TOPRIGHT", f, "TOPRIGHT", -34, -9)
  viewTabGuides = CreateButton(f, 84, "Boss 攻略", function() SetActiveView("guides") end)
  viewTabGuides:SetPoint("RIGHT", viewTabMacros, "LEFT", -6, 0)
  viewTabQuests = CreateButton(f, 84, "隐藏任务", function() SetActiveView("quests") end)
  viewTabQuests:SetPoint("RIGHT", viewTabGuides, "LEFT", -6, 0)

  f:Hide()
  mainFrame = f
  CreateChainList(f)
  CreateDetail(f)
  CreateGuidePane(f)
  CreateMacroPane(f)
  CreateSettings(f, -42 - PANE_HEIGHT - 10)
  for i, chain in ipairs(DATA.chains) do
    if chain.key == WoWFCharDB.chain then selected = i end
  end
  f:SetScript("OnShow", function()
    if activeView == "macros" or activeView == "guides" then
      SetActiveView(activeView)
      return
    end
    -- 打开时让上次看的任务链留在列表可见范围内
    local range = math.max(0, #DATA.chains * ROW_STEP - PANE_HEIGHT)
    list:SetVerticalScroll(math.min((selected - 1) * ROW_STEP, range))
    SetActiveView("quests")
    SelectChain(selected)
  end)
  table.insert(UISpecialFrames, "WoWFMainFrame") -- Esc 关闭
end

local function ToggleMainWindow(view)
  if not mainFrame then CreateMainWindow() end
  if view then
    activeView = (view == "macros" or view == "guides") and view or "quests"
    mainFrame:Show()
    SetActiveView(activeView)
    return
  end
  mainFrame:SetShown(not mainFrame:IsShown())
end

-- ============================================================================
-- 小地图按钮
-- ============================================================================

local minimapBtn

local function UpdateMinimapButtonPosition()
  local angle = math.rad(WoWFDB.minimapPos or 215)
  minimapBtn:ClearAllPoints()
  minimapBtn:SetPoint("CENTER", Minimap, "CENTER", math.cos(angle) * 80, math.sin(angle) * 80)
end

local function CreateMinimapButton()
  if minimapBtn or not Minimap then return end
  minimapBtn = CreateFrame("Button", "WoWFMinimapButton", Minimap)
  minimapBtn:SetSize(32, 32)
  minimapBtn:SetFrameStrata("MEDIUM")
  minimapBtn:SetFrameLevel(8)
  minimapBtn:RegisterForClicks("LeftButtonUp")
  minimapBtn:RegisterForDrag("LeftButton")
  minimapBtn:SetHighlightTexture("Interface\\Minimap\\UI-Minimap-ZoomButton-Highlight")

  local icon = minimapBtn:CreateTexture(nil, "BACKGROUND")
  icon:SetSize(20, 20)
  icon:SetPoint("CENTER", 0, 0)
  icon:SetTexture("Interface\\Icons\\INV_Misc_Map_01")
  local border = minimapBtn:CreateTexture(nil, "OVERLAY")
  border:SetSize(52, 52)
  border:SetPoint("TOPLEFT", 0, 0)
  border:SetTexture("Interface\\Minimap\\MiniMap-TrackingBorder")

  minimapBtn:SetScript("OnDragStart", function(self)
    self:SetScript("OnUpdate", function()
      local mx, my = Minimap:GetCenter()
      local cx, cy = GetCursorPosition()
      local scale = Minimap:GetEffectiveScale() or 1
      WoWFDB.minimapPos = math.deg(math.atan2(cy / scale - my, cx / scale - mx))
      UpdateMinimapButtonPosition()
    end)
  end)
  minimapBtn:SetScript("OnDragStop", function(self) self:SetScript("OnUpdate", nil) end)
  minimapBtn:SetScript("OnClick", function() ToggleMainWindow() end)
  minimapBtn:SetScript("OnEnter", function(self)
    GameTooltip:SetOwner(self, "ANCHOR_LEFT")
    GameTooltip:AddLine("|cff00ffcc" .. TITLE .. "|r")
    GameTooltip:AddLine("点击查看隐藏任务，拖拽移动图标", 1, 1, 1)
    GameTooltip:Show()
  end)
  minimapBtn:SetScript("OnLeave", function() GameTooltip:Hide() end)
  UpdateMinimapButtonPosition()
end

-- ============================================================================
-- 登录与斜杠命令
-- ============================================================================

local function MigrateSavedData()
  WoWFCharDB.marks = WoWFCharDB.marks or {}
  if (WoWFCharDB.markSchema or 0) < 2 then
    local m = WoWFCharDB.marks
    m["dawnwaker:1"], m["dawnwaker:2"] = m["dawnwaker:2"], m["dawnwaker:1"]
    WoWFCharDB.markSchema = 2
  end
  if WoWFDB.schema == 3 then return end
  local isUpgrade = next(WoWFDB) ~= nil
  -- 旧版百科的界面状态、配方与商人价缓存都已无用，只留图标位置
  WoWFDB = { schema = 3, minimapPos = WoWFDB.minimapPos }
  if isUpgrade then
    Print("已改为隐藏任务攻略，输入 |cffffd100/wowf|r 查看。")
  end
end

local function WarnBrokenSettings()
  local names = {}
  for _, setting in ipairs(SETTINGS) do
    if IsBroken(ReadCVar(setting.cvar)) then table.insert(names, setting.title) end
  end
  if #names > 0 then
    Print("|cffff5555检测到数值异常的设置:|r " .. table.concat(names, "、") .. "，输入 |cffffd100/wowf|r 重新选择即可修复。")
  end
end

local eventFrame = CreateFrame("Frame")
eventFrame:RegisterEvent("PLAYER_LOGIN")
eventFrame:RegisterEvent("QUEST_ACCEPTED")
eventFrame:RegisterEvent("QUEST_REMOVED")
eventFrame:RegisterEvent("QUEST_TURNED_IN")
eventFrame:RegisterEvent("PLAYER_TARGET_CHANGED")
eventFrame:RegisterEvent("PLAYER_REGEN_ENABLED")
eventFrame:SetScript("OnEvent", function(_, event)
  if event == "PLAYER_TARGET_CHANGED" or event == "PLAYER_REGEN_ENABLED" then
    TryAutoSwitchBossMacro()
    return
  end
  if event ~= "PLAYER_LOGIN" then
    Refresh()
    -- 完成标记可能比事件晚到，稍后再刷新一次
    C_Timer.After(1, function() Refresh() end)
    return
  end
  MigrateSavedData()
  CreateMinimapButton()
  WarnBrokenSettings()
end)

SLASH_WOWF1 = "/wowf"
SLASH_WOWF2 = "/wowfio"
SlashCmdList["WOWF"] = function(msg)
  local cmd = string.lower(string.gsub(msg or "", "^%s*(.-)%s*$", "%1"))
  if cmd == "macro" or cmd == "macros" or cmd == "boss" then
    ToggleMainWindow("macros")
  elseif cmd == "guide" or cmd == "guides" or cmd == "say" then
    ToggleMainWindow("guides")
  else
    ToggleMainWindow()
  end
end
