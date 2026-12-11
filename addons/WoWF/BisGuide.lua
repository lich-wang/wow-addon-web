-- ============================================================================
-- WoWF BisGuide · 全职业全天赋 BiS 配装与下一件推荐引擎
-- 数据源：WoWF_Data.bisGuides（来自 wowhandbook.com 离线快照）
-- 职责：扫描玩家当前穿戴装备、背包与银行缓存，结合职业/等级/阵营/天赋/专业
--       计算属性加权评分差距、套装阈值与副本收益排行，推荐下一个最值得获取的装备
-- 本文件只做数据与计算，不创建任何界面元素；界面在 WoWF.lua 的「BiS配装」与「智能匹配」页
-- ============================================================================

local Bis = {}
WoWF_BisGuide = Bis
WoWFDB = WoWFDB or {}

Bis.VERSION = 1

local type, tonumber, tostring, pairs, ipairs, pcall = type, tonumber, tostring, pairs, ipairs, pcall
local floor, max, min, abs = math.floor, math.max, math.min, math.abs
local tinsert, tsort, tconcat = table.insert, table.sort, table.concat
local format, lower, find, match = string.format, string.lower, string.find, string.match

local SLOT_DEFS = {
  { key = "Head",     inv = 1,  zh = "头部" },
  { key = "Neck",     inv = 2,  zh = "颈部" },
  { key = "Shoulder", inv = 3,  zh = "肩部" },
  { key = "Back",     inv = 15, zh = "背部" },
  { key = "Chest",    inv = 5,  zh = "胸部" },
  { key = "Wrist",    inv = 9,  zh = "手腕" },
  { key = "Hands",    inv = 10, zh = "手" },
  { key = "Waist",    inv = 6,  zh = "腰部" },
  { key = "Legs",     inv = 7,  zh = "腿部" },
  { key = "Feet",     inv = 8,  zh = "脚" },
  { key = "Finger1",  inv = 11, zh = "戒指 1", altKey = "Finger" },
  { key = "Finger2",  inv = 12, zh = "戒指 2", altKey = "Finger" },
  { key = "Trinket1", inv = 13, zh = "饰品 1", altKey = "Trinket" },
  { key = "Trinket2", inv = 14, zh = "饰品 2", altKey = "Trinket" },
  { key = "Weapon",   inv = 16, zh = "武器" },
  { key = "OffHand",  inv = 17, zh = "副手" },
  { key = "Ranged",   inv = 18, zh = "远程" },
}

-- 职业+中文专精名 -> wowhandbook specKey 显式映射（避免数组顺序不一致导致错配）
local SPEC_NAME_TO_KEY = {
  WARRIOR = {
    ["武器"] = "arms",
    ["狂怒"] = "fury",
    ["狂暴"] = "fury",
    ["防护"] = "protection",
  },
  PALADIN = {
    ["神圣"] = "holy",
    ["奶骑"] = "holy",
    ["防护"] = "protection",
    ["防骑"] = "protection",
    ["惩戒"] = "retribution",
  },
  HUNTER = {
    ["野兽控制"] = "beast-mastery",
    ["兽王"] = "beast-mastery",
    ["射击"] = "marksmanship",
    ["生存"] = "survival",
  },
  ROGUE = {
    ["奇袭"] = "assassination",
    ["刺杀"] = "assassination",
    ["战斗"] = "combat",
    ["敏锐"] = "subtlety",
  },
  PRIEST = {
    ["戒律"] = "discipline",
    ["神圣"] = "holy",
    ["暗影魔法"] = "shadow",
    ["暗影"] = "shadow",
    ["暗牧"] = "shadow",
  },
  SHAMAN = {
    ["元素战斗"] = "elemental",
    ["元素"] = "elemental",
    ["增强"] = "enhancement",
    ["恢复"] = "restoration",
  },
  MAGE = {
    ["奥术"] = "arcane",
    ["火焰"] = "fire",
    ["冰霜"] = "frost",
  },
  WARLOCK = {
    ["痛苦"] = "affliction",
    ["恶魔学识"] = "demonology",
    ["恶魔"] = "demonology",
    ["毁灭"] = "destruction",
  },
  DRUID = {
    ["平衡"] = "balance",
    ["野性战斗 · 伤害输出"] = "feral-cat",
    ["野性输出"] = "feral-cat",
    ["猫德"] = "feral-cat",
    ["野性战斗 · 坦克"] = "feral-bear",
    ["野性坦克"] = "feral-bear",
    ["熊坦"] = "feral-bear",
    ["恢复"] = "restoration",
  },
}

local WOW_STAT_TO_BIS = {
  ITEM_MOD_STRENGTH_SHORT = "Strength",
  ITEM_MOD_AGILITY_SHORT = "Agility",
  ITEM_MOD_STAMINA_SHORT = "Stamina",
  ITEM_MOD_INTELLECT_SHORT = "Intellect",
  ITEM_MOD_SPIRIT_SHORT = "Spirit",
  ITEM_MOD_ATTACK_POWER_SHORT = "Attack Power",
  ITEM_MOD_RANGED_ATTACK_POWER_SHORT = "Ranged Attack Power",
  ITEM_MOD_SPELL_POWER_SHORT = "Spell Power",
  ITEM_MOD_SPELL_DAMAGE_DONE_SHORT = "Spell Power",
  ITEM_MOD_SPELL_HEALING_DONE_SHORT = "Healing",
  ITEM_MOD_HIT_RATING_SHORT = "Hit",
  ITEM_MOD_HIT_SPELL_RATING_SHORT = "Hit",
  ITEM_MOD_HIT_MELEE_RATING_SHORT = "Hit",
  ITEM_MOD_HIT_RANGED_RATING_SHORT = "Ranged Hit",
  ITEM_MOD_CRIT_RATING_SHORT = "Critical Strike",
  ITEM_MOD_CRIT_SPELL_RATING_SHORT = "Critical Strike",
  ITEM_MOD_CRIT_MELEE_RATING_SHORT = "Critical Strike",
  ITEM_MOD_CRIT_RANGED_RATING_SHORT = "Ranged Crit",
  ITEM_MOD_HASTE_RATING_SHORT = "Haste",
  ITEM_MOD_DEFENSE_SKILL_RATING_SHORT = "Defense",
  ITEM_MOD_DODGE_RATING_SHORT = "Dodge",
  ITEM_MOD_PARRY_RATING_SHORT = "Parry",
  ITEM_MOD_BLOCK_RATING_SHORT = "Block",
  ITEM_MOD_BLOCK_VALUE_SHORT = "Block Value",
  ITEM_MOD_EXPERTISE_RATING_SHORT = "Expertise",
  ITEM_MOD_SPELL_PENETRATION_SHORT = "Spell Penetration",
  ITEM_MOD_POWER_REGEN0_SHORT = "Mana per 5 sec",
  ITEM_MOD_ARMOR_SHORT = "Armor",
  RESISTANCE0_NAME = "Armor",
}

local SCHOOL_STAT_TO_NAME = {
  ["Arcane Damage"] = "Arcane",
  ["Fire Damage"] = "Fire",
  ["Frost Damage"] = "Frost",
  ["Shadow Damage"] = "Shadow",
  ["Nature Damage"] = "Nature",
  ["Holy Damage"] = "Holy",
}

local PROFESSION_KEY_MAP = {
  ["炼金术"] = "alchemy", alchemy = "alchemy",
  ["锻造"] = "blacksmithing", blacksmithing = "blacksmithing",
  ["附魔"] = "enchanting", enchanting = "enchanting",
  ["工程学"] = "engineering", engineering = "engineering",
  ["制皮"] = "leatherworking", leatherworking = "leatherworking",
  ["裁缝"] = "tailoring", tailoring = "tailoring",
  ["珠宝加工"] = "jewelcrafting", jewelcrafting = "jewelcrafting",
}

local PROFESSION_ZH_MAP = {
  alchemy = "炼金术",
  blacksmithing = "锻造",
  enchanting = "附魔",
  engineering = "工程学",
  leatherworking = "制皮",
  tailoring = "裁缝",
  jewelcrafting = "珠宝加工",
}

local function getById(tbl, id)
  if type(tbl) ~= "table" or not id then return nil end
  local v = tbl[id]
  if v ~= nil then return v end
  v = tbl[tostring(id)]
  if v ~= nil then return v end
  local num = tonumber(id)
  if num then return tbl[num] end
  return nil
end

local function GetBisData()
  local d = _G.WoWF_Data
  return d and d.bisGuides or nil
end

local function GetCharIdentityKey()
  local name = (_G.UnitName and _G.UnitName("player")) or "player"
  local realm = (_G.GetRealmName and _G.GetRealmName()) or "Realm"
  return tostring(name) .. "@" .. tostring(realm)
end

local function NormalizeFaction(faction)
  local f = lower(tostring(faction or "alliance"))
  if f == "horde" then return "horde" end
  return "alliance"
end

local function NormalizeProfSet(playerProfs)
  local set = {}
  if type(playerProfs) ~= "table" then return set end
  for _, p in ipairs(playerProfs) do
    local key = type(p) == "table" and (p.key or p.name) or p
    if type(key) == "string" and key ~= "" then
      local mapped = PROFESSION_KEY_MAP[key] or PROFESSION_KEY_MAP[lower(key)] or lower(key)
      set[mapped] = true
    end
  end
  for k, v in pairs(playerProfs) do
    if type(k) == "string" and v then
      local mapped = PROFESSION_KEY_MAP[k] or PROFESSION_KEY_MAP[lower(k)]
      if mapped then set[mapped] = true end
    end
  end
  return set
end

---将 WoWF_Data 中的职业+专精对象精确映射到 bisGuides 的 specKey
function Bis.ResolveSpecKey(classKey, specObj, specIndex)
  local bisData = GetBisData()
  local clsData = bisData and bisData.classes and bisData.classes[classKey]
  if not clsData or type(clsData.specs) ~= "table" then return nil end
  local specs = clsData.specs

  if type(specObj) == "table" then
    if specObj.bisKey and specs[specObj.bisKey] then
      return specObj.bisKey
    end
    local rawName = specObj.name or ""
    local classMap = SPEC_NAME_TO_KEY[classKey]
    if classMap and classMap[rawName] and specs[classMap[rawName]] then
      return classMap[rawName]
    end
    -- 关键词兜底匹配
    if classMap then
      for zh, key in pairs(classMap) do
        if find(rawName, zh, 1, true) and specs[key] then
          return key
        end
      end
    end
    if specObj.id and specs[specObj.id] then return specObj.id end
    if specObj.slug and specs[specObj.slug] then return specObj.slug end
  elseif type(specObj) == "string" and specs[specObj] then
    return specObj
  elseif type(specObj) == "string" then
    local classMap = SPEC_NAME_TO_KEY[classKey]
    if classMap and classMap[specObj] and specs[classMap[specObj]] then
      return classMap[specObj]
    end
  end

  -- 若仅传 specIndex 且 WoWF_Data.classes[classKey].specs 存在，取出对应 spec 再匹配
  local wowfClasses = _G.WoWF_Data and _G.WoWF_Data.classes
  local wowfSpecs = wowfClasses and wowfClasses[classKey] and wowfClasses[classKey].specs
  if type(wowfSpecs) == "table" and tonumber(specIndex) and wowfSpecs[tonumber(specIndex)] then
    local sObj = wowfSpecs[tonumber(specIndex)]
    if sObj ~= specObj then
      local resolved = Bis.ResolveSpecKey(classKey, sObj, nil)
      if resolved then return resolved end
    end
  end

  -- 兜底取第一个可用专精
  local firstKey
  for k in pairs(specs) do
    if not firstKey or k < firstKey then firstKey = k end
  end
  return firstKey
end

---获取专精属性权重文字说明（用于 UI 展示）
function Bis.FormatStatWeights(classKey, specKey)
  local bisData = GetBisData()
  local clsData = bisData and bisData.classes and bisData.classes[classKey]
  local sp = clsData and clsData.specs and clsData.specs[specKey]
  if not sp then return "" end

  local labels = bisData.statLabels or {}
  local entries = {}
  local hitW = tonumber(sp.hitWeight) or 0
  local hasHit = false
  for _, pair in ipairs(sp.weights or {}) do
    local sk, w = pair[1], tonumber(pair[2]) or 0
    if sk == "Hit" then hasHit = true end
    if w > 0 then
      tinsert(entries, { key = sk, weight = w, label = labels[sk] or sk })
    end
  end
  if not hasHit and hitW > 0 then
    tinsert(entries, 1, { key = "Hit", weight = hitW, label = (labels["Hit"] or "命中") .. "(未满前)", isHitCap = true })
  end
  tsort(entries, function(a, b)
    if a.isHitCap ~= b.isHitCap then return a.isHitCap end
    return a.weight > b.weight
  end)

  local parts = {}
  for i = 1, min(#entries, 6) do
    local e = entries[i]
    tinsert(parts, format("%s(%.2g)", e.label, e.weight))
  end
  return tconcat(parts, " > ")
end

local function GetContainerSlotCount(bag)
  local c = _G.C_Container
  if type(c) == "table" and type(c.GetContainerNumSlots) == "function" then
    local ok, n = pcall(c.GetContainerNumSlots, bag)
    if ok then return tonumber(n) or 0 end
  end
  if type(_G.GetContainerNumSlots) == "function" then
    local ok, n = pcall(_G.GetContainerNumSlots, bag)
    if ok then return tonumber(n) or 0 end
  end
  return 0
end

local function GetContainerSlotItemID(bag, slot)
  local c = _G.C_Container
  if type(c) == "table" and type(c.GetContainerItemID) == "function" then
    local ok, id = pcall(c.GetContainerItemID, bag, slot)
    if ok and tonumber(id) then return floor(tonumber(id)) end
  end
  if type(_G.GetContainerItemID) == "function" then
    local ok, id = pcall(_G.GetContainerItemID, bag, slot)
    if ok and tonumber(id) then return floor(tonumber(id)) end
  end
  if type(c) == "table" and type(c.GetContainerItemInfo) == "function" then
    local ok, info = pcall(c.GetContainerItemInfo, bag, slot)
    if ok and type(info) == "table" and tonumber(info.itemID) then
      return floor(tonumber(info.itemID))
    end
  end
  if type(_G.GetContainerItemInfo) == "function" then
    local ok, _, _, _, _, _, _, link, _, _, itemID = pcall(_G.GetContainerItemInfo, bag, slot)
    if ok then
      if tonumber(itemID) then return floor(tonumber(itemID)) end
      if type(link) == "string" then
        local parsed = tonumber(match(link, "item:(%d+)"))
        if parsed then return floor(parsed) end
      end
    end
  end
  return nil
end

---在打开银行窗口时轻量缓存银行中的装备 ID；若银行未打开/槽位为 0 则保留上次有效缓存
function Bis.HarvestBank()
  local bankMap = {}
  local found = 0
  local totalSlots = 0
  local bankBags = { -1, 5, 6, 7, 8, 9, 10, 11 }
  for _, bag in ipairs(bankBags) do
    local n = GetContainerSlotCount(bag)
    totalSlots = totalSlots + n
    for slot = 1, n do
      local id = GetContainerSlotItemID(bag, slot)
      if id and id > 0 then
        bankMap[format("%d", id)] = true
        found = found + 1
      end
    end
  end
  if totalSlots <= 0 then
    return 0, false
  end
  WoWFDB.bisBankCache = WoWFDB.bisBankCache or {}
  WoWFDB.bisBankCache[GetCharIdentityKey()] = bankMap
  return found, true
end

---扫描当前角色身上装备、背包物品与银行缓存
function Bis.ScanPlayerGear()
  local equipped = {}
  local equippedLinks = {}
  local equippedCount = 0
  local hasInvApi = (type(_G.GetInventoryItemID) == "function") or (type(_G.GetInventoryItemLink) == "function")

  if hasInvApi then
    for _, def in ipairs(SLOT_DEFS) do
      local itemID, link
      if type(_G.GetInventoryItemLink) == "function" then
        local okL, l = pcall(_G.GetInventoryItemLink, "player", def.inv)
        if okL and type(l) == "string" and l ~= "" then
          link = l
          itemID = tonumber(match(l, "item:(%d+)"))
        end
      end
      if (not itemID or itemID <= 0) and type(_G.GetInventoryItemID) == "function" then
        local okI, id = pcall(_G.GetInventoryItemID, "player", def.inv)
        if okI and tonumber(id) and tonumber(id) > 0 then
          itemID = floor(tonumber(id))
        end
      end
      if itemID and itemID > 0 then
        equipped[def.key] = itemID
        equippedLinks[def.key] = link
        equippedCount = equippedCount + 1
      end
    end
  end

  local bagItems = {}
  local bagCount = 0
  for bag = 0, 4 do
    local n = GetContainerSlotCount(bag)
    for slot = 1, n do
      local id = GetContainerSlotItemID(bag, slot)
      if id and id > 0 then
        bagItems[id] = (bagItems[id] or 0) + 1
        bagCount = bagCount + 1
      end
    end
  end

  local bankItems = {}
  local bankCount = 0
  local cached = WoWFDB and WoWFDB.bisBankCache and WoWFDB.bisBankCache[GetCharIdentityKey()]
  if type(cached) == "table" then
    for idStr, v in pairs(cached) do
      local id = tonumber(idStr)
      if id and v then
        bankItems[floor(id)] = true
        bankCount = bankCount + 1
      end
    end
  end

  return {
    equipped = equipped,
    equippedLinks = equippedLinks,
    equippedCount = equippedCount,
    bagItems = bagItems,
    bagCount = bagCount,
    bankItems = bankItems,
    bankCount = bankCount,
    hasGearData = equippedCount > 0 or bagCount > 0 or bankCount > 0,
  }
end

local function GetItemStatsFromClient(linkOrId)
  local getter = (_G.C_Item and _G.C_Item.GetItemStats) or _G.GetItemStats
  if type(getter) ~= "function" or not linkOrId then return nil end
  local target = type(linkOrId) == "number" and ("item:" .. tostring(linkOrId)) or linkOrId
  local ok, raw = pcall(getter, target)
  if not ok or type(raw) ~= "table" then return nil end
  local out = {}
  for modKey, val in pairs(raw) do
    local mapped = WOW_STAT_TO_BIS[modKey]
    local num = tonumber(val) or 0
    if mapped and num ~= 0 then
      tinsert(out, { mapped, num })
    end
  end
  if #out == 0 then return nil end
  return out
end

local function GetClientItemInfo(itemID, itemLink)
  local getter = (_G.C_Item and _G.C_Item.GetItemInfo) or _G.GetItemInfo
  if type(getter) ~= "function" then return nil end
  local ok, name, link, quality, ilvl, reqLv, _, _, _, equipLoc = pcall(getter, itemLink or itemID)
  if not ok or not name then return nil end
  return {
    name = name,
    link = link,
    quality = tonumber(quality) or 1,
    ilvl = tonumber(ilvl) or 0,
    reqLv = tonumber(reqLv) or 0,
    equipLoc = equipLoc,
  }
end

local function BuildWeightLookup(specData)
  local w = {}
  for _, pair in ipairs(specData.weights or {}) do
    w[pair[1]] = tonumber(pair[2]) or 0
  end
  if not w["Hit"] and (tonumber(specData.hitWeight) or 0) > 0 then
    w["Hit"] = tonumber(specData.hitWeight)
  end
  if not w["Armor"] and (tonumber(specData.armorWorth) or 0) > 0 then
    w["Armor"] = tonumber(specData.armorWorth)
  end
  return w
end

---返回当前专精与档位适用的命中上限（百分比）
function Bis.ResolveHitCap(specData, level, bandKey)
  if type(specData) ~= "table" or (tonumber(specData.hitWeight) or 0) <= 0 then
    return nil
  end
  local isSpell = (tonumber(specData.spellHit) or 0) == 1
  if bandKey == "60-pvp" then
    return isSpell and 3 or 5
  end
  if (tonumber(level) or 60) >= 60 then
    return isSpell and 16 or 9
  end
  return isSpell and 4 or 5
end

local function EstimateItemPower(ilvl, quality)
  local lv = tonumber(ilvl) or 0
  if lv <= 0 then return nil end
  local q = tonumber(quality) or 1
  local qBonus = (q >= 4 and 1.18) or (q == 3 and 1.05) or (q == 2 and 0.92) or 0.78
  return lv * qBonus
end

---按当前专精属性权重计算装备得分；不在库且客户端无属性时返回 estimated=true
---返回值: totalScore, estimated, ilvl, quality, nonHitScore, hitAmount, hitKnown
function Bis.ScoreItem(itemID, itemLink, specData)
  local bisData = GetBisData()
  local item = bisData and itemID and getById(bisData.items, itemID) or nil
  local stats = item and item.stats or nil
  local estimated = false

  if (not stats or #stats == 0) and (itemLink or itemID) then
    stats = GetItemStatsFromClient(itemLink or itemID)
  end

  local wMap = BuildWeightLookup(specData)
  local spWeight = wMap["Spell Power"] or 0
  local schools = specData.schools or {}

  if type(stats) == "table" and #stats > 0 then
    local nonHitScore = 0
    local hitAmount = 0
    local hitWeight = tonumber(wMap["Hit"]) or 0
    for _, st in ipairs(stats) do
      local sk = st[1]
      local sv = tonumber(st[2]) or 0
      if sv ~= 0 then
        if sk == "Hit" or sk == "Ranged Hit" then
          hitAmount = hitAmount + sv
        else
          local weight = wMap[sk]
          if not weight and SCHOOL_STAT_TO_NAME[sk] then
            local schoolName = SCHOOL_STAT_TO_NAME[sk]
            local factor = tonumber(schools[schoolName]) or 0
            weight = spWeight * factor
          end
          if weight and weight > 0 then
            nonHitScore = nonHitScore + sv * weight
          end
        end
      end
    end
    local totalScore = nonHitScore + hitAmount * hitWeight
    return totalScore, false, item and item.ilvl or 0, item and item.q or 1, nonHitScore, hitAmount, true
  end

  estimated = true
  local cInfo = GetClientItemInfo(itemID, itemLink)
  local ilvl = (item and item.ilvl) or (cInfo and cInfo.ilvl) or 0
  local quality = (item and item.q) or (cInfo and cInfo.quality) or 1
  local estPower = EstimateItemPower(ilvl, quality) or 0
  return estPower, estimated, ilvl, quality, estPower, 0, false
end

local function GetItemSourceForFaction(item, faction)
  if type(item) ~= "table" or type(item.src) ~= "table" then return nil end
  return item.src[faction] or item.src.both or item.src.alliance or item.src.horde
end

local function ClassifySourceType(src, bandKey)
  local t = src and src.t or ""
  local g = src and src.g or ""
  local s = src and src.s or ""
  if find(t, "PvP", 1, true) or find(t, "荣誉", 1, true) or find(t, "战场", 1, true) or find(s, "军衔", 1, true) or find(g, "pvp:", 1, true) then
    return "pvp"
  end
  if find(t, "任务", 1, true) or find(g, "t05:", 1, true) or g == "class-quest" then
    return "quest"
  end
  if t == "制作" or g == "crafted" then
    return "craft"
  end
  if t == "商人" or find(g, "rep:", 1, true) or find(g, "vendor", 1, true) then
    return "vendor"
  end
  if find(g, "dungeon:", 1, true) or find(g, "raid:", 1, true) then
    return "dungeon"
  end
  if find(g, "zone:", 1, true) or t == "掉落" then
    return "other"
  end
  if bandKey == "60-pvp" then return "pvp" end
  return "other"
end

local function StripUnlearnedProfSlots(slots, itemsTbl, faction, profSet, allowLearned)
  if type(slots) ~= "table" then return end
  for _, def in ipairs(SLOT_DEFS) do
    local id = slots[def.key] or 0
    if id > 0 then
      local it = getById(itemsTbl, id)
      local src = GetItemSourceForFaction(it, faction)
      if src and src.p and (not allowLearned or not profSet[src.p]) then
        slots[def.key] = 0
      end
    end
  end
end

local function ReconstructTimelineAtLevel(timelineTbl, level)
  local out = {}
  if type(timelineTbl) ~= "table" then return out end
  local lvKeys = {}
  for k in pairs(timelineTbl) do
    local n = tonumber(k)
    if n and n <= level then tinsert(lvKeys, n) end
  end
  tsort(lvKeys)
  for _, lv in ipairs(lvKeys) do
    local delta = getById(timelineTbl, lv)
    if type(delta) == "table" then
      for slot, id in pairs(delta) do
        out[slot] = tonumber(id) or 0
      end
    end
  end
  return out
end

local function PickVariant(tbl, faction, profMode)
  if type(tbl) ~= "table" then return nil end
  local wantNone = (profMode == "none")
  if wantNone then
    return tbl[faction .. "|none"] or tbl[faction .. "|all"]
  end
  return tbl[faction .. "|all"] or tbl[faction .. "|none"]
end

---解析指定角色/专精/档位下的目标 BiS 与备选列表
function Bis.ResolveTargetBuild(opts)
  local bisData = GetBisData()
  if not bisData then return nil, "未加载 BiS 数据快照" end

  local classKey = opts.classKey or "MAGE"
  local cls = bisData.classes and bisData.classes[classKey]
  if not cls or type(cls.specs) ~= "table" then
    return nil, "暂未收录该职业的 BiS 数据"
  end

  local specKey = Bis.ResolveSpecKey(classKey, opts.specObj, opts.specIndex)
  local sp = specKey and cls.specs[specKey]
  if not sp then
    return nil, "暂未收录该专精的 BiS 数据"
  end

  local faction = NormalizeFaction(opts.faction)
  local level = max(1, min(60, tonumber(opts.level) or 60))
  local bandMode = opts.band or "auto"
  local profMode = opts.profMode or "auto"
  local profSet = NormalizeProfSet(opts.playerProfs)

  local resolvedBand = bandMode
  local bandLabel
  if bandMode == "auto" then
    if level >= 60 then
      resolvedBand = "60"
      bandLabel = "60 级团本前 PvE"
    else
      resolvedBand = "level:" .. tostring(level)
      bandLabel = format("Lv.%d 练级推荐", level)
    end
  elseif bandMode == "60" then
    bandLabel = "60 级团本前 PvE"
  elseif bandMode == "60-pvp" then
    bandLabel = "60 级 PvP"
  else
    bandLabel = format("%s 级练级档", tostring(bandMode))
  end

  local bisSlots = {}
  local altsBySlot = {}
  local anchorBandKey = bandMode
  if bandMode == "auto" then
    if level >= 60 then
      anchorBandKey = "60"
    elseif level <= 24 then
      anchorBandKey = "20"
    elseif level <= 34 then
      anchorBandKey = "30"
    elseif level <= 44 then
      anchorBandKey = "40"
    elseif level <= 54 then
      anchorBandKey = "50"
    else
      anchorBandKey = "60"
    end
  end

  local bandGroup = sp.bands and sp.bands[anchorBandKey]
  local bandVariantAll = bandGroup and PickVariant(bandGroup, faction, "all")
  local bandVariantNone = bandGroup and PickVariant(bandGroup, faction, "none")

  if bandMode == "auto" and level < 60 then
    local tlAll = PickVariant(sp.timeline, faction, "all")
    local tlNone = PickVariant(sp.timeline, faction, "none")
    local effLv = max(10, level)
    local chosenAll = ReconstructTimelineAtLevel(tlAll, effLv)
    local chosenNone = (tlNone and tlNone ~= tlAll) and ReconstructTimelineAtLevel(tlNone, effLv) or chosenAll
    if profMode == "none" then
      bisSlots = chosenNone
      if tlNone == tlAll then
        StripUnlearnedProfSlots(bisSlots, bisData.items, faction, profSet, false)
      end
    elseif profMode == "all" then
      bisSlots = chosenAll
    else
      -- auto：逐槽判断，只有玩家学会该专业才采用仅限制作者的专业装备
      for _, def in ipairs(SLOT_DEFS) do
        local idAll = chosenAll[def.key] or 0
        local idNone = chosenNone[def.key] or 0
        if idAll > 0 then
          local it = getById(bisData.items, idAll)
          local src = GetItemSourceForFaction(it, faction)
          if src and src.p and not profSet[src.p] then
            bisSlots[def.key] = (idNone ~= idAll) and idNone or 0
          else
            bisSlots[def.key] = idAll
          end
        else
          bisSlots[def.key] = 0
        end
      end
    end
    -- 如果 10 级前或时间轴缺槽，从 20 级档补足可见目标预览
    if next(bisSlots) == nil and bandVariantAll and bandVariantAll.bis then
      for k, v in pairs(bandVariantAll.bis) do bisSlots[k] = v end
    end
  else
    local baseVariant = (profMode == "none") and (bandVariantNone or bandVariantAll) or (bandVariantAll or bandVariantNone)
    if baseVariant and baseVariant.bis then
      for k, v in pairs(baseVariant.bis) do bisSlots[k] = v end
    end
    if profMode == "none" and bandVariantNone == bandVariantAll then
      StripUnlearnedProfSlots(bisSlots, bisData.items, faction, profSet, false)
    elseif profMode == "auto" then
      local refAll = (bandVariantAll and bandVariantAll.bis) or bisSlots
      local refNone = (bandVariantNone and bandVariantNone.bis) or nil
      for _, def in ipairs(SLOT_DEFS) do
        local idAll = refAll[def.key] or 0
        local idNone = (refNone and refNone[def.key]) or 0
        if idAll > 0 then
          local it = getById(bisData.items, idAll)
          local src = GetItemSourceForFaction(it, faction)
          if src and src.p and not profSet[src.p] then
            bisSlots[def.key] = (idNone ~= idAll) and idNone or 0
          end
        end
      end
    end
  end

  -- 目标武器为双手武器时，清除副手目标避免互斥推荐
  local wId = bisSlots.Weapon or 0
  local wIt = wId > 0 and getById(bisData.items, wId) or nil
  if wIt and wIt.is2H == 1 then
    bisSlots.OffHand = 0
  end

  -- 收集备选列表（alts）：自动/无专业模式下过滤不满足专业条件的制造平替并用 none 备选补位
  local function AppendAllowedAlts(out, seen, rawList, allowUnlearnedProf)
    if type(rawList) ~= "table" then return end
    for _, id in ipairs(rawList) do
      local nid = tonumber(id)
      if nid and nid > 0 and not seen[nid] then
        local it = getById(bisData.items, nid)
        local reqLv = it and tonumber(it.reqLv) or 0
        local levelOk = (bandMode ~= "auto") or (level >= 60) or (reqLv == 0) or (reqLv <= level + 6)
        local profOk = true
        if not allowUnlearnedProf then
          local src = it and GetItemSourceForFaction(it, faction) or nil
          if src and src.p then
            profOk = (profMode == "auto") and (profSet[src.p] == true) or false
          end
        end
        if levelOk and profOk then
          seen[nid] = true
          tinsert(out, nid)
        end
      end
    end
  end

  local primaryAlts = (profMode == "none" and (bandVariantNone or bandVariantAll) or (bandVariantAll or bandVariantNone))
  local secondaryAlts = (profMode == "auto" and bandVariantNone ~= primaryAlts) and bandVariantNone or nil
  local altKeys = {}
  if primaryAlts and type(primaryAlts.alts) == "table" then
    for k in pairs(primaryAlts.alts) do altKeys[k] = true end
  end
  if secondaryAlts and type(secondaryAlts.alts) == "table" then
    for k in pairs(secondaryAlts.alts) do altKeys[k] = true end
  end
  for k in pairs(altKeys) do
    local copy, seen = {}, {}
    local allowAllProf = (profMode == "all")
    if primaryAlts and primaryAlts.alts then
      AppendAllowedAlts(copy, seen, primaryAlts.alts[k], allowAllProf)
    end
    if secondaryAlts and secondaryAlts.alts then
      AppendAllowedAlts(copy, seen, secondaryAlts.alts[k], false)
    end
    altsBySlot[k] = copy
  end

  local profLabel
  if profMode == "all" then
    profLabel = "含全部专业制造"
  elseif profMode == "none" then
    profLabel = "不含专有制造"
  else
    local activeProfs = {}
    for pk in pairs(profSet) do
      if PROFESSION_ZH_MAP[pk] then tinsert(activeProfs, PROFESSION_ZH_MAP[pk]) end
    end
    tsort(activeProfs)
    profLabel = (#activeProfs > 0) and ("自动(" .. tconcat(activeProfs, "/") .. ")") or "自动(无制作专业)"
  end

  return {
    classKey = classKey,
    specKey = specKey,
    specName = sp.name or specKey,
    specData = sp,
    faction = faction,
    level = level,
    bandMode = bandMode,
    resolvedBand = resolvedBand,
    anchorBandKey = anchorBandKey,
    bandLabel = bandLabel,
    profMode = profMode,
    profLabel = profLabel,
    profSet = profSet,
    bisSlots = bisSlots,
    altsBySlot = altsBySlot,
  }
end

local function MatchQuery(text, qLower)
  if not qLower or qLower == "" then return true end
  return find(lower(tostring(text or "")), qLower, 1, true) ~= nil
end

local function CheckQuestCompleted(qid)
  local id = tonumber(qid)
  if not id or id <= 0 then return false end
  if _G.C_QuestLog and _G.C_QuestLog.IsQuestFlaggedCompleted then
    local ok, done = pcall(_G.C_QuestLog.IsQuestFlaggedCompleted, id)
    if ok and done then return true end
  end
  if _G.IsQuestFlaggedCompleted then
    local ok, done = pcall(_G.IsQuestFlaggedCompleted, id)
    if ok and done then return true end
  end
  return false
end

local function ResolveChain(bisData, itemID, faction)
  if not bisData or type(bisData.chains) ~= "table" or not itemID then return nil end
  local ch = getById(bisData.chains, faction .. ":" .. tostring(itemID))
    or getById(bisData.chains, tostring(itemID))
  return ch
end

---双槽（戒指/饰品）最优匹配，避免把已在另一槽的物品重复推荐
local function PairDualSlots(slotA, slotB, targetA, targetB, equipped, bagItems, bankItems)
  local eqA = equipped[slotA] or 0
  local eqB = equipped[slotB] or 0
  if targetA <= 0 and targetB <= 0 then return targetA, targetB end
  if targetA == targetB then return targetA, targetB end

  local function slotScore(eq, tgt)
    if tgt <= 0 then return 0 end
    if eq == tgt then return 100 end
    if bagItems[tgt] then return 40 end
    if bankItems[tgt] then return 30 end
    return 0
  end

  local keepScore = slotScore(eqA, targetA) + slotScore(eqB, targetB)
  local swapScore = slotScore(eqA, targetB) + slotScore(eqB, targetA)
  if swapScore > keepScore then
    return targetB, targetA
  end
  return targetA, targetB
end

---将套装奖励文本折算为属性分：(nonHitScore, hitAmount, quantifiable)
local function ScoreSetBonusText(desc, specData)
  local txt = tostring(desc or "")
  if txt == "" then return 0, 0, false end
  local wMap = BuildWeightLookup(specData)
  local spWeight = wMap["Spell Power"] or 0
  local healWeight = wMap["Healing"] or 0
  local isSpellSpec = (tonumber(specData and specData.spellHit) or 0) == 1
  local schools = (specData and specData.schools) or {}

  local v1, v2 = match(txt, "^使法术和效果造成的治疗量提高最多(%d+)点，法术和效果造成的伤害提高最多(%d+)点")
  if v1 and v2 then
    return (tonumber(v1) or 0) * healWeight + (tonumber(v2) or 0) * spWeight, 0, true
  end
  local v = match(txt, "^提高所有法术和魔法效果所造成的伤害和治疗效果，最多(%d+)点")
  if v then
    return (tonumber(v) or 0) * (spWeight + healWeight), 0, true
  end
  v = match(txt, "^提高神圣法术和效果所造成的伤害，最多(%d+)点")
  if v then
    return (tonumber(v) or 0) * spWeight * (tonumber(schools.Holy) or 0), 0, true
  end

  local patterns = {
    { pat = "^%+(%d+)%s*攻击强度", key = "Attack Power" },
    { pat = "^%+(%d+)%s*力量", key = "Strength" },
    { pat = "^%+(%d+)%s*敏捷", key = "Agility" },
    { pat = "^%+(%d+)%s*智力", key = "Intellect" },
    { pat = "^%+(%d+)%s*精神", key = "Spirit" },
    { pat = "^%+(%d+)%s*耐力", key = "Stamina" },
    { pat = "^耐力提高(%d+)点", key = "Stamina" },
    { pat = "^%+(%d+)%s*护甲", key = "Armor" },
    { pat = "^护甲值提高(%d+)点", key = "Armor" },
    { pat = "^每5秒回复(%d+)点法力值", key = "Mana per 5 sec" },
    { pat = "^防御技能提高(%d+)点", key = "Defense" },
    { pat = "^防御提高(%d+)点", key = "Defense" },
    { pat = "^使你的法术目标的魔法抗性降低(%d+)点", key = "Spell Penetration" },
  }
  for _, p in ipairs(patterns) do
    local num = match(txt, p.pat)
    if num then
      return (tonumber(num) or 0) * (wMap[p.key] or 0), 0, true
    end
  end

  v = match(txt, "^使你的命中几率提高([%d%.]+)%%")
  if v then
    return 0, tonumber(v) or 0, true
  end
  v = match(txt, "^使你造成爆击的几率提高([%d%.]+)%%")
  if v then
    return (tonumber(v) or 0) * (wMap["Critical Strike"] or 0), 0, true
  end
  v = match(txt, "^使你的法术造成爆击的几率提高([%d%.]+)%%")
  if v then
    return isSpellSpec and ((tonumber(v) or 0) * (wMap["Critical Strike"] or 0)) or 0, 0, true
  end
  v = match(txt, "^使你的近战攻击造成爆击的几率提高([%d%.]+)%%")
  if v then
    return (not isSpellSpec) and ((tonumber(v) or 0) * (wMap["Critical Strike"] or 0)) or 0, 0, true
  end

  if match(txt, "^%+%d+%s*所有魔法抗性") or match(txt, "^%+%d+%s*.-抗性") or match(txt, "抗性提高%d+点") then
    return 0, 0, true
  end

  return 0, 0, false
end

---根据两组已配对目标（1H+OH 或 1H/2H 备选）计算换装损失/激活的套装加成
local function EvaluateSwapSetTransition(setProgress, removedIds, addedIds, specData)
  local lostBase, lostHit = 0, 0
  local gainedBase, gainedHit = 0, 0
  local lostLabels = {}
  local lostUnquantified = false
  local setBonusNext = nil

  for _, spProg in pairs(setProgress or {}) do
    local members = spProg.members
    if type(members) == "table" then
      local removedInSet, addedInSet = 0, 0
      for _, rid in ipairs(removedIds) do
        if rid and rid > 0 and members[rid] then
          removedInSet = removedInSet + 1
        end
      end
      local touchesAdded = false
      for _, aid in ipairs(addedIds) do
        if aid and aid > 0 and members[aid] then
          addedInSet = addedInSet + 1
          touchesAdded = true
        end
      end
      if removedInSet > 0 or addedInSet > 0 then
        local preCount = spProg.equipped or 0
        local postCount = max(0, preCount - removedInSet + addedInSet)
        if postCount ~= preCount then
          local nextActivatedNeed = nil
          for _, b in ipairs(spProg.bonuses or {}) do
            local need = tonumber(b[1]) or 0
            local desc = tostring(b[2] or "")
            if need > 0 then
              if need <= preCount and need > postCount then
                local bBase, bHit, quantifiable = ScoreSetBonusText(desc, specData)
                lostBase = lostBase + bBase
                lostHit = lostHit + bHit
                if not quantifiable then
                  lostUnquantified = true
                end
                tinsert(lostLabels, format("【%s】%d件套(%s)", spProg.name or spProg.id or "套装", need, desc))
              elseif need > preCount and need <= postCount then
                local bBase, bHit = ScoreSetBonusText(desc, specData)
                gainedBase = gainedBase + bBase
                gainedHit = gainedHit + bHit
                if touchesAdded and (not nextActivatedNeed or need < nextActivatedNeed) then
                  nextActivatedNeed = need
                end
              end
            end
          end
          if nextActivatedNeed and not setBonusNext then
            setBonusNext = format("再拿即激活【%s】%d件套", spProg.name or spProg.id or "套装", nextActivatedNeed)
          end
        end
      end
    end
  end

  return {
    lostBase = lostBase,
    lostHit = lostHit,
    gainedBase = gainedBase,
    gainedHit = gainedHit,
    lostLabels = lostLabels,
    lostText = (#lostLabels > 0) and tconcat(lostLabels, "、") or nil,
    lostUnquantified = lostUnquantified,
    setBonusNext = setBonusNext,
  }
end

local function CountDualSlotGroup(slots, keyA, keyB)
  local counts = {}
  local a = tonumber(slots and slots[keyA]) or 0
  local b = tonumber(slots and slots[keyB]) or 0
  if a > 0 then counts[a] = (counts[a] or 0) + 1 end
  if b > 0 then counts[b] = (counts[b] or 0) + 1 end
  return counts
end

local function HasWeaponDps(item)
  return type(item) == "table" and type(item.statStr) == "string" and find(item.statStr, "每秒伤害", 1, true) ~= nil
end

local function EvaluateSlotAlts(ctx)
  local bisData = ctx.bisData
  local build = ctx.build
  local def = ctx.def
  local targetId = ctx.targetId
  local targetItem = ctx.targetItem
  local currentId = ctx.currentId
  local hasGearData = ctx.hasGearData
  local isPhysicalSpec = ctx.isPhysicalSpec
  local paired2hSwap = ctx.paired2hSwap
  local isPairedSlot = ctx.isPairedSlot
  local targetIs2H = ctx.targetIs2H
  local targetEstimated = ctx.targetEstimated
  local effCurrentEst = ctx.effCurrentEst
  local effTargetEst = ctx.effTargetEst
  local cannotCompare = ctx.cannotCompare
  local effTargetScore = ctx.effTargetScore
  local targetIlvl = ctx.targetIlvl
  local targetQuality = ctx.targetQuality
  local mainHandBase = ctx.mainHandBase
  local mainHandHit = ctx.mainHandHit
  local mainHandEst = ctx.mainHandEst
  local hasOh = ctx.hasOh
  local offHandHit = ctx.offHandHit
  local ohBaseVal = ctx.ohBaseVal
  local ohEstVal = ctx.ohEstVal
  local ohIlvl = ctx.ohIlvl
  local ohQuality = ctx.ohQuality
  local currentBaseScore = ctx.currentBaseScore
  local currentHit = ctx.currentHit
  local primaryFullNet = ctx.primaryFullNet
  local primaryLostUnquantified = ctx.primaryLostUnquantified
  local setProgress = ctx.setProgress
  local equipped = ctx.equipped
  local totalCurrentHit = ctx.totalCurrentHit
  local canApplyHitCap = ctx.canApplyHitCap
  local hitCap = ctx.hitCap
  local hitWeight = ctx.hitWeight
  local bagItems = ctx.bagItems
  local bankItems = ctx.bankItems
  local targetWeaponSlot = (def.key == "Weapon" or def.key == "Ranged")
  local canCompareWeaponNets = (def.key == "Weapon") and hasGearData
    and not (isPairedSlot and (paired2hSwap.combEst or paired2hSwap.eqEst))
    and not (not isPairedSlot and (targetEstimated or mainHandEst or (targetIs2H and ohEstVal)))

  local altList = build.altsBySlot[def.altKey or def.key] or {}
  local altEntries = {}
  for idx, aid in ipairs(altList) do
    local ait = getById(bisData.items, aid)
    if ait then
      local ascore, aest, ailvl, aquality, abase, ahit = Bis.ScoreItem(aid, nil, build.specData)
      local isAlt2H = (ait.is2H == 1)
      local deltaFromTarget
      local deltaEstimated = false
      local altCannotCompare = false
      if canApplyHitCap and not aest and not targetEstimated then
        local altReplacedHit = (def.key == "Weapon")
          and (mainHandHit + ((isAlt2H and hasOh) and (offHandHit or 0) or 0))
          or (currentHit or 0)
        local altBaseHit = max(0, totalCurrentHit - altReplacedHit)
        local effAltHit = max(0, min(hitCap, altBaseHit + (ahit or 0)) - altBaseHit)
        ascore = abase + effAltHit * hitWeight
      end

      if isPairedSlot and def.key == "OffHand" then
        if not paired2hSwap.ohEst and not aest and (canCompareWeaponNets or not paired2hSwap.mhEst) then
          local pBaseHit = max(0, totalCurrentHit - paired2hSwap.eqHit)
          if canCompareWeaponNets and not cannotCompare then
            local altTrans = EvaluateSwapSetTransition(setProgress, { equipped.Weapon }, { paired2hSwap.mhId, aid }, build.specData)
            local baseNoBoth = max(0, totalCurrentHit - paired2hSwap.eqHit - altTrans.lostHit)
            local altCombHit = paired2hSwap.mhHit + (ahit or 0)
            local altOldEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + paired2hSwap.eqHit + altTrans.lostHit) - baseNoBoth) or (paired2hSwap.eqHit + altTrans.lostHit)
            local altNewEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + altCombHit + altTrans.gainedHit) - baseNoBoth) or (altCombHit + altTrans.gainedHit)
            local altNet = (paired2hSwap.mhBase + abase - paired2hSwap.eqBase) + (altTrans.gainedBase - altTrans.lostBase) + (altNewEff - altOldEff) * hitWeight
            deltaFromTarget = primaryFullNet - altNet
            if altTrans.lostUnquantified ~= primaryLostUnquantified then deltaEstimated = true end
          else
            local tgtCombHit = paired2hSwap.mhHit + paired2hSwap.ohHit
            local altCombHit = paired2hSwap.mhHit + (ahit or 0)
            local tgtEffHit = canApplyHitCap and max(0, min(hitCap, pBaseHit + tgtCombHit) - pBaseHit) or tgtCombHit
            local altEffHit = canApplyHitCap and max(0, min(hitCap, pBaseHit + altCombHit) - pBaseHit) or altCombHit
            local tgtCombScore = paired2hSwap.mhBase + paired2hSwap.ohBase + tgtEffHit * hitWeight
            local altCombScore = paired2hSwap.mhBase + abase + altEffHit * hitWeight
            deltaFromTarget = tgtCombScore - altCombScore
          end
        else
          local ohUnit = EstimateItemPower(paired2hSwap.ohIlvl, paired2hSwap.ohQ)
          local altUnit = EstimateItemPower(ailvl, aquality)
          if ohUnit and altUnit then
            deltaFromTarget = ohUnit - altUnit
          else
            altCannotCompare = true
          end
          deltaEstimated = true
        end
      elseif isPairedSlot and def.key == "Weapon" then
        if canCompareWeaponNets and not cannotCompare and not aest then
          local altAddedIds = isAlt2H and { aid } or { aid, paired2hSwap.ohId }
          local altTrans = EvaluateSwapSetTransition(setProgress, { equipped.Weapon }, altAddedIds, build.specData)
          local baseNoBoth = max(0, totalCurrentHit - paired2hSwap.eqHit - altTrans.lostHit)
          local altCombBase = isAlt2H and abase or (abase + paired2hSwap.ohBase)
          local altCombHit = isAlt2H and (ahit or 0) or ((ahit or 0) + paired2hSwap.ohHit)
          local altOldEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + paired2hSwap.eqHit + altTrans.lostHit) - baseNoBoth) or (paired2hSwap.eqHit + altTrans.lostHit)
          local altNewEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + altCombHit + altTrans.gainedHit) - baseNoBoth) or (altCombHit + altTrans.gainedHit)
          local altNet = (altCombBase - paired2hSwap.eqBase) + (altTrans.gainedBase - altTrans.lostBase) + (altNewEff - altOldEff) * hitWeight
          deltaFromTarget = primaryFullNet - altNet
          if altTrans.lostUnquantified ~= primaryLostUnquantified then deltaEstimated = true end
        else
          local mhUnit = EstimateItemPower(paired2hSwap.mhIlvl, paired2hSwap.mhQ)
          local ohUnit = EstimateItemPower(paired2hSwap.ohIlvl, paired2hSwap.ohQ)
          local altUnit = EstimateItemPower(ailvl, aquality)
          if mhUnit and altUnit and ((not isAlt2H) or ohUnit) then
            deltaFromTarget = isAlt2H and ((mhUnit + ohUnit) - altUnit) or (mhUnit - altUnit)
          else
            altCannotCompare = true
          end
          deltaEstimated = true
        end
      elseif hasGearData and not cannotCompare and not effCurrentEst and not effTargetEst and not aest and not (def.key == "Weapon" and isAlt2H and hasOh and ohEstVal) then
        local altNet
        local altUnq = false
        local altHitDelta
        if aid == currentId and not (def.key == "Weapon" and isAlt2H and hasOh) then
          altNet = 0
        else
          local altRemovedIds = {}
          if currentId > 0 then tinsert(altRemovedIds, currentId) end
          if def.key == "Weapon" and isAlt2H and hasOh and (equipped.OffHand or 0) > 0 then
            tinsert(altRemovedIds, equipped.OffHand)
          end
          local altRemBase = (def.key == "Weapon") and (mainHandBase + ((isAlt2H and hasOh) and ohBaseVal or 0)) or (currentBaseScore or 0)
          local altRemHit = (def.key == "Weapon") and (mainHandHit + ((isAlt2H and hasOh) and (offHandHit or 0) or 0)) or (currentHit or 0)
          local altTrans = EvaluateSwapSetTransition(setProgress, altRemovedIds, { aid }, build.specData)
          altUnq = altTrans.lostUnquantified
          local baseNoBoth = max(0, totalCurrentHit - altRemHit - altTrans.lostHit)
          local altOldEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + altRemHit + altTrans.lostHit) - baseNoBoth) or (altRemHit + altTrans.lostHit)
          local altNewEff = canApplyHitCap and max(0, min(hitCap, baseNoBoth + (ahit or 0) + altTrans.gainedHit) - baseNoBoth) or ((ahit or 0) + altTrans.gainedHit)
          altNet = (abase - altRemBase) + (altTrans.gainedBase - altTrans.lostBase) + (altNewEff - altOldEff) * hitWeight
          altHitDelta = ((ahit or 0) + altTrans.gainedHit) - (altRemHit + altTrans.lostHit)
        end
        deltaFromTarget = primaryFullNet - altNet
        if altUnq ~= primaryLostUnquantified then deltaEstimated = true end
        -- 天赋命中未知（canApplyHitCap 为假）时，命中上限可能吃掉一部分命中收益。
        -- 两套换装计入的命中量相同时，上限对双方影响一致、分差不变；只有不同才标为估算。
        if not deltaEstimated and not canApplyHitCap and hitWeight > 0 and altHitDelta ~= nil then
          local primaryHitDelta = isPairedSlot and (paired2hSwap.combHit - paired2hSwap.eqHit)
            or ((targetHit or 0) - (currentHit or 0))
          if altHitDelta ~= primaryHitDelta then deltaEstimated = true end
        end
      elseif def.key == "Weapon" and hasGearData and (targetEstimated or aest or mainHandEst or (targetIs2H and hasOh and ohEstVal) or (isAlt2H and hasOh and ohEstVal)) then
        local tgtUnit = EstimateItemPower(targetIlvl, targetQuality)
        local altUnit = EstimateItemPower(ailvl, aquality)
        local needsOh = hasOh and (targetIs2H ~= isAlt2H)
        local curOhUnit = needsOh and EstimateItemPower(ohIlvl, ohQuality) or 0
        if tgtUnit and altUnit and (not needsOh or curOhUnit) then
          deltaFromTarget = tgtUnit - altUnit - ((targetIs2H and hasOh) and curOhUnit or 0) + ((isAlt2H and hasOh) and curOhUnit or 0)
        else
          altCannotCompare = true
        end
        deltaEstimated = true
      elseif not targetEstimated and not aest then
        deltaFromTarget = effTargetScore - ascore
      else
        local tgtUnit = EstimateItemPower(targetIlvl, targetQuality)
        local altUnit = EstimateItemPower(ailvl, aquality)
        if tgtUnit and altUnit then
          deltaFromTarget = tgtUnit - altUnit
        else
          altCannotCompare = true
        end
        deltaEstimated = true
      end

      local altWeaponStatsOnly = isPhysicalSpec and targetWeaponSlot and (not altCannotCompare) and (not deltaEstimated)
        and (HasWeaponDps(targetItem) or HasWeaponDps(ait))
      local asrc = GetItemSourceForFaction(ait, build.faction)
      tinsert(altEntries, {
        id = aid,
        rank = idx,
        snapshotRank = idx,
        item = ait,
        score = ascore,
        deltaFromTarget = deltaFromTarget,
        deltaEstimated = deltaEstimated,
        cannotCompare = altCannotCompare,
        weaponStatsOnly = altWeaponStatsOnly,
        src = asrc,
        srcType = ClassifySourceType(asrc, build.anchorBandKey),
        inBag = (bagItems[aid] or 0) > 0,
        inBank = bankItems[aid] == true,
      })
    end
  end

  tsort(altEntries, function(a, b)
    local tierA = a.cannotCompare and 3 or (a.deltaEstimated and 2 or 1)
    local tierB = b.cannotCompare and 3 or (b.deltaEstimated and 2 or 1)
    if tierA ~= tierB then return tierA < tierB end
    if tierA < 3 then
      local da = tonumber(a.deltaFromTarget) or 0
      local db = tonumber(b.deltaFromTarget) or 0
      if abs(da - db) > 1e-6 then return da < db end
    end
    return a.snapshotRank < b.snapshotRank
  end)

  local equippedAltRank = nil
  for sortedIdx, ae in ipairs(altEntries) do
    ae.rank = sortedIdx
    if currentId == ae.id and ae.id ~= targetId then
      equippedAltRank = sortedIdx
    end
  end
  return altEntries, equippedAltRank
end

---分析当前角色装备与目标 BiS 差距，产出推荐列表、全槽位清单、副本收益排行与即将解锁预告
function Bis.Analyse(opts)
  opts = opts or {}
  local bisData = GetBisData()
  local build, err = Bis.ResolveTargetBuild(opts)
  if not build then
    return nil, err
  end

  local crossClassPreview = false
  local gear = opts.gearOverride
  if not gear then
    local playerClassKey = nil
    if _G.UnitClass then
      local _, ck = _G.UnitClass("player")
      playerClassKey = ck
    end
    if playerClassKey and build.classKey and playerClassKey ~= build.classKey then
      crossClassPreview = true
      gear = { hasGearData = false, equipped = {}, equippedLinks = {}, bagItems = {}, bankItems = {} }
    else
      gear = Bis.ScanPlayerGear()
    end
  end
  local equipped = gear.equipped or {}
  local equippedLinks = gear.equippedLinks or {}
  local bagItems = gear.bagItems or {}
  local bankItems = gear.bankItems or {}
  local hasGearData = gear.hasGearData == true
  local isPhysicalSpec = (tonumber(build.specData.spellHit) or 0) ~= 1

  -- 1. 双戒指 / 双饰品配对
  local bisSlots = {}
  for k, v in pairs(build.bisSlots) do bisSlots[k] = v end
  bisSlots.Finger1, bisSlots.Finger2 = PairDualSlots(
    "Finger1", "Finger2",
    bisSlots.Finger1 or 0, bisSlots.Finger2 or 0,
    equipped, bagItems, bankItems
  )
  bisSlots.Trinket1, bisSlots.Trinket2 = PairDualSlots(
    "Trinket1", "Trinket2",
    bisSlots.Trinket1 or 0, bisSlots.Trinket2 or 0,
    equipped, bagItems, bankItems
  )

  -- 判断目标武器与当前已穿戴武器是否为双手武器
  local targetWeaponId = bisSlots.Weapon or 0
  local targetWeaponItem = targetWeaponId > 0 and getById(bisData.items, targetWeaponId) or nil
  local targetIs2H = (targetWeaponItem and targetWeaponItem.is2H == 1) or false

  local equippedWeaponId = equipped.Weapon or 0
  local equippedWeaponItem = equippedWeaponId > 0 and getById(bisData.items, equippedWeaponId) or nil
  local equippedIs2H = false
  if equippedWeaponItem and equippedWeaponItem.is2H == 1 then
    equippedIs2H = true
  elseif equippedWeaponId > 0 then
    local wInfo = GetClientItemInfo(equippedWeaponId, equippedLinks.Weapon)
    if wInfo and wInfo.equipLoc == "INVTYPE_2HWEAPON" then
      equippedIs2H = true
    end
  end

  -- 2. 统计各套装当前进度（含已装备 + 目标）
  local setProgress = {}
  for setId, setDef in pairs(bisData.sets or {}) do
    local eqCount, ownCount, tgtCount = 0, 0, 0
    local itemMember = {}
    for _, mid in ipairs(setDef.items or {}) do
      itemMember[tonumber(mid)] = true
    end
    for _, def in ipairs(SLOT_DEFS) do
      local eqId = equipped[def.key] or 0
      if eqId > 0 and itemMember[eqId] then eqCount = eqCount + 1 end
      local tId = bisSlots[def.key] or 0
      if tId > 0 and itemMember[tId] then tgtCount = tgtCount + 1 end
    end
    for mid in pairs(itemMember) do
      if bagItems[mid] or bankItems[mid] then
        ownCount = ownCount + 1
      end
    end
    if tgtCount > 0 or eqCount > 0 then
      local nextBonusNeed, nextBonusDesc
      for _, b in ipairs(setDef.bonuses or {}) do
        local need = tonumber(b[1]) or 0
        if need > eqCount then
          nextBonusNeed = need
          nextBonusDesc = b[2]
          break
        end
      end
      setProgress[tostring(setId)] = {
        id = tostring(setId),
        name = setDef.n,
        total = setDef.total or #(setDef.items or {}),
        equipped = eqCount,
        owned = ownCount,
        target = tgtCount,
        nextNeed = nextBonusNeed,
        nextDesc = nextBonusDesc,
        bonuses = setDef.bonuses or {},
        members = itemMember,
      }
    end
  end

  -- 预扫描当前已穿戴装备的总命中，用于判断命中上限是否已满
  local equippedHitTotal = 0
  local allEquippedHitKnown = true
  local hitWeight = tonumber(build.specData.hitWeight) or 0
  local specTalentHit = tonumber(build.specData.talentHit) or 0
  local talentHit, talentHitKnown = 0, false
  if opts.talentHit ~= nil then
    talentHit = tonumber(opts.talentHit) or 0
    talentHitKnown = true
  elseif specTalentHit <= 0 then
    talentHit = 0
    talentHitKnown = true
  end
  local hitCap = Bis.ResolveHitCap(build.specData, build.level, build.anchorBandKey)
  local slotEquippedScoreCache = {}
  if hasGearData then
    for _, def in ipairs(SLOT_DEFS) do
      local eqId = equipped[def.key] or 0
      if eqId > 0 then
        local sc, est, il, q, baseSc, hAmt, hKnown = Bis.ScoreItem(eqId, equippedLinks[def.key], build.specData)
        slotEquippedScoreCache[def.key] = {
          score = sc, estimated = est, ilvl = il, quality = q,
          baseScore = baseSc, hit = hAmt or 0, hitKnown = hKnown,
        }
        if hKnown then
          equippedHitTotal = equippedHitTotal + (hAmt or 0)
        else
          allEquippedHitKnown = false
        end
      end
    end
  end
  local activeSetHitTotal = 0
  if hasGearData then
    for _, spProg in pairs(setProgress) do
      for _, b in ipairs(spProg.bonuses or {}) do
        local need = tonumber(b[1]) or 0
        if need > 0 and need <= (spProg.equipped or 0) then
          local _, bHit = ScoreSetBonusText(b[2], build.specData)
          activeSetHitTotal = activeSetHitTotal + (bHit or 0)
        end
      end
    end
  end
  local totalCurrentHit = equippedHitTotal + activeSetHitTotal + talentHit
  local gearAloneCapped = (hasGearData and allEquippedHitKnown and hitCap ~= nil and (equippedHitTotal + activeSetHitTotal) >= hitCap)
  local canApplyHitCap = (hasGearData and allEquippedHitKnown and hitCap ~= nil and hitWeight > 0 and (talentHitKnown or gearAloneCapped))

  -- 若当前装备双手武器且目标为单手+副手，整组比较（单手+副手 vs 已装备双手武器），避免主副手单独输给双手导致漏推荐
  local paired2hSwap = nil
  if hasGearData and equippedIs2H and not targetIs2H and (bisSlots.Weapon or 0) > 0 and (bisSlots.OffHand or 0) > 0 then
    local pMhId, pOhId = bisSlots.Weapon, bisSlots.OffHand
    local mhItem = getById(bisData.items, pMhId)
    local ohItem = getById(bisData.items, pOhId)
    local mhSrc = GetItemSourceForFaction(mhItem, build.faction)
    local ohSrc = GetItemSourceForFaction(ohItem, build.faction)
    local mhReqLv = (mhItem and tonumber(mhItem.reqLv)) or (mhSrc and tonumber(mhSrc.lv)) or 0
    local ohReqLv = (ohItem and tonumber(ohItem.reqLv)) or (ohSrc and tonumber(ohSrc.lv)) or 0
    local mhInBag = (bagItems[pMhId] or 0) > 0
    local ohInBag = (bagItems[pOhId] or 0) > 0
    local mhOwned = mhInBag or (bankItems[pMhId] == true)
    local ohOwned = ohInBag or (bankItems[pOhId] == true)
    local mhLvOk = (mhReqLv == 0) or (build.level >= mhReqLv)
    local ohLvOk = (ohReqLv == 0) or (build.level >= ohReqLv)
    local _, mhEst, mhIl, mhQ, mhBase, mhHit = Bis.ScoreItem(pMhId, nil, build.specData)
    local _, ohEst, ohIl, ohQ, ohBase, ohHit = Bis.ScoreItem(pOhId, nil, build.specData)
    local eqW = slotEquippedScoreCache.Weapon or {}
    paired2hSwap = {
      mhId = pMhId,
      ohId = pOhId,
      mhItem = mhItem,
      ohItem = ohItem,
      mhReqLv = mhReqLv,
      ohReqLv = ohReqLv,
      mhOwned = mhOwned,
      ohOwned = ohOwned,
      mhLvOk = mhLvOk,
      ohLvOk = ohLvOk,
      pairReadyToEquip = mhOwned and ohOwned and mhLvOk and ohLvOk,
      pairBothInBag = mhInBag and ohInBag,
      mhBase = mhBase or 0,
      mhHit = mhHit or 0,
      mhEst = mhEst,
      mhIlvl = mhIl or 0,
      mhQ = mhQ or 1,
      ohBase = ohBase or 0,
      ohHit = ohHit or 0,
      ohEst = ohEst,
      ohIlvl = ohIl or 0,
      ohQ = ohQ or 1,
      combBase = (mhBase or 0) + (ohBase or 0),
      combHit = (mhHit or 0) + (ohHit or 0),
      combEst = mhEst or ohEst,
      eqBase = eqW.baseScore or eqW.score or 0,
      eqScore = eqW.score or 0,
      eqHit = eqW.hit or 0,
      eqEst = eqW.estimated,
      eqIlvl = eqW.ilvl or 0,
      eqQ = eqW.quality or 1,
    }
  end

  -- 3. 逐槽评估差距与推荐原因
  local bySlot = {}
  local recommendations = {}
  local completedSlots = {}
  local dungeonBuckets = {}

  local bisCount, ownedBagCount, upgradeCount, emptyCount, noUpgradeCount = 0, 0, 0, 0, 0
  local sourceFilter = opts.sourceFilter or "all"
  local qLower = (opts.query and opts.query ~= "") and lower(opts.query) or nil

  for _, def in ipairs(SLOT_DEFS) do
    local targetId = bisSlots[def.key] or 0
    local skipTwoHandOffhand = (def.key == "OffHand" and targetIs2H)

    if targetId > 0 and not skipTwoHandOffhand then
      local targetItem = getById(bisData.items, targetId)
      local src = GetItemSourceForFaction(targetItem, build.faction)
      local groupKey = src and src.g or nil
      local groupObj = groupKey and bisData.groups and bisData.groups[groupKey] or nil
      local groupName = (groupObj and groupObj.n) or ""
      local srcType = ClassifySourceType(src, build.anchorBandKey)
      local chain = ResolveChain(bisData, targetId, build.faction)
      local questId = src and src.q or (chain and chain.steps and chain.steps[#chain.steps] and chain.steps[#chain.steps].id)
      local questCompleted = questId and CheckQuestCompleted(questId) or false

      local slotZh = (targetItem and targetItem.slot == "Relic") and "圣物" or def.zh
      local currentId = equipped[def.key] or 0
      local currentLink = equippedLinks[def.key]
      local currentItem = currentId > 0 and getById(bisData.items, currentId) or nil
      local currentName = (currentItem and currentItem.n) or (currentLink and match(currentLink, "%[(.-)%]")) or nil
      if not currentName and currentId > 0 then
        local ci = GetClientItemInfo(currentId, currentLink)
        currentName = (ci and ci.name) or ("物品 #" .. tostring(currentId))
      end

      local targetScore, targetEstimated, targetIlvl, targetQuality, targetBaseScore, targetHit = Bis.ScoreItem(targetId, nil, build.specData)
      local currentScore, currentEstimated, currentIlvl, currentQuality, currentBaseScore, currentHit = 0, false, 0, 0, 0, 0
      if currentId > 0 then
        local cachedEq = slotEquippedScoreCache[def.key]
        if cachedEq then
          currentScore = cachedEq.score
          currentEstimated = cachedEq.estimated
          currentIlvl = cachedEq.ilvl
          currentQuality = cachedEq.quality
          currentBaseScore = cachedEq.baseScore
          currentHit = cachedEq.hit
        else
          currentScore, currentEstimated, currentIlvl, currentQuality, currentBaseScore, currentHit = Bis.ScoreItem(currentId, currentLink, build.specData)
        end
      end
      local mainHandBase = currentBaseScore or 0
      local mainHandHit = currentHit or 0
      local mainHandEst = currentEstimated
      local hasOh = (equipped.OffHand or 0) > 0
      local offHandHit = 0
      local ohIlvl, ohQuality = 0, 0
      local ohScoreVal, ohBaseVal, ohEstVal = 0, 0, false
      local hasReplacedOffHand = false
      if def.key == "Weapon" and hasOh then
        local ohCached = slotEquippedScoreCache.OffHand
        if ohCached then
          ohScoreVal, ohEstVal, ohIlvl, ohQuality, ohBaseVal, offHandHit = ohCached.score, ohCached.estimated, ohCached.ilvl, ohCached.quality, ohCached.baseScore or ohCached.score, ohCached.hit or 0
        else
          ohScoreVal, ohEstVal, ohIlvl, ohQuality, ohBaseVal, offHandHit = Bis.ScoreItem(equipped.OffHand, equippedLinks.OffHand, build.specData)
          ohBaseVal = ohBaseVal or ohScoreVal
        end
        if targetIs2H then
          hasReplacedOffHand = true
          currentScore = currentScore + ohScoreVal
          currentBaseScore = mainHandBase + ohBaseVal
          currentHit = mainHandHit + (offHandHit or 0)
          currentEstimated = currentEstimated or ohEstVal
        end
      end

      local isPairedSlot = (paired2hSwap ~= nil) and (def.key == "Weapon" or def.key == "OffHand")
      local hitCappedNote = false
      local hitUncappedEstimate = false
      local effTargetScore = targetScore
      local effCurrentScore = currentScore
      local itemOnlyHitDelta = 0
      if isPairedSlot then
        effTargetScore = paired2hSwap.combBase + paired2hSwap.combHit * hitWeight
        effCurrentScore = paired2hSwap.eqScore
        if hitWeight > 0 and (paired2hSwap.combHit > 0 or paired2hSwap.eqHit > 0) then
          if canApplyHitCap and not paired2hSwap.combEst and not paired2hSwap.eqEst then
            local baseHit = max(0, totalCurrentHit - paired2hSwap.eqHit)
            local effCurHit = max(0, min(hitCap, baseHit + paired2hSwap.eqHit) - baseHit)
            local effTgtHit = max(0, min(hitCap, baseHit + paired2hSwap.combHit) - baseHit)
            effTargetScore = paired2hSwap.combBase + effTgtHit * hitWeight
            effCurrentScore = paired2hSwap.eqBase + effCurHit * hitWeight
            itemOnlyHitDelta = (effTgtHit - effCurHit) * hitWeight
            if paired2hSwap.combHit > effTgtHit then
              hitCappedNote = true
            end
          elseif hasGearData and not paired2hSwap.combEst and not paired2hSwap.eqEst then
            hitUncappedEstimate = true
            itemOnlyHitDelta = (paired2hSwap.combHit - paired2hSwap.eqHit) * hitWeight
          end
        end
      elseif hitWeight > 0 and ((targetHit or 0) > 0 or (currentHit or 0) > 0) then
        if canApplyHitCap and not targetEstimated and not currentEstimated then
          local baseHit = max(0, totalCurrentHit - (currentHit or 0))
          local effCurHit = max(0, min(hitCap, baseHit + (currentHit or 0)) - baseHit)
          local effTgtHit = max(0, min(hitCap, baseHit + (targetHit or 0)) - baseHit)
          effTargetScore = targetBaseScore + effTgtHit * hitWeight
          effCurrentScore = currentBaseScore + effCurHit * hitWeight
          itemOnlyHitDelta = (effTgtHit - effCurHit) * hitWeight
          if (targetHit or 0) > effTgtHit then
            hitCappedNote = true
          end
        elseif hasGearData and not targetEstimated and not currentEstimated then
          hitUncappedEstimate = true
          itemOnlyHitDelta = ((targetHit or 0) - (currentHit or 0)) * hitWeight
        end
      end

      local targetNetForAlts = effTargetScore - effCurrentScore

      local status
      local reqLv = (targetItem and tonumber(targetItem.reqLv)) or (src and tonumber(src.lv)) or 0
      local singleCanEquipNow = (reqLv == 0) or (build.level >= reqLv)
      local pairBlocked = false
      local pairBanked = false
      local pairBlockReason = nil
      local canEquipNow = singleCanEquipNow
      if isPairedSlot then
        -- pairReadyToEquip 只代表「整组已持有且等级够」；是否现在就能换，还要看两件是不是都在背包。
        -- 有一件还在银行时必须先取出来，不能显示「可直接穿戴」。
        local pairOwnedReady = paired2hSwap.pairReadyToEquip == true
        local pairBothInBag = paired2hSwap.pairBothInBag == true
        canEquipNow = pairOwnedReady and pairBothInBag
        pairBanked = pairOwnedReady and not pairBothInBag
        if not pairOwnedReady then
          pairBlocked = true
          local partnerRole = (def.key == "Weapon") and "副手" or "主手"
          local partnerItem = (def.key == "Weapon") and paired2hSwap.ohItem or paired2hSwap.mhItem
          local partnerId = (def.key == "Weapon") and paired2hSwap.ohId or paired2hSwap.mhId
          local partnerName = (partnerItem and partnerItem.n) or ("#" .. tostring(partnerId))
          local partnerOwned = (def.key == "Weapon") and paired2hSwap.ohOwned or paired2hSwap.mhOwned
          local partnerLvOk = (def.key == "Weapon") and paired2hSwap.ohLvOk or paired2hSwap.mhLvOk
          local partnerReqLv = (def.key == "Weapon") and paired2hSwap.ohReqLv or paired2hSwap.mhReqLv
          local parts = {}
          if not singleCanEquipNow then
            tinsert(parts, format("本件需 Lv.%d", reqLv))
          end
          if not partnerOwned then
            tinsert(parts, format("尚缺搭配%s【%s】", partnerRole, partnerName))
          end
          if not partnerLvOk then
            tinsert(parts, format("搭配%s需 Lv.%d", partnerRole, partnerReqLv))
          end
          pairBlockReason = tconcat(parts, "，")
        end
      end
      local effCurrentEst = isPairedSlot and paired2hSwap.eqEst or currentEstimated
      local effTargetEst = isPairedSlot and paired2hSwap.combEst or targetEstimated
      local scoreEstimated = effCurrentEst or effTargetEst or hitUncappedEstimate

      if currentId == targetId then
        status = "equipped_bis"
        bisCount = bisCount + 1
      elseif (bagItems[targetId] or 0) > 0 then
        status = "in_bag"
        ownedBagCount = ownedBagCount + 1
      elseif bankItems[targetId] then
        status = "in_bank"
        ownedBagCount = ownedBagCount + 1
      elseif currentId == 0 and hasGearData and not (def.key == "OffHand" and equippedIs2H) then
        status = "empty_slot"
        emptyCount = emptyCount + 1
        upgradeCount = upgradeCount + 1
      else
        status = "upgrade"
      end

      local deltaScore = 0
      local higherIlvlCurrent = false
      local cannotCompare = false
      if isPairedSlot then
        if not paired2hSwap.combEst and not paired2hSwap.eqEst then
          deltaScore = targetNetForAlts
        else
          local mhUnit = EstimateItemPower(paired2hSwap.mhIlvl, paired2hSwap.mhQ)
          local ohUnit = EstimateItemPower(paired2hSwap.ohIlvl, paired2hSwap.ohQ)
          local eqUnit = EstimateItemPower(paired2hSwap.eqIlvl, paired2hSwap.eqQ)
          if not mhUnit or not ohUnit or not eqUnit then
            cannotCompare = true
            deltaScore = 0
          else
            local estDiff = (mhUnit + ohUnit) - eqUnit
            deltaScore = (estDiff > 0) and max(1, estDiff) or estDiff
          end
        end
      elseif currentId == 0 then
        deltaScore = max(1, effTargetScore)
      elseif not currentEstimated and not targetEstimated then
        deltaScore = targetNetForAlts
      else
        -- 任一装备缺少属性只能估算时，按目标自身估值对比当前被替换的全部装备（不因副手而加倍双手目标分）
        local tgtUnit = EstimateItemPower(targetIlvl, targetQuality)
        local curMainUnit = EstimateItemPower(currentIlvl, currentQuality)
        local curOhUnit = 0
        if hasReplacedOffHand then
          curOhUnit = EstimateItemPower(ohIlvl, ohQuality)
        end
        if not tgtUnit or not curMainUnit or (hasReplacedOffHand and not curOhUnit) then
          cannotCompare = true
          deltaScore = 0
        else
          local estDiff = tgtUnit - (curMainUnit + (hasReplacedOffHand and curOhUnit or 0))
          deltaScore = (estDiff > 0) and max(1, estDiff) or estDiff
          higherIlvlCurrent = (not hasReplacedOffHand) and ((currentIlvl or 0) > (targetIlvl or 0)) and (deltaScore <= 0)
        end
      end

      local setBonusNext = nil
      local setBonusLost = nil
      local setBonusLostUnquantified = false
      if hasGearData and status ~= "equipped_bis" then
        local removedIds = {}
        local addedIds = {}
        if isPairedSlot then
          if (equipped.Weapon or 0) > 0 then tinsert(removedIds, equipped.Weapon) end
          if (paired2hSwap.mhId or 0) > 0 then tinsert(addedIds, paired2hSwap.mhId) end
          if (paired2hSwap.ohId or 0) > 0 then tinsert(addedIds, paired2hSwap.ohId) end
        else
          if currentId > 0 then tinsert(removedIds, currentId) end
          if hasReplacedOffHand and (equipped.OffHand or 0) > 0 then tinsert(removedIds, equipped.OffHand) end
          if targetId > 0 then tinsert(addedIds, targetId) end
        end
        local stTrans = EvaluateSwapSetTransition(setProgress, removedIds, addedIds, build.specData)
        setBonusNext = stTrans.setBonusNext
        setBonusLost = stTrans.lostText
        if not cannotCompare and not effCurrentEst and not effTargetEst then
          local setHitDelta = 0
          if hitWeight > 0 and (stTrans.lostHit > 0 or stTrans.gainedHit > 0) then
            local remItemHit = isPairedSlot and paired2hSwap.eqHit or (currentHit or 0)
            local addItemHit = isPairedSlot and paired2hSwap.combHit or (targetHit or 0)
            if canApplyHitCap then
              local baseHitNoBoth = max(0, totalCurrentHit - remItemHit - stTrans.lostHit)
              local finalRawNewHit = baseHitNoBoth + addItemHit + stTrans.gainedHit
              local combOldEff = max(0, min(hitCap, baseHitNoBoth + remItemHit + stTrans.lostHit) - baseHitNoBoth)
              local combNewEff = max(0, min(hitCap, finalRawNewHit) - baseHitNoBoth)
              setHitDelta = (combNewEff - combOldEff) * hitWeight - itemOnlyHitDelta
              hitCappedNote = ((addItemHit + stTrans.gainedHit) > 0) and (finalRawNewHit > hitCap)
            else
              setHitDelta = (stTrans.gainedHit - stTrans.lostHit) * hitWeight
              hitUncappedEstimate = true
              scoreEstimated = true
            end
          end
          deltaScore = deltaScore + (stTrans.gainedBase - stTrans.lostBase) + setHitDelta
        end
        if stTrans.lostUnquantified or (stTrans.lostText and (effCurrentEst or effTargetEst)) then
          setBonusLostUnquantified = true
          scoreEstimated = true
        end
      end

      local primaryFullNet = (status == "equipped_bis") and 0 or deltaScore
      local altEntries, equippedAltRank = EvaluateSlotAlts({
        bisData = bisData,
        build = build,
        def = def,
        targetId = targetId,
        targetItem = targetItem,
        currentId = currentId,
        hasGearData = hasGearData,
        isPhysicalSpec = isPhysicalSpec,
        paired2hSwap = paired2hSwap,
        isPairedSlot = isPairedSlot,
        targetIs2H = targetIs2H,
        targetEstimated = targetEstimated,
        effCurrentEst = effCurrentEst,
        effTargetEst = effTargetEst,
        cannotCompare = cannotCompare,
        effTargetScore = effTargetScore,
        targetIlvl = targetIlvl,
        targetQuality = targetQuality,
        mainHandBase = mainHandBase,
        mainHandHit = mainHandHit,
        mainHandEst = mainHandEst,
        hasOh = hasOh,
        offHandHit = offHandHit,
        ohBaseVal = ohBaseVal,
        ohEstVal = ohEstVal,
        ohIlvl = ohIlvl,
        ohQuality = ohQuality,
        currentBaseScore = currentBaseScore,
        currentHit = currentHit,
        primaryFullNet = primaryFullNet,
        primaryLostUnquantified = setBonusLostUnquantified,
        setProgress = setProgress,
        equipped = equipped,
        totalCurrentHit = totalCurrentHit,
        canApplyHitCap = canApplyHitCap,
        hitCap = hitCap,
        hitWeight = hitWeight,
        bagItems = bagItems,
        bankItems = bankItems,
      })
      if status == "upgrade" and equippedAltRank then
        status = "equipped_alt"
      end

      local weaponStatsOnly = isPhysicalSpec and (def.key == "Weapon" or def.key == "Ranged")
        and (not cannotCompare) and (not effCurrentEst) and (not effTargetEst)
        and (HasWeaponDps(targetItem) or HasWeaponDps(currentItem))

      -- 非空槽（含双手拆分为主副手时被替换的主手），若已算出无实际正收益（区分不可比较与未计上限估算），统一从待提升列表排除
      local hasReplacedGear = (currentId > 0) or (isPairedSlot and (equipped.Weapon or 0) > 0)
      local isNonPositiveUpgrade = hasGearData and hasReplacedGear and (not cannotCompare) and (not hitUncappedEstimate) and deltaScore <= 0 and not setBonusNext and (not setBonusLostUnquantified or deltaScore <= 0)
      local isNoUpgrade = false
      if hasReplacedGear and status ~= "equipped_bis" and status ~= "in_bag" and status ~= "in_bank" then
        if isNonPositiveUpgrade then
          isNoUpgrade = true
          noUpgradeCount = noUpgradeCount + 1
        else
          upgradeCount = upgradeCount + 1
        end
      elseif status == "upgrade" or status == "equipped_alt" then
        upgradeCount = upgradeCount + 1
      end

      -- 计算套装阈值加权与推荐理由
      local reasons = {}
      local priorityScore = max(0, deltaScore)
      if status == "empty_slot" then
        priorityScore = priorityScore + 500
        tinsert(reasons, "空槽位急需补齐")
      elseif status == "in_bag" then
        if isPairedSlot then
          if canEquipNow then
            priorityScore = priorityScore + 800
            tinsert(reasons, "背包已有整组，可直接穿戴")
          elseif pairBanked then
            -- 两件都已持有、但有一件还在银行：必须先取出，不能显示「可直接穿戴」
            priorityScore = priorityScore + 650
            tinsert(reasons, "背包/银行已有整组，取出即可穿戴")
          else
            priorityScore = priorityScore + 120
            tinsert(reasons, format("背包已有（整组暂不可换：%s）", pairBlockReason or "未满足条件"))
          end
        elseif canEquipNow then
          priorityScore = priorityScore + 800
          tinsert(reasons, "背包已有，可直接穿戴")
        else
          priorityScore = priorityScore + 120
          tinsert(reasons, format("背包已有（Lv.%d 可穿）", reqLv))
        end
      elseif status == "in_bank" then
        if isPairedSlot then
          if canEquipNow or pairBanked then
            priorityScore = priorityScore + 650
            tinsert(reasons, "背包/银行已有整组，取出即可穿戴")
          else
            priorityScore = priorityScore + 100
            tinsert(reasons, format("银行已有（整组暂不可换：%s）", pairBlockReason or "未满足条件"))
          end
        elseif canEquipNow then
          priorityScore = priorityScore + 650
          tinsert(reasons, "银行已有，取出即可穿戴")
        else
          priorityScore = priorityScore + 100
          tinsert(reasons, format("银行已有（Lv.%d 可穿）", reqLv))
        end
      elseif isNoUpgrade then
        if higherIlvlCurrent then
          tinsert(reasons, format("当前装等 %d 高于此阶段推荐 (%d)，无需换装", currentIlvl, targetIlvl))
        elseif currentEstimated or targetEstimated then
          tinsert(reasons, format("当前装备估算评分已不低于推荐目标 (%+.1f分)，无需换装", deltaScore))
        else
          tinsert(reasons, format("当前装备评分已不低于推荐目标 (%+.1f分)，无需换装", deltaScore))
        end
      elseif status == "equipped_alt" then
        tinsert(reasons, format("当前为第 %d 名备选", equippedAltRank))
      end

      if setBonusNext then
        priorityScore = priorityScore + 45
        tinsert(reasons, setBonusNext)
      end
      if setBonusLost then
        if setBonusLostUnquantified then
          tinsert(reasons, format("会失去套装加成：%s（无法量化，单件分差仅供参考）", setBonusLost))
        else
          tinsert(reasons, format("会失去套装加成：%s（已计入净收益）", setBonusLost))
        end
      end

      if cannotCompare then
        tinsert(reasons, "当前被替换装备缺少可估算信息，无法直接比较评分")
      elseif hitCappedNote then
        tinsert(reasons, format("命中已达上限(%d%%)，超出部分不计入提升", hitCap))
      elseif hitUncappedEstimate then
        if allEquippedHitKnown and not talentHitKnown then
          tinsert(reasons, "未读取到角色实际天赋命中，含命中项为未计上限估算")
        else
          tinsert(reasons, "未读取到全部已装备命中，含命中项为未计上限估算")
        end
      end

      if weaponStatsOnly and status ~= "equipped_bis" then
        tinsert(reasons, "武器伤害(DPS)未计入权重，当前分差仅比较附加属性")
      end

      if srcType == "quest" and status ~= "equipped_bis" and status ~= "in_bag" and status ~= "in_bank" and not isNoUpgrade then
        priorityScore = priorityScore + 15
        if questCompleted then
          tinsert(reasons, "关联任务已做过（需确认是否已售/分解）")
        else
          tinsert(reasons, "稳定任务奖励，无需看脸掉落")
        end
      end

      if isPairedSlot then
        if def.key == "Weapon" then
          tinsert(reasons, format("需搭配副手【%s】整组替换当前双手武器", (paired2hSwap.ohItem and paired2hSwap.ohItem.n) or ("#" .. tostring(paired2hSwap.ohId))))
        else
          tinsert(reasons, format("需搭配主手【%s】整组替换当前双手武器", (paired2hSwap.mhItem and paired2hSwap.mhItem.n) or ("#" .. tostring(paired2hSwap.mhId))))
        end
      elseif targetIs2H and def.key == "Weapon" then
        tinsert(reasons, "双手武器（占副手槽）")
      elseif def.key == "OffHand" and currentId == 0 and equippedIs2H then
        tinsert(reasons, "当前持双手武器，需配合单手武器切换")
      end

      local entry = {
        slotKey = def.key,
        slotZh = slotZh,
        invSlot = def.inv,
        status = status,
        noUpgrade = isNoUpgrade,
        currentId = currentId,
        currentLink = currentLink,
        currentName = currentName,
        currentIlvl = currentIlvl,
        currentEstimated = currentEstimated,
        targetEstimated = targetEstimated,
        scoreEstimated = scoreEstimated,
        cannotCompare = cannotCompare,
        higherIlvlCurrent = higherIlvlCurrent,
        targetId = targetId,
        targetItem = targetItem,
        targetScore = effTargetScore,
        deltaScore = deltaScore,
        priorityScore = priorityScore,
        alts = altEntries,
        src = src,
        srcType = srcType,
        groupKey = groupKey,
        groupName = groupName,
        chain = chain,
        questId = questId,
        questCompleted = questCompleted,
        reqLv = reqLv,
        canEquipNow = canEquipNow,
        pairBlocked = pairBlocked,
        pairBanked = pairBanked,
        pairBlockReason = pairBlockReason,
        setBonusNext = setBonusNext,
        setBonusLost = setBonusLost,
        setBonusLostUnquantified = setBonusLostUnquantified,
        weaponStatsOnly = weaponStatsOnly,
        reasons = reasons,
      }

      -- 过滤：来源分类 & 关键词搜索
      local filterOk = (sourceFilter == "all" or srcType == sourceFilter)
      if filterOk and qLower then
        local hay = tconcat({
          slotZh,
          targetItem and targetItem.n or "",
          targetItem and targetItem.statStr or "",
          currentName or "",
          src and src.t or "",
          src and src.s or "",
          groupName,
          chain and chain.qn or "",
        }, " ")
        filterOk = MatchQuery(hay, qLower)
      end

      if filterOk then
        tinsert(bySlot, entry)
        if status == "equipped_bis" then
          tinsert(completedSlots, entry)
        elseif not isNoUpgrade and not ((status == "in_bag" or status == "in_bank") and isNonPositiveUpgrade) then
          tinsert(recommendations, entry)
          if groupKey and find(groupKey, "^dungeon:") and status ~= "in_bag" and status ~= "in_bank" then
            local bucket = dungeonBuckets[groupKey]
            if not bucket then
              local gMeta = bisData.groups and bisData.groups[groupKey]
              bucket = {
                groupKey = groupKey,
                name = (gMeta and gMeta.n) or groupKey,
                levelRange = (gMeta and gMeta.lv) or "",
                items = {},
                maxPriority = 0,
              }
              dungeonBuckets[groupKey] = bucket
            end
            tinsert(bucket.items, entry)
            -- 只有「仍需去刷」的条目才进副本分组；后续同副本加权也只认这个标记，
            -- 避免背包/银行里已有的同副本目标被额外加分并附上「共缺 N 件」的刷本理由。
            entry.inDungeonBucket = true
            if priorityScore > bucket.maxPriority then
              bucket.maxPriority = priorityScore
            end
          end
        end
      end
    end
  end

  -- 4. 同副本聚集加权 & 排序推荐列表
  -- 只给「分组里仍需获取」的条目加权：背包/银行已有的物品不需要为它再去刷副本，
  -- 即使它和另外两件待获取目标同副本，也不该因此提前。
  for _, rec in ipairs(recommendations) do
    local bucket = rec.groupKey and dungeonBuckets[rec.groupKey]
    if bucket and rec.inDungeonBucket and #bucket.items >= 2 then
      rec.priorityScore = rec.priorityScore + (#bucket.items - 1) * 18
      tinsert(rec.reasons, format("同副本【%s】共缺 %d 件", bucket.name, #bucket.items))
    end
  end

  tsort(recommendations, function(a, b)
    if a.priorityScore ~= b.priorityScore then
      return a.priorityScore > b.priorityScore
    end
    return a.slotKey < b.slotKey
  end)

  local dungeonRanks = {}
  for _, b in pairs(dungeonBuckets) do
    tinsert(dungeonRanks, b)
  end
  tsort(dungeonRanks, function(a, b)
    if #a.items ~= #b.items then return #a.items > #b.items end
    return a.maxPriority > b.maxPriority
  end)

  -- 5. 练级期未来 1-3 级即将解锁的装备预告（按相邻等级有效配置对比，并遵守来源/搜索筛选）
  local upcoming = {}
  if build.level < 60 then
    local tlAll = PickVariant(build.specData.timeline, build.faction, "all")
    local tlNone = PickVariant(build.specData.timeline, build.faction, "none")
    local function BuildEffectiveTimelineSlots(lv)
      local effLv = max(10, lv)
      local cAll = ReconstructTimelineAtLevel(tlAll, effLv)
      if build.profMode == "all" or not tlNone or tlNone == tlAll then
        if build.profMode ~= "all" then
          for _, def in ipairs(SLOT_DEFS) do
            local idAll = cAll[def.key] or 0
            if idAll > 0 then
              local it = getById(bisData.items, idAll)
              local src = it and GetItemSourceForFaction(it, build.faction) or nil
              if src and src.p and (build.profMode == "none" or not (build.profSet or {})[src.p]) then
                cAll[def.key] = 0
              end
            end
          end
        end
        local wIt = cAll.Weapon and cAll.Weapon > 0 and getById(bisData.items, cAll.Weapon) or nil
        if wIt and wIt.is2H == 1 then cAll.OffHand = 0 end
        return cAll
      end
      local cNone = ReconstructTimelineAtLevel(tlNone, effLv)
      if build.profMode == "none" then
        local wIt = cNone.Weapon and cNone.Weapon > 0 and getById(bisData.items, cNone.Weapon) or nil
        if wIt and wIt.is2H == 1 then cNone.OffHand = 0 end
        return cNone
      end
      local out = {}
      local profSet = build.profSet or {}
      for _, def in ipairs(SLOT_DEFS) do
        local idAll = cAll[def.key] or 0
        local idNone = cNone[def.key] or 0
        if idAll > 0 then
          local it = getById(bisData.items, idAll)
          local src = it and GetItemSourceForFaction(it, build.faction) or nil
          if src and src.p and not profSet[src.p] then
            out[def.key] = (idNone ~= idAll) and idNone or 0
          else
            out[def.key] = idAll
          end
        else
          out[def.key] = idAll
        end
      end
      local wIt = out.Weapon and out.Weapon > 0 and getById(bisData.items, out.Weapon) or nil
      if wIt and wIt.is2H == 1 then out.OffHand = 0 end
      return out
    end

    if type(tlAll) == "table" or type(tlNone) == "table" then
      local seenId = {}
      local prevSlots = BuildEffectiveTimelineSlots(build.level)
      local maxSeenDual = {
        Finger = CountDualSlotGroup(prevSlots, "Finger1", "Finger2"),
        Trinket = CountDualSlotGroup(prevSlots, "Trinket1", "Trinket2"),
      }
      for nextLv = build.level + 1, min(60, build.level + 3) do
        local curSlots = BuildEffectiveTimelineSlots(nextLv)
        local prevDual = {
          Finger = CountDualSlotGroup(prevSlots, "Finger1", "Finger2"),
          Trinket = CountDualSlotGroup(prevSlots, "Trinket1", "Trinket2"),
        }
        local curDual = {
          Finger = CountDualSlotGroup(curSlots, "Finger1", "Finger2"),
          Trinket = CountDualSlotGroup(curSlots, "Trinket1", "Trinket2"),
        }
        local emittedDualThisLv = { Finger = {}, Trinket = {} }
        for _, def in ipairs(SLOT_DEFS) do
          local slotKey = def.key
          local nid = tonumber(curSlots[slotKey]) or 0
          local prevId = tonumber(prevSlots[slotKey]) or 0
          local isNewItem = false
          if def.altKey == "Finger" or def.altKey == "Trinket" then
            local grp = def.altKey
            local baseSeen = max(prevDual[grp][nid] or 0, maxSeenDual[grp][nid] or 0)
            local alreadyEmitted = emittedDualThisLv[grp][nid] or 0
            if nid > 0 and (curDual[grp][nid] or 0) > (baseSeen + alreadyEmitted) then
              emittedDualThisLv[grp][nid] = alreadyEmitted + 1
              isNewItem = true
            end
          elseif nid > 0 and nid ~= prevId and not seenId[nid] then
            seenId[nid] = true
            isNewItem = true
          end
          if isNewItem then
            local it = getById(bisData.items, nid)
            if it then
              local src = GetItemSourceForFaction(it, build.faction)
              local srcType = ClassifySourceType(src, build.anchorBandKey)
              local groupObj = (src and src.g and bisData.groups) and bisData.groups[src.g] or nil
              local groupName = (groupObj and groupObj.n) or ""
              local chain = ResolveChain(bisData, nid, build.faction)
              local slotZh = (it.slot == "Relic" and "圣物") or def.zh
              local upOk = (sourceFilter == "all" or srcType == sourceFilter)
              if upOk and qLower then
                local hay = tconcat({
                  slotZh,
                  it.n or "",
                  it.statStr or "",
                  src and src.t or "",
                  src and src.s or "",
                  groupName,
                  chain and chain.qn or "",
                }, " ")
                upOk = MatchQuery(hay, qLower)
              end
              if upOk then
                tinsert(upcoming, {
                  level = nextLv,
                  slotKey = slotKey,
                  slotZh = slotZh,
                  itemId = nid,
                  item = it,
                  src = src,
                  srcType = srcType,
                  chain = chain,
                })
              end
            end
          end
        end
        for _, grp in ipairs({ "Finger", "Trinket" }) do
          for itemId, cnt in pairs(curDual[grp]) do
            if cnt > (maxSeenDual[grp][itemId] or 0) then
              maxSeenDual[grp][itemId] = cnt
            end
          end
        end
        prevSlots = curSlots
      end
      tsort(upcoming, function(a, b)
        if a.level ~= b.level then return a.level < b.level end
        return a.slotKey < b.slotKey
      end)
    end
  end

  -- 整理活跃套装进度数组
  local activeSets = {}
  for _, spProg in pairs(setProgress) do
    if spProg.target >= 2 or spProg.equipped >= 1 then
      tinsert(activeSets, spProg)
    end
  end
  tsort(activeSets, function(a, b)
    if a.equipped ~= b.equipped then return a.equipped > b.equipped end
    return a.target > b.target
  end)

  local totalTargetSlots = #bySlot
  if qLower or sourceFilter ~= "all" then
    -- 仅用于摘要展示真实总槽位时不受筛选影响
    totalTargetSlots = 0
    for _, def in ipairs(SLOT_DEFS) do
      local tid = bisSlots[def.key] or 0
      if tid > 0 and not (def.key == "OffHand" and targetIs2H) then
        totalTargetSlots = totalTargetSlots + 1
      end
    end
  end

  return {
    build = build,
    hasGearData = hasGearData,
    crossClassPreview = crossClassPreview,
    summary = {
      totalSlots = totalTargetSlots,
      bisCount = bisCount,
      ownedBagCount = ownedBagCount,
      upgradeCount = upgradeCount,
      noUpgradeCount = noUpgradeCount,
      emptyCount = emptyCount,
      weightsText = Bis.FormatStatWeights(build.classKey, build.specKey),
      activeSets = activeSets,
    },
    recommendations = recommendations,
    completedSlots = completedSlots,
    bySlot = bySlot,
    dungeonRanks = dungeonRanks,
    upcoming = upcoming,
  }
end
