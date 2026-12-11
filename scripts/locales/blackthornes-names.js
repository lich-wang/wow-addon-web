/**
 * Blackthornes Tradeskills (黑石交易技能) zhCN 补丁：名字与指路文案
 *
 * 上游把训练师、商人、飞行管理员与地区名字都写在英文数据表里
 * （Data/LearnSpots.lua、Data/RecipeBook.lua、Data/VendorSpots.lua、
 * Data/ForeverVendorSpots.lua、Data/ForeverWritCustomers.lua、Data/Travel.lua），
 * 这些字符串不经过 Locale/zhCN.lua，所以简体客户端里「指路（Show the Way）」
 * 的聊天行、提示框和列表里仍然显示英文 NPC 名与英文地区名。
 *
 * 这个模块做两件事：
 *   1. 把 scripts/locales/bt_names.json 里的英文→中文对照写进 zhCN.lua
 *      （L 表以英文原文为键，查不到就原样返回，其他语言客户端不受影响）；
 *   2. 在真正显示名字的地方把裸值包成 ns.Names.Get(...)，于是英文数据也能
 *      在 zhCN 客户端显示中文。
 *
 * 名字表由 scripts/locales/build-bt-names.py 从 QuestieDB / Questie /
 * DungeonsForever 里已有的中文数据生成，不手工维护。
 */
import fs from 'node:fs';

/** 名字表相对仓库根目录的位置 */
export const BT_NAMES_PATH = 'scripts/locales/bt_names.json';

/** 插件在 zip 内的根目录 */
export const BT_ROOT = 'Blackthornes_TS';

/** 读取名字表；缺失时返回空表（补丁仍然打，只是名字保持英文） */
export function loadBtNames(readFile = fs.readFileSync) {
  try {
    const raw = readFile(BT_NAMES_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      npc: parsed?.npc && typeof parsed.npc === 'object' ? parsed.npc : {},
      place: parsed?.place && typeof parsed.place === 'object' ? parsed.place : {},
    };
  } catch {
    return { npc: {}, place: {} };
  }
}

/**
 * 把名字表写成 zhCN.lua 的 `L["英文"] = "中文"` 行。
 * 键与译文都要转义，避免名字里的引号、反斜杠破坏 Lua 字符串。
 * @param {{npc: Record<string,string>, place: Record<string,string>}} names
 * @returns {string} 追加到 zhCN.lua 末尾的文本（已在表内出现的键不重复）
 */
export function renderNameLines(names) {
  const lines = [];
  const seen = new Set();
  for (const table of [names.npc, names.place]) {
    for (const [en, zh] of Object.entries(table || {})) {
      if (!en || !zh || seen.has(en)) continue;
      seen.add(en);
      lines.push(`L[${luaString(en)}] = ${luaString(zh)}`);
    }
  }
  return lines.join('\n');
}

/** 按 Lua 双引号字符串转义（zhCN.lua 全用双引号） */
export function luaString(value) {
  return `"${String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')}"`;
}

/** 名字查询模块本身：让英文数据表在 zhCN 客户端显示中文 */
export const NAMES_MODULE = `-- Blackthornes Tradeskills -- Core/Names.lua
-- 名字表（英文 → 简体中文）：训练师、商人、飞行管理员、地区与城镇。
--
-- 上游把这些名字写在数据表里，不走 L 表，所以 zhCN.lua 里的名字条目查不到
-- 它们。这里统一查一次：L 表（由 Locale/zhCN.lua 填好）里有中文就用中文，
-- 否则原样返回英文——别的语言客户端因此完全不受影响。
--
-- 名字表由本仓库的 scripts/locales/build-bt-names.py 生成，随 zhCN.lua 一起
-- 打进包里；这里不写死任何名字。

local _, ns = ...
local L = ns.L or setmetatable({ Format = string.format }, { __index = function(_, key) return key end })

local Names = {}
ns.Names = Names

--- 把一个名字翻成客户端语言，查不到就原样返回。
--- @param name string|nil
--- @return string|nil
function Names.Get(name)
    if type(name) ~= "string" or name == "" then return name end
    local text = L[name]
    if type(text) == "string" and text ~= "" then return text end
    return name
end

--- 同 Names.Get，但名字为空或不是字符串时用 fallback（供 "x or L[...]" 处替换）。
function Names.GetOr(name, fallback)
    if type(name) ~= "string" or name == "" then return fallback end
    local text = L[name]
    if type(text) == "string" and text ~= "" then return text end
    return name
end

--- 箭头标题那样的复合串："名字 (备注)"。整串查不到时，只翻名字那一段，
--- 括号里的备注（配方名等）原样保留。
--- 注意：L 表的元表会把查不到的键原样返回，所以「查到了」= 返回值不等于键。
function Names.GetTitle(title)
    if type(title) ~= "string" or title == "" then return title end
    local whole = L[title]
    if type(whole) == "string" and whole ~= "" and whole ~= title then return whole end
    local head, rest = title:match("^(.-)%s*(%(.*)$")
    if head and head ~= "" then
        local zh = L[head]
        if type(zh) == "string" and zh ~= "" and zh ~= head then return zh .. " " .. rest end
    end
    return title
end

--- 把一个地点表翻成客户端语言，返回缓存副本：绝不改调用方传进来的那张表
--- （箭头的地点存在角色存档里，改它等于把中文写进 WTF）。
--- 同一个原表反复问要拿到同一个副本，调用方按表身份做比较时才不会每次都变。
local translated = setmetatable({}, { __mode = "k" })

function Names.Place(place)
    if type(place) ~= "table" then return place end
    local cached = translated[place]
    if cached then return cached end
    local copy = {}
    for key, value in pairs(place) do copy[key] = value end
    copy.name = Names.GetTitle(place.name)
    copy.zone = Names.Get(place.zone)
    translated[place] = copy
    return copy
end
`;

/**
 * 显示点补丁。每一条都是「必须命中一次」的原文片段，
 * 上游若改动这些行，打补丁时会打印告警而不是静默失效。
 * 字段：file、from、to、label。
 */
export function btDisplayPatches() {
  return [
    {
      label: 'LearnNext:ZoneName',
      file: 'Logic/LearnNext.lua',
      from: `function LearnNext.ZoneName(place)
    if not place then return nil end
    return place.inside or LearnNext.TOWNS[place.name or ""] or (place.zone and CityOf(place)) or nil
end`,
      to: `function LearnNext.ZoneName(place)
    if not place then return nil end
    return ns.Names.Get(place.inside) or ns.Names.Get(LearnNext.TOWNS[place.name or ""])
        or ns.Names.Get(place.zone and CityOf(place)) or nil
end`,
    },
    {
      label: 'LearnNext:WhereText',
      file: 'Logic/LearnNext.lua',
      from: `    if place.kind == "quest" then return L["Quest or other"], nil end
    return L["Vendor"], place.zone`,
      to: `    if place.kind == "quest" then return L["Quest or other"], nil end
    return L["Vendor"], ns.Names.Get(place.zone)`,
    },
    {
      label: 'LearnNext:ShowTheWay',
      file: 'Logic/LearnNext.lua',
      from: `function LearnNext:ShowTheWay(row)
    local place = row and row.place
    if not place then return false end
    local what = WhatFor(row)
    local who = place.name or L["them"]`,
      to: `function LearnNext:ShowTheWay(row)
    local place = row and row.place
    if not place then return false end
    local what = WhatFor(row)
    local who = ns.Names.GetOr(place.name, L["them"])`,
    },
    {
      label: 'LearnNext:ShowTheWay-Pinned',
      file: 'Logic/LearnNext.lua',
      from: `        ns.Print(L.Format("Pinned %s (%s) on your map, %s %s, %s.", who, what,
            place.zone, place.x, place.y))`,
      to: `        ns.Print(L.Format("Pinned %s (%s) on your map, %s %s, %s.", who, what,
            ns.Names.Get(place.zone), place.x, place.y))`,
    },
    {
      label: 'Tab_LevelUp:LearnLines',
      file: 'UI/Tab_LevelUp.lua',
      from: `    if place.kind == "trainer" then
        lines[#lines + 1] = { L["Trainer"], price }
        lines[#lines + 1] = { L["Taught by"], place.name or "" }`,
      to: `    if place.kind == "trainer" then
        lines[#lines + 1] = { L["Trainer"], price }
        lines[#lines + 1] = { L["Taught by"], ns.Names.GetOr(place.name, "") }`,
    },
    {
      label: 'Tab_LevelUp:LearnLines-SoldBy',
      file: 'UI/Tab_LevelUp.lua',
      from: `        lines[#lines + 1] = { L["Sold by"], place.name or "" }`,
      to: `        lines[#lines + 1] = { L["Sold by"], ns.Names.GetOr(place.name, "") }`,
    },
    {
      label: 'Tab_LevelUp:LearnLines-Where',
      file: 'UI/Tab_LevelUp.lua',
      from: `    if place.inside then
        -- Inside a dungeon: the dungeon's name, not its door's spot.
        lines[#lines + 1] = { L["Where"], place.inside }
    elseif place.zone then`,
      to: `    if place.inside then
        -- Inside a dungeon: the dungeon's name, not its door's spot.
        lines[#lines + 1] = { L["Where"], ns.Names.Get(place.inside) }
    elseif place.zone then`,
    },
    {
      label: 'Tab_LevelUp:LearnLines-Where-Spot',
      file: 'UI/Tab_LevelUp.lua',
      from: `            lines[#lines + 1] = { L["Where"], place.x and ("%s (%s, %s)"):format(place.zone, place.x, place.y)
                or place.zone }`,
      to: `            lines[#lines + 1] = { L["Where"], place.x and ("%s (%s, %s)"):format(ns.Names.Get(place.zone), place.x, place.y)
                or ns.Names.Get(place.zone) }`,
    },
    {
      label: 'RecipeBook:LearnFrom-Vendors',
      file: 'Logic/RecipeBook.lua',
      from: `        for _, vendor in ipairs(vendors) do
            short = short or L["Vendor"]
            listed[vendor.name] = true
            lines[#lines + 1] = vendor.zone ~= "" and L.Format("Vendor: %s, %s", vendor.name, vendor.zone)
                or L.Format("Vendor: %s", vendor.name)
        end`,
      to: `        for _, vendor in ipairs(vendors) do
            short = short or L["Vendor"]
            listed[vendor.name] = true
            local vendorName, vendorZone = ns.Names.Get(vendor.name), ns.Names.Get(vendor.zone)
            lines[#lines + 1] = vendor.zone ~= "" and L.Format("Vendor: %s, %s", vendorName, vendorZone)
                or L.Format("Vendor: %s", vendorName)
        end`,
    },
    {
      label: 'RecipeBook:LearnFrom-Sellers',
      file: 'Logic/RecipeBook.lua',
      from: `                local zone = ns.VendorPins.ZoneName and ns.VendorPins.ZoneName(seller) or ""
                lines[#lines + 1] = zone ~= "" and L.Format("Vendor: %s, %s", seller.name, zone)
                    or L.Format("Vendor: %s", seller.name)`,
      to: `                local zone = ns.Names.Get(ns.VendorPins.ZoneName and ns.VendorPins.ZoneName(seller) or "")
                lines[#lines + 1] = zone ~= "" and L.Format("Vendor: %s, %s", ns.Names.Get(seller.name), zone)
                    or L.Format("Vendor: %s", ns.Names.Get(seller.name))`,
    },
    {
      label: 'VendorPins:ShowTheWay-Who',
      file: 'Logic/VendorPins.lua',
      from: `    local who, what, zone = vendor.name or L["them"], WhatFor(vendor), VendorPins.ZoneName(vendor)`,
      to: `    local who, what, zone = ns.Names.GetOr(vendor.name, L["them"]), WhatFor(vendor),
        ns.Names.Get(VendorPins.ZoneName(vendor))`,
    },
    {
      label: 'VendorPinsUI:TooltipLines',
      file: 'UI/VendorPins.lua',
      from: `    local lines = { { vendor.name or "?", nil, "white" } }`,
      to: `    local lines = { { ns.Names.GetOr(vendor.name, "?"), nil, "white" } }`,
    },
    {
      label: 'VendorPinsUI:PinLabel',
      file: 'UI/VendorPins.lua',
      from: `    pin.label:SetText(vendor.name or "")
    pin.label:SetShown(look.name and (vendor.name or "") ~= "")`,
      to: `    pin.label:SetText(ns.Names.GetOr(vendor.name, ""))
    pin.label:SetShown(look.name and (vendor.name or "") ~= "")`,
    },
    {
      label: 'DealsWrits:ZoneHeading',
      file: 'UI/DealsWrits.lua',
      from: `        title = ns.Writs.ShownZone and ns.Writs.ShownZone(group.zone) or group.zone,`,
      to: `        title = ns.Names.Get(ns.Writs.ShownZone and ns.Writs.ShownZone(group.zone) or group.zone),`,
    },
    {
      label: 'DealsWrits:CustomerPlace',
      file: 'UI/DealsWrits.lua',
      from: `            name = customer.name }`,
      to: `            name = ns.Names.Get(customer.name) }`,
    },
    {
      label: 'RoadPlan:TrainerZone',
      file: 'Logic/RoadPlan.lua',
      from: `                local where = ns.LearnNext.ZoneName and ns.LearnNext.ZoneName(place) or place.inside or place.zone`,
      to: `                local where = ns.Names.Get(ns.LearnNext.ZoneName and ns.LearnNext.ZoneName(place)
                    or place.inside or place.zone)`,
    },
    {
      label: 'RoadPlan:BuyFrom',
      file: 'Logic/RoadPlan.lua',
      from: `            texts.lines = { L.Format("Buy %s from %s in %s.", ItemName(now.item, now.title), place.name, place.zone) }`,
      to: `            texts.lines = { L.Format("Buy %s from %s in %s.", ItemName(now.item, now.title),
                ns.Names.Get(place.name), ns.Names.Get(place.zone)) }`,
    },
    {
      label: 'RoadPlan:QuestForTeacher',
      file: 'Logic/RoadPlan.lua',
      from: `            local lines = { L.Format("Do the quest %s for %s in %s. Then they teach you.",
                now.title, now.place.name, now.place.zone) }`,
      to: `            local lines = { L.Format("Do the quest %s for %s in %s. Then they teach you.",
                now.title, ns.Names.Get(now.place.name), ns.Names.Get(now.place.zone)) }`,
    },
    {
      label: 'RoadPlan:QuestChainStart',
      file: 'Logic/RoadPlan.lua',
      from: `                L.Format("Start with the quest %s from %s in %s.", now.title, now.place.name, now.place.zone),
                L.Format("It leads to %s in %s, who teaches you.", now.teacher.name, now.teacher.zone),`,
      to: `                L.Format("Start with the quest %s from %s in %s.", now.title,
                    ns.Names.Get(now.place.name), ns.Names.Get(now.place.zone)),
                L.Format("It leads to %s in %s, who teaches you.",
                    ns.Names.Get(now.teacher.name), ns.Names.Get(now.teacher.zone)),`,
    },
    {
      label: 'RoadPlan:LearnQuest',
      file: 'Logic/RoadPlan.lua',
      from: `                texts.lines[#texts.lines + 1] = L.Format("Start with the quest %s from %s in %s.",
                    learn.title, learn.name, learn.zone)`,
      to: `                texts.lines[#texts.lines + 1] = L.Format("Start with the quest %s from %s in %s.",
                    learn.title, ns.Names.Get(learn.name), ns.Names.Get(learn.zone))`,
    },
    {
      label: 'RoadPlan:LearnFavor',
      file: 'Logic/RoadPlan.lua',
      from: `                    and L.Format("You don't know this recipe yet. Buy it from %s in %s for %d Merchant's Favor.",
                        step.learn.name, zone, step.learn.favor)
                    or L.Format("You don't know this recipe yet. Buy it from %s for %d Merchant's Favor.",
                        step.learn.name, step.learn.favor)`,
      to: `                    and L.Format("You don't know this recipe yet. Buy it from %s in %s for %d Merchant's Favor.",
                        ns.Names.Get(step.learn.name), ns.Names.Get(zone), step.learn.favor)
                    or L.Format("You don't know this recipe yet. Buy it from %s for %d Merchant's Favor.",
                        ns.Names.Get(step.learn.name), step.learn.favor)`,
    },
    {
      label: 'RoadPlan:LearnVendorZone',
      file: 'Logic/RoadPlan.lua',
      from: `                texts.lines[#texts.lines + 1] = zone
                    and L.Format("You don't know this recipe yet. Buy it from a vendor in %s.", zone)`,
      to: `                texts.lines[#texts.lines + 1] = zone
                    and L.Format("You don't know this recipe yet. Buy it from a vendor in %s.", ns.Names.Get(zone))`,
    },
    {
      label: 'LearnNext:WhereFor',
      file: 'Logic/LearnNext.lua',
      from: `    return {
        kind = place.kind, name = place.name, zone = place.zone,
        x = place.x, y = place.y, price = place.price, mapID = place.mapID,
    }`,
      to: `    return {
        kind = place.kind, name = ns.Names.Get(place.name), zone = ns.Names.Get(place.zone),
        x = place.x, y = place.y, price = place.price, mapID = place.mapID,
    }`,
    },
    {
      label: 'WayArrow:Place',
      file: 'Logic/WayArrow.lua',
      from: `function WayArrow:Place()
    local place = ns.charDb and ns.charDb.wayArrowPlace
    if type(place) ~= "table" or not (Number(place.map) and Number(place.x) and Number(place.y)) then return nil end
    return place
end`,
      to: `function WayArrow:Place()
    local place = ns.charDb and ns.charDb.wayArrowPlace
    if type(place) ~= "table" or not (Number(place.map) and Number(place.x) and Number(place.y)) then return nil end
    -- 箭头标题上的名字是「点指路那一刻」存进角色存档的：老存档里是英文，
    -- 只有显示时查一次名字表，旧存档才会跟着变中文。
    -- 用 Names.Place 拿副本，绝不改动存档里的那张表（否则中文会被写进 WTF）。
    return ns.Names.Place(place)
end`,
    },
    // --- the "way there" words: flight masters, docks, towns, zones ---
    {
      label: 'Travel:ShortName',
      file: 'Logic/Travel.lua',
      from: `function Travel.ShortName(name)
    return (type(name) == "string" and name:match("^([^,]+)")) or name
end`,
      to: `function Travel.ShortName(name)
    -- 名字表里既可能有全名（"Stormwind, Elwynn"），也可能只有简称（"Stormwind"）
    local full = (type(name) == "string" and name:match("^([^,]+)")) or name
    if ns.Names then return ns.Names.Get(full) end
    return full
end`,
    },
    {
      label: 'Travel:GoesAroundTown',
      file: 'Logic/Travel.lua',
      from: `            trip.around = L.Format("Goes around %s (other side's town)", town.name)`,
      to: `            trip.around = L.Format("Goes around %s (other side's town)", ns.Names.Get(town.name))`,
    },
    {
      label: 'WayArrow:TripZone',
      file: 'Logic/WayArrow.lua',
      from: `    state.place = target.zone or ""`,
      to: `    state.place = ns.Names.Get(target.zone) or ""`,
    },
    {
      label: 'TomTom:TripZone',
      file: 'Logic/TomTom.lua',
      from: `    local place = state.target.zone or "?"`,
      to: `    local place = ns.Names.Get(state.target.zone) or "?"`,
    },
  ];
}

/**
 * 往 zip 里的文件追加/替换一段「必须存在」的文本。
 * patch.file 用插件内的相对路径（不写 Blackthornes_TS/ 前缀）。
 * @returns {number} 命中条数（每条 patch 计 1）
 */
export async function applyTextPatches(zip, patches, warn = console.warn) {
  let applied = 0;
  for (const patch of patches) {
    const entryPath = `${BT_ROOT}/${patch.file}`;
    const file = zip.file(entryPath);
    if (!file) {
      warn(`[Warn] Blackthornes zhCN: ${entryPath} 不存在，跳过 ${patch.label}`);
      continue;
    }
    const original = await file.async('string');
    // 上游文件是 CRLF；锚点按 LF 写，命中后按原文件的换行风格写回
    const crlf = original.includes('\r\n');
    const text = crlf ? original.replace(/\r\n/g, '\n') : original;
    if (text.includes(patch.to)) {
      applied += 1;
      continue;
    }
    if (!text.includes(patch.from)) {
      warn(`[Warn] Blackthornes zhCN: ${patch.label} 未命中（${entryPath}）`);
      continue;
    }
    const next = text.replace(patch.from, patch.to);
    zip.file(entryPath, crlf ? next.replace(/\n/g, '\r\n') : next);
    applied += 1;
  }
  return applied;
}

/** 写入名字模块（Core/Names.lua），并确保 TOC 在 Core/Util.lua 之前加载它 */
export async function installNamesModule(zip, warn = console.warn) {
  zip.file('Blackthornes_TS/Core/Names.lua', NAMES_MODULE);
  const tocFile = zip.file('Blackthornes_TS/Blackthornes_TS.toc');
  if (!tocFile) return false;
  let toc = await tocFile.async('string');
  if (!toc.includes('Core\\Names.lua')) {
    if (toc.includes('Core\\Util.lua')) {
      toc = toc.replace('Core\\Util.lua', 'Core\\Names.lua\nCore\\Util.lua');
    } else {
      warn('[Warn] Blackthornes zhCN: TOC 里没有 Core\\Util.lua，名字模块排在末尾');
      toc = `${toc.trimEnd()}\nCore\\Names.lua\n`;
    }
    zip.file('Blackthornes_TS/Blackthornes_TS.toc', toc);
  }
  return true;
}
