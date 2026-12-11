/**
 * 生成全职业全天赋 BiS 配装与属性优先级快照（scripts/locales/wowf-bis-data.json）。
 *
 * 数据源：WoW Handbook (https://wowhandbook.com/zh/bis/<class>/)
 * 覆盖：全 9 职业、28 专精，20/30/40/50/60 PvE/60 PvP 档位 + 10-60 逐级差分换装表 + 备选/套装/任务链。
 *
 * 重新生成：node scripts/generate-bis-data.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'locales/wowf-bis-data.json');
const BASE_URL = 'https://wowhandbook.com';

const CLASS_LIST = [
  { slug: 'warrior', key: 'WARRIOR' },
  { slug: 'paladin', key: 'PALADIN' },
  { slug: 'hunter', key: 'HUNTER' },
  { slug: 'rogue', key: 'ROGUE' },
  { slug: 'priest', key: 'PRIEST' },
  { slug: 'shaman', key: 'SHAMAN' },
  { slug: 'mage', key: 'MAGE' },
  { slug: 'warlock', key: 'WARLOCK' },
  { slug: 'druid', key: 'DRUID' },
];

const SPEC_ZH_NAMES = {
  WARRIOR: { arms: '武器', fury: '狂怒', protection: '防护' },
  PALADIN: { holy: '神圣', protection: '防护', retribution: '惩戒' },
  HUNTER: { 'beast-mastery': '野兽控制', marksmanship: '射击', survival: '生存' },
  ROGUE: { assassination: '奇袭', combat: '战斗', subtlety: '敏锐' },
  PRIEST: { discipline: '戒律', holy: '神圣', shadow: '暗影魔法' },
  SHAMAN: { elemental: '元素战斗', enhancement: '增强', restoration: '恢复' },
  MAGE: { arcane: '奥术', fire: '火焰', frost: '冰霜' },
  WARLOCK: { affliction: '痛苦', demonology: '恶魔学识', destruction: '毁灭' },
  DRUID: {
    balance: '平衡',
    'feral-cat': '野性战斗 · 伤害输出',
    'feral-bear': '野性战斗 · 坦克',
    restoration: '恢复',
  },
};

const QUALITY_TO_NUM = {
  poor: 0,
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  legendary: 5,
  artifact: 6,
  heirloom: 7,
};

const BAND_ENDPOINTS = ['20', '30', '40', '50', '60-pvp'];
const MAX_ALTS_PER_SLOT = 5;

async function fetchText(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'WoWF-bis-data/1.0' },
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url));
}

function extractScriptJsonById(html, id) {
  const re = new RegExp(`<script type="application/json" id="${id}"[^>]*>([\\s\\S]*?)</script>`);
  const m = html.match(re);
  if (!m) return null;
  return JSON.parse(m[1]);
}

function normalizeSlotName(rawSlot) {
  if (rawSlot === 'Off Hand') return 'OffHand';
  if (rawSlot === 'Relic') return 'Ranged';
  return rawSlot;
}

/**
 * BisGuide.lua 的 SLOT_DEFS 能遍历到的部位键。
 * 上游若把 Shoulder 写成 Shoulders 之类，物品 ID 仍是正数，光看 ID 会误判「有目标」；
 * 但 Lua 侧根本不会遍历这个键，该档位/等级实际没有可展示的目标。
 */
const LUA_SLOT_KEYS = new Set([
  'Head', 'Neck', 'Shoulder', 'Back', 'Chest', 'Wrist', 'Hands', 'Waist', 'Legs', 'Feet',
  'Finger1', 'Finger2', 'Trinket1', 'Trinket2', 'Weapon', 'OffHand', 'Ranged',
]);

/** 规范化后是否仍是 Lua 能识别的部位（未知部位会被记下来让构建失败，而不是静默通过） */
function isLuaSlot(slot) {
  return LUA_SLOT_KEYS.has(slot);
}

/** 收集本次生成过程中出现过的、Lua 无法识别的部位名 */
const unrecognizedSlots = new Map(); // slot -> 首次出现位置，仅用于报错定位

function noteSlot(slot, where) {
  if (!slot || isLuaSlot(slot)) return;
  if (!unrecognizedSlots.has(slot)) unrecognizedSlots.set(slot, where);
}

function parseChosenSlots(chosenRows, where = '') {
  const bis = {};
  let fingerCount = 0;
  let trinketCount = 0;
  for (const row of chosenRows || []) {
    const rawSlot = row[0];
    const itemId = Number(row[1]) || 0;
    if (rawSlot === 'Shirt' || rawSlot === 'Tabard') continue;
    if (rawSlot === 'Finger') {
      fingerCount += 1;
      if (fingerCount <= 2) bis[`Finger${fingerCount}`] = itemId;
    } else if (rawSlot === 'Trinket') {
      trinketCount += 1;
      if (trinketCount <= 2) bis[`Trinket${trinketCount}`] = itemId;
    } else {
      const slot = normalizeSlotName(rawSlot);
      noteSlot(slot, where);
      if (isLuaSlot(slot)) bis[slot] = itemId;
    }
  }
  return bis;
}

function parseLevelEntries(entries, where = '') {
  const map = {};
  let fingerCount = 0;
  let trinketCount = 0;
  for (const row of entries || []) {
    const rawSlot = row[0];
    const itemId = Number(row[1]) || 0;
    if (rawSlot === 'Shirt' || rawSlot === 'Tabard') continue;
    if (rawSlot === 'Finger') {
      fingerCount += 1;
      if (fingerCount <= 2) map[`Finger${fingerCount}`] = itemId;
    } else if (rawSlot === 'Trinket') {
      trinketCount += 1;
      if (trinketCount <= 2) map[`Trinket${trinketCount}`] = itemId;
    } else {
      const slot = normalizeSlotName(rawSlot);
      noteSlot(slot, where);
      if (isLuaSlot(slot)) map[slot] = itemId;
    }
  }
  return map;
}

function parseFactionBlocks(html) {
  const results = [];
  const blockRe = /<div class="bis-faction-block"([^>]*)>([\s\S]*?)<script type="application\/json" data-gear>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const attrs = m[1];
    const faction = attrs.match(/data-for-faction="([^"]+)"/)?.[1];
    const spec = attrs.match(/data-for-spec="([^"]+)"/)?.[1];
    const prof = attrs.match(/data-for-prof="([^"]+)"/)?.[1] || 'both';
    if (!faction || !spec) continue;
    results.push({ faction, spec, prof, gear: JSON.parse(m[3]) });
  }
  return results;
}

function encodeDiffTimeline(levelMap, where = '') {
  const levels = Object.keys(levelMap)
    .map(Number)
    .filter(n => Number.isFinite(n))
    .sort((a, b) => a - b);
  const diff = {};
  let prev = {};
  for (const lv of levels) {
    const cur = parseLevelEntries(levelMap[String(lv)], where ? `${where} Lv.${lv}` : '');
    const delta = {};
    let changed = false;
    for (const [slot, id] of Object.entries(cur)) {
      if (prev[slot] !== id) {
        delta[slot] = id;
        changed = true;
      }
    }
    for (const slot of Object.keys(prev)) {
      if (!(slot in cur) && prev[slot] !== 0) {
        delta[slot] = 0;
        changed = true;
      }
    }
    if (changed) {
      diff[String(lv)] = delta;
    }
    prev = cur;
  }
  return diff;
}

const CRAFTER_ONLY_PROF_PATTERNS = [
  [/炼金|alchemy/i, 'alchemy'],
  [/锻造|blacksmithing/i, 'blacksmithing'],
  [/附魔|enchanting/i, 'enchanting'],
  [/工程|engineering/i, 'engineering'],
  [/制皮|leatherworking/i, 'leatherworking'],
  [/裁缝|tailoring/i, 'tailoring'],
  [/珠宝|jewelcrafting/i, 'jewelcrafting'],
];

function enrichCrafterOnlyProfession(srcObj) {
  if (!srcObj || typeof srcObj !== 'object' || srcObj.p) return srcObj;
  const text = String(srcObj.s || '');
  if (!text.includes('仅限制作者') && !/\bBoP\b/i.test(text)) return srcObj;
  for (const [re, profKey] of CRAFTER_ONLY_PROF_PATTERNS) {
    if (re.test(text)) {
      srcObj.p = profKey;
      break;
    }
  }
  return srcObj;
}

function compactSource(sideInfo) {
  if (!sideInfo) return null;
  const row = sideInfo.row || [];
  const out = {
    t: row[0] || '',
    s: row[1] || '',
  };
  if (row[4]) out.g = row[4];
  if (sideInfo.lv) out.lv = sideInfo.lv;
  if (sideInfo.prof) out.p = sideInfo.prof;
  if (sideInfo.qc) {
    const qm = String(sideInfo.qc).match(/(\d+)/);
    if (qm) out.q = Number(qm[1]);
  }
  return enrichCrafterOnlyProfession(out);
}

function compactChain(rawChain) {
  if (!rawChain || !Array.isArray(rawChain.steps) || rawChain.steps.length === 0) return null;
  return {
    qn: rawChain.questName || '',
    steps: rawChain.steps.map(st => {
      const out = {
        id: Number(st.id) || 0,
        n: st.name || '',
        lv: Number(st.level) || 0,
      };
      if (st.giver) out.npc = st.giver;
      if (st.zoneName) out.z = st.zoneName;
      if (Array.isArray(st.coords) && st.coords.length >= 2) {
        out.x = Number(st.coords[0]);
        out.y = Number(st.coords[1]);
      }
      return out;
    }),
  };
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function run() {
  const referencedItemIds = new Set();
  const referencedGroupKeys = new Set();
  const referencedSetIds = new Set();
  const statLabels = {};
  const globalGroups = {};
  const globalSets = {};
  const globalPageSetMembers = new Map();
  const globalItems = {};
  const globalChains = {};
  const classesOut = {};
  const rawTimelineCoverage = new Map();

  for (const cls of CLASS_LIST) {
    console.log(`[bis] Fetching ${cls.key} (${cls.slug})...`);
    const [mainHtml, dataAll, chainsJson, pool] = await Promise.all([
      fetchText(`${BASE_URL}/zh/bis/${cls.slug}/`),
      fetchJson(`${BASE_URL}/zh/bis-levels/${cls.slug}/data-all.json`),
      fetchJson(`${BASE_URL}/zh/bis-levels/${cls.slug}/chains.json`),
      fetchJson(`${BASE_URL}/zh/bis-pool/${cls.slug}.json`),
    ]);

    const profiles = extractScriptJsonById(mainHtml, 'bis-custom-profiles') || {};
    const labels = extractScriptJsonById(mainHtml, 'bis-stat-labels') || {};
    Object.assign(statLabels, labels);
    const pageItemData = extractScriptJsonById(mainHtml, 'item-data') || {};
    const pageItemSets = extractScriptJsonById(mainHtml, 'item-sets') || { items: {}, sets: {} };

    const bandResponses = await Promise.all(
      BAND_ENDPOINTS.map(async band => ({
        band,
        json: await fetchJson(`${BASE_URL}/zh/bis-band/${cls.slug}/all/${band}.json`),
      }))
    );

    const poolItemById = new Map();
    for (const it of pool.items || []) {
      poolItemById.set(Number(it.id), it);
    }
    const poolTips = pool.tips || {};
    for (const [gk, gv] of Object.entries(pool.groups || {})) {
      if (!globalGroups[gk] && Array.isArray(gv)) {
        globalGroups[gk] = { n: gv[0] || gk, lv: gv[2] || '' };
      }
    }

    const poolSetByItem = new Map();
    const poolSetById = new Map();
    for (const s of pool.sets || []) {
      const sid = String(s.id);
      poolSetById.set(sid, s);
      for (const itemId of s.items || []) {
        poolSetByItem.set(Number(itemId), sid);
      }
    }
    for (const [midStr, sidVal] of Object.entries(pageItemSets.items || {})) {
      const sid = String(sidVal);
      const mid = Number(midStr);
      if (!mid) continue;
      if (!globalPageSetMembers.has(sid)) globalPageSetMembers.set(sid, new Set());
      globalPageSetMembers.get(sid).add(mid);
    }

    const specMap = {};
    for (const [specKey, prof] of Object.entries(profiles)) {
      specMap[specKey] = {
        name: SPEC_ZH_NAMES[cls.key]?.[specKey] || prof.en || specKey,
        weights: prof.defaultWeights || [],
        hitWeight: Number(prof.hitWeight) || 0,
        talentHit: Number(prof.talentHit) || 0,
        spellHit: prof.spellHit ? 1 : 0,
        offHandHit: Number(prof.offHandHit) || 0,
        armorWorth: Number(prof.armorWorth) || 0,
        schools: prof.schools || {},
        bands: {},
        timeline: {},
      };
    }

    const gearSources = [
      { band: '60', blocks: parseFactionBlocks(mainHtml) },
      ...bandResponses.map(({ band, json }) => ({
        band,
        blocks: parseFactionBlocks(json.html || ''),
      })),
    ];

    // 临时收集本职业各 gear 块引用的 i/g/q 补充源
    const extraGearItems = new Map(); // id -> { stats, src }
    const extraChains = new Map(); // key -> compactChain

    for (const { band, blocks } of gearSources) {
      for (const blk of blocks) {
        const sp = specMap[blk.spec];
        if (!sp) continue;
        if (!sp.bands[band]) sp.bands[band] = {};

        const bandVariantKey = `${blk.faction}|${blk.prof === 'both' ? 'all' : blk.prof}`;
        const bis = parseChosenSlots(blk.gear.c, `${cls.key}.${blk.spec} band ${band} (${bandVariantKey})`);
        const alts = {};
        for (const [rawSlot, idList] of Object.entries(blk.gear.o || {})) {
          if (rawSlot === 'Shirt' || rawSlot === 'Tabard') continue;
          const normSlot = normalizeSlotName(rawSlot);
          const trimmed = (idList || []).map(Number).filter(n => n > 0).slice(0, MAX_ALTS_PER_SLOT);
          if (trimmed.length > 0) {
            alts[normSlot] = trimmed;
            for (const id of trimmed) referencedItemIds.add(id);
          }
        }
        for (const id of Object.values(bis)) {
          if (id > 0) referencedItemIds.add(id);
        }

        for (const [gk, gv] of Object.entries(blk.gear.g || {})) {
          if (!globalGroups[gk] && Array.isArray(gv)) {
            globalGroups[gk] = { n: gv[0] || gk, lv: gv[2] || '' };
          }
        }

        for (const [idStr, info] of Object.entries(blk.gear.i || {})) {
          const id = Number(idStr);
          if (!id || !Array.isArray(info)) continue;
          const prev = extraGearItems.get(id) || {};
          const srcEntry = { t: info[2] || '', s: info[3] || '' };
          if (info[6]) srcEntry.g = info[6];
          if (info[7]) srcEntry.lv = info[7];
          prev[blk.faction] = srcEntry;
          prev.stats = prev.stats || info[9];
          prev.statStr = prev.statStr || info[1];
          extraGearItems.set(id, prev);
        }

        for (const [idStr, rawChain] of Object.entries(blk.gear.q || {})) {
          const compacted = compactChain(rawChain);
          if (compacted) {
            extraChains.set(`${blk.faction}:${idStr}`, compacted);
          }
        }

        const payload = { bis, alts };
        if (blk.prof === 'both') {
          sp.bands[band][`${blk.faction}|all`] = payload;
        } else {
          sp.bands[band][`${blk.faction}|${blk.prof}`] = payload;
        }
      }
    }

    // 压平 bands：若 <faction>|none 与 <faction>|all 完全一致则省去 none
    for (const sp of Object.values(specMap)) {
      for (const bandObj of Object.values(sp.bands)) {
        for (const faction of ['alliance', 'horde']) {
          const aKey = `${faction}|all`;
          const nKey = `${faction}|none`;
          if (bandObj[aKey] && bandObj[nKey] && sameJson(bandObj[aKey], bandObj[nKey])) {
            delete bandObj[nKey];
          }
        }
      }
    }

    // 处理 10-60 级逐级差分表，并在差分前记录原始逐级覆盖与起始配装有效性
    for (const [tKey, tVal] of Object.entries(dataAll.t || {})) {
      const [specKey, faction, prof] = tKey.split('|');
      const sp = specMap[specKey];
      if (!sp) continue;
      if (!tVal?.l || typeof tVal.l !== 'object') {
        rawTimelineCoverage.set(`${cls.key}|${specKey}|${faction}|${prof}`, {
          levelCount: 0,
          minLv: null,
          maxLv: null,
          startNonZero: 0,
          missingLevels: Array.from({ length: 51 }, (_, i) => i + 10),
          emptyLevels: [],
          diffKeyCount: 0,
        });
        continue;
      }
      const rawLevels = Object.keys(tVal.l)
        .map(Number)
        .filter(n => Number.isFinite(n))
        .sort((a, b) => a - b);
      const minLv = rawLevels[0];
      const maxLv = rawLevels[rawLevels.length - 1];
      const startMap = minLv != null
        ? parseLevelEntries(tVal.l[String(minLv)], `${cls.key}.${specKey} ${faction}|${prof} Lv.${minLv}`)
        : {};
      const startNonZero = Object.values(startMap).filter(id => id > 0).length;
      const missingLevels = [];
      const emptyLevels = [];
      for (let lv = 10; lv <= 60; lv++) {
        const rawEntry = tVal.l[String(lv)];
        if (!Array.isArray(rawEntry)) {
          missingLevels.push(lv);
        } else {
          const lvMap = parseLevelEntries(rawEntry, `${cls.key}.${specKey} ${faction}|${prof} Lv.${lv}`);
          const nonZero = Object.values(lvMap).filter(id => id > 0).length;
          if (nonZero <= 0) emptyLevels.push(lv);
        }
      }
      for (const entries of Object.values(tVal.l)) {
        for (const [, id] of entries) {
          if (Number(id) > 0) referencedItemIds.add(Number(id));
        }
      }
      const diff = encodeDiffTimeline(tVal.l, `${cls.key}.${specKey} ${faction}|${prof}`);
      rawTimelineCoverage.set(`${cls.key}|${specKey}|${faction}|${prof}`, {
        levelCount: rawLevels.length,
        minLv,
        maxLv,
        startNonZero,
        missingLevels,
        emptyLevels,
        diffKeyCount: Object.keys(diff).length,
      });
      sp.timeline[`${faction}|${prof}`] = diff;
    }

    for (const sp of Object.values(specMap)) {
      for (const faction of ['alliance', 'horde']) {
        const aKey = `${faction}|all`;
        const nKey = `${faction}|none`;
        // 只有在 none 变体「真的存在且与 all 完全一致」时才省略。
        // 若上游只有 none、没有 all，说明该阵营的专业档位是独立数据，必须保留。
        if (sp.timeline[aKey] && sp.timeline[nKey] && sameJson(sp.timeline[aKey], sp.timeline[nKey])) {
          delete sp.timeline[nKey];
        }
      }
    }

    // 合并 chains.json + extraChains
    for (const [ck, rawChain] of Object.entries(chainsJson || {})) {
      const compacted = compactChain(rawChain);
      if (compacted) extraChains.set(ck, compacted);
    }

    // 组装本职业引用到的物品详情（按阵营去重合并进 globalItems）
    const classItemIds = new Set();
    for (const sp of Object.values(specMap)) {
      for (const bandObj of Object.values(sp.bands)) {
        for (const variant of Object.values(bandObj)) {
          for (const id of Object.values(variant.bis || {})) if (id > 0) classItemIds.add(id);
          for (const list of Object.values(variant.alts || {})) {
            for (const id of list) if (id > 0) classItemIds.add(id);
          }
        }
      }
      for (const tl of Object.values(sp.timeline)) {
        for (const delta of Object.values(tl)) {
          for (const id of Object.values(delta)) if (id > 0) classItemIds.add(id);
        }
      }
    }

    for (const id of classItemIds) {
      const idStr = String(id);
      const pItem = poolItemById.get(id);
      const tip = poolTips[idStr] || pageItemData[idStr] || {};
      const extra = extraGearItems.get(id) || {};
      const aRow = dataAll.rows?.alliance?.[idStr];
      const hRow = dataAll.rows?.horde?.[idStr];

      const srcAlliance = enrichCrafterOnlyProfession(
        compactSource(pItem?.side?.alliance) ||
          extra.alliance ||
          (aRow ? { t: aRow[2] || '', s: aRow[3] || '', g: aRow[6] || undefined, lv: aRow[7] || undefined } : null)
      );
      const srcHorde = enrichCrafterOnlyProfession(
        compactSource(pItem?.side?.horde) ||
          extra.horde ||
          (hRow ? { t: hRow[2] || '', s: hRow[3] || '', g: hRow[6] || undefined, lv: hRow[7] || undefined } : null)
      );

      const src = {};
      if (srcAlliance && srcHorde && sameJson(srcAlliance, srcHorde)) {
        src.both = srcAlliance;
      } else {
        if (srcAlliance) src.alliance = srcAlliance;
        if (srcHorde) src.horde = srcHorde;
      }
      if (srcAlliance?.g) referencedGroupKeys.add(srcAlliance.g);
      if (srcHorde?.g) referencedGroupKeys.add(srcHorde.g);

      const setId = poolSetByItem.get(id) || (pageItemSets.items?.[idStr] ? String(pageItemSets.items[idStr]) : undefined);
      if (setId) {
        referencedSetIds.add(setId);
        if (!globalSets[setId]) {
          const ps = poolSetById.get(setId);
          const pageSet = pageItemSets.sets?.[setId];
          if (ps) {
            globalSets[setId] = {
              n: ps.name,
              total: (ps.items || []).length,
              items: ps.items || [],
              bonuses: (ps.bonuses || []).map(b => [b[0], b[1]]),
            };
          } else if (pageSet) {
            const members = [...(globalPageSetMembers.get(setId) || [])];
            globalSets[setId] = {
              n: pageSet.name,
              total: pageSet.total || members.length || 0,
              items: members,
              bonuses: pageSet.bonuses || [],
            };
          }
        }
      }

      const existing = globalItems[idStr];
      const stats = (pItem?.stats && pItem.stats.length > 0) ? pItem.stats : (extra.stats || (aRow && aRow[9]) || (hRow && hRow[9]) || []);
      const name = tip.name || pItem?.nameEn || `物品 #${id}`;
      const qualityNum = QUALITY_TO_NUM[tip.quality] ?? 1;
      const ilvl = Number(tip.itemLevel || pItem?.ilvl || 0);
      const reqLv = Number(tip.requiredLevel || 0);
      const rawSlot = pItem?.slot || '';
      const slot = rawSlot === 'Relic' ? 'Relic' : normalizeSlotName(rawSlot);
      const is2H = pItem?.sub === 'Two-Hand' ? 1 : undefined;
      const statStr = pItem?.statStr || extra.statStr || (aRow && aRow[1]) || (hRow && hRow[1]) || '';

      if (!existing) {
        globalItems[idStr] = {
          n: name,
          q: qualityNum,
          ilvl,
          ...(reqLv > 0 ? { reqLv } : {}),
          ...(slot ? { slot } : {}),
          ...(is2H ? { is2H: 1 } : {}),
          ...(statStr ? { statStr } : {}),
          ...(stats.length > 0 ? { stats } : {}),
          ...(setId ? { setId } : {}),
          ...(Object.keys(src).length > 0 ? { src } : {}),
        };
      } else {
        if (!existing.src) existing.src = {};
        if (src.both && !existing.src.both) existing.src.both = src.both;
        if (src.alliance && !existing.src.alliance && !existing.src.both) existing.src.alliance = src.alliance;
        if (src.horde && !existing.src.horde && !existing.src.both) existing.src.horde = src.horde;
        if ((!existing.stats || existing.stats.length === 0) && stats.length > 0) existing.stats = stats;
        if (!existing.statStr && statStr) existing.statStr = statStr;
        if (!existing.setId && setId) existing.setId = setId;
      }

      // 收录该物品关联的任务链
      const aChain = extraChains.get(`alliance:${idStr}`);
      const hChain = extraChains.get(`horde:${idStr}`);
      if (aChain && hChain && sameJson(aChain, hChain)) {
        globalChains[idStr] = aChain;
      } else {
        if (aChain) globalChains[`alliance:${idStr}`] = aChain;
        if (hChain) globalChains[`horde:${idStr}`] = hChain;
      }
    }

    classesOut[cls.key] = { specs: specMap };
  }

  // 只保留实际引用到的 groups 与 sets
  const trimmedGroups = {};
  for (const gk of referencedGroupKeys) {
    if (globalGroups[gk]) trimmedGroups[gk] = globalGroups[gk];
  }
  const trimmedSets = {};
  for (const sid of referencedSetIds) {
    if (globalSets[sid]) trimmedSets[sid] = globalSets[sid];
  }

  // 补齐 set.items（若某些套装来自跨职业 pageItemSets 或未被 pool 收录的成员）
  for (const [sid, setObj] of Object.entries(trimmedSets)) {
    for (const nid of globalPageSetMembers.get(sid) || []) {
      if (!setObj.items.includes(nid)) {
        setObj.items.push(nid);
      }
    }
    if (!setObj.total || setObj.total < setObj.items.length) {
      setObj.total = setObj.items.length;
    }
  }
  for (const [idStr, item] of Object.entries(globalItems)) {
    const setObj = item.setId && trimmedSets[item.setId];
    if (setObj) {
      const nid = Number(idStr);
      if (!setObj.items.includes(nid)) {
        setObj.items.push(nid);
      }
      if (!setObj.total || setObj.total < setObj.items.length) {
        setObj.total = setObj.items.length;
      }
    }
  }

  // 写入前校验全职业、全专精、全档位及时间轴覆盖完整性，校验失败时不覆盖既有快照
  const requiredBands = ['20', '30', '40', '50', '60', '60-pvp'];
  const problems = [];
  for (const cls of CLASS_LIST) {
    const cObj = classesOut[cls.key];
    if (!cObj || !cObj.specs) {
      problems.push(`缺少职业 ${cls.key}`);
      continue;
    }
    const expectedSpecs = Object.keys(SPEC_ZH_NAMES[cls.key] || {});
    for (const sk of expectedSpecs) {
      const sp = cObj.specs[sk];
      if (!sp) {
        problems.push(`${cls.key} 缺少专精 ${sk}`);
        continue;
      }
      if (!Array.isArray(sp.weights) || sp.weights.length === 0) {
        problems.push(`${cls.key}.${sk} 缺少属性权重`);
      }
      for (const bk of requiredBands) {
        const bandObj = sp.bands?.[bk];
        if (!bandObj?.['alliance|all']?.bis || !bandObj?.['horde|all']?.bis) {
          problems.push(`${cls.key}.${sk} 缺少档位 ${bk} 的阵营配装`);
          continue;
        }
        // 覆盖校验要遍历「实际存在」的每个阵营/专业变体，而不只是 all：
        // 上游若只给某职业出了专业专有档位，那个变体才是玩家真正会看到的配装。
        for (const [variantKey, v] of Object.entries(bandObj)) {
          if (!variantKey.endsWith('|none') && !v?.bis) {
            problems.push(`${cls.key}.${sk} 档位 ${bk} (${variantKey}) 缺少 bis 配装`);
          }
          const bisVals = Object.values(v?.bis || {}).filter(id => Number(id) > 0);
          if (bisVals.length === 0) {
            problems.push(`${cls.key}.${sk} 档位 ${bk} (${variantKey}) 有效目标装备为空`);
          }
        }
      }
      for (const faction of ['alliance', 'horde']) {
        for (const prof of ['all', 'none']) {
          const tlKey = `${faction}|${prof}`;
          const cov = rawTimelineCoverage.get(`${cls.key}|${sk}|${faction}|${prof}`);
          const diffObj = sp.timeline?.[tlKey];
          // 上游存在这个 none 时间轴（原始或差分）就必须完整校验；两边都没有才允许省略。
          if (prof === 'none' && !cov && !diffObj) continue;
          if (!cov) {
            problems.push(`${cls.key}.${sk} 缺少 ${faction} (${prof}) 原始 10-60 逐级时间轴`);
          } else {
            if (cov.missingLevels.length > 0) {
              problems.push(`${cls.key}.${sk} (${tlKey}) 原始时间轴缺失等级: ${cov.missingLevels.slice(0, 5).join(',')}`);
            }
            if ((cov.emptyLevels || []).length > 0) {
              problems.push(`${cls.key}.${sk} (${tlKey}) 原始时间轴存在空目标等级: ${cov.emptyLevels.slice(0, 5).join(',')}`);
            }
            if (cov.startNonZero <= 0) {
              problems.push(`${cls.key}.${sk} (${tlKey}) 起始等级(Lv.${cov.minLv ?? '?'})有效配装为空`);
            }
            if ((cov.diffKeyCount || 0) <= 0) {
              problems.push(`${cls.key}.${sk} (${tlKey}) 原始差分时间轴为空`);
            }
          }
          if ((prof === 'all' || diffObj !== undefined) && (!diffObj || Object.keys(diffObj).length === 0)) {
            problems.push(`${cls.key}.${sk} (${tlKey}) 差分时间轴为空`);
          }
        }
      }
    }
  }
  if (Object.keys(globalItems).length < 100) {
    problems.push(`物品库数量异常偏少: ${Object.keys(globalItems).length}`);
  }
  // 上游若换了部位名（如 Shoulder → Shoulders），物品 ID 仍是正数、上面按 ID 统计的校验会通过，
  // 但 BisGuide.lua 的 SLOT_DEFS 根本遍历不到这个键，该档位在游戏里就是空的。
  for (const [slot, where] of unrecognizedSlots) {
    problems.push(`部位名 "${slot}" 无法被 BisGuide.lua 识别（首次出现于 ${where || '未知位置'}），请核对上游部位拼写或补充别名映射`);
  }
  if (problems.length > 0) {
    throw new Error(`BiS 快照覆盖度校验未通过（保留原有快照不覆盖）：\n  - ${problems.join('\n  - ')}`);
  }

  const totalSpecs = Object.values(classesOut).reduce((acc, c) => acc + Object.keys(c.specs).length, 0);
  const output = {
    meta: {
      source: `${BASE_URL}/zh/bis/`,
      updatedAt: new Date().toISOString().slice(0, 10),
      classCount: Object.keys(classesOut).length,
      specCount: totalSpecs,
      itemCount: Object.keys(globalItems).length,
      groupCount: Object.keys(trimmedGroups).length,
      setCount: Object.keys(trimmedSets).length,
      chainCount: Object.keys(globalChains).length,
    },
    statLabels,
    groups: trimmedGroups,
    sets: trimmedSets,
    items: globalItems,
    chains: globalChains,
    classes: classesOut,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  const tmpPath = `${OUT_PATH}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(output), 'utf8');
    fs.renameSync(tmpPath, OUT_PATH);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
  const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  console.log(`[✓] BiS 快照已写入 ${OUT_PATH} (${kb} KB)`);
  console.log(`    职业=${output.meta.classCount}, 专精=${output.meta.specCount}, 物品=${output.meta.itemCount}, 分组=${output.meta.groupCount}, 套装=${output.meta.setCount}, 任务链=${output.meta.chainCount}`);
}

run().catch(err => {
  console.error('[!] 生成 BiS 快照失败:', err);
  process.exit(1);
});
