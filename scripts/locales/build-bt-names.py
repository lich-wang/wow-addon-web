# -*- coding: utf-8 -*-
"""Build scripts/locales/bt_names.json for the Blackthornes Tradeskills zhCN patch.

Blackthornes keeps trainer, vendor, flight-master and zone names in English data
tables (Data/LearnSpots.lua, Data/RecipeBook.lua, Data/VendorSpots.lua,
Data/ForeverVendorSpots.lua, Data/ForeverWritCustomers.lua, Data/Travel.lua).
Those names never pass through Locale/zhCN.lua, so a zhCN client still shows
them in English -- including the "Show the Way" chat lines and tooltips.

This script collects the client's own Chinese names from data the site already
downloads, plus a small curated list of classic town names, and writes a plain
JSON map of English -> Chinese. fetch-addons.js reads that map when it patches
the addon: it appends `L["<english>"] = "<chinese>"` lines to Locale/zhCN.lua
(the addon's L table falls back to the key, so other clients are unaffected)
and wraps the places that print a name in `ns.Names.Get(...)`.

Sources
  QuestieDB        .cache/upstream-addons/questie-db-forever.zip
                   baked NPC names by ID + the zhCN localisation block
  Questie          .cache/upstream-addons/questie-core.zip
                   zone translations (Questie/Localization/Translations/Zones)
  DungeonsForever  .cache/upstream-addons/dungeonsforever.zip
                   profession trainers carry English and Chinese side by side
  Mapzeroth        .cache/upstream-addons/mapzeroth.zip (optional)
                   town and dock display names

Run from the repo root:  python -X utf8 scripts/locales/build-bt-names.py
"""
import base64
import json
import os
import re
import struct
import sys
import zipfile
import zlib

sys.stdout.reconfigure(encoding='utf-8')

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, '.cache')
UPSTREAM = os.path.join(CACHE, 'upstream-addons')
BT_DIR = os.path.join(CACHE, 'bt_src', 'Blackthornes_TS')
OUT = os.path.join(ROOT, 'scripts', 'locales', 'bt_names.json')

QUESTIE_DB = os.path.join(UPSTREAM, 'questie-db-forever.zip')
QUESTIE_CORE = os.path.join(UPSTREAM, 'questie-core.zip')
DUNGEONS = os.path.join(UPSTREAM, 'dungeonsforever.zip')
MAPZEROTH = os.path.join(UPSTREAM, 'mapzeroth.zip')

# Town names the addon prints that no shipped data names in Chinese. Kept short
# on purpose: a name left out here simply stays English, which is no worse than
# today. Anything uncertain is left out rather than guessed.
CURATED_PLACES = {
    'Aerie Peak': '鹰巢山',
    'Astranaar': '阿斯特兰纳',
    'Auberdine': '奥伯丁',
    'Bloodvenom Post': '血毒岗哨',
    'Booty Bay': '藏宝海湾',
    'Brackenwall Village': '蕨墙村',
    'Camp Mojache': '莫沙彻营地',
    'Camp Taurajo': '陶拉祖营地',
    'Cenarion Hold': '塞纳里奥要塞',
    'Chillwind Camp': '冰风岗',
    'Crossroads': '十字路口',
    'The Crossroads': '十字路口',
    "Grom'gol": '格罗姆高营地',
    'Crown Guard Tower': '皇冠哨塔',
    'Eastwall Tower': '东墙哨塔',
    'Northpass Tower': '北谷哨塔',
    'Plaguewood Tower': '病木哨塔',
    'Thalanaar': '萨兰纳尔',
    'Darkshire': '夜色镇',
    'Everlook': '永望镇',
    'Feathermoon': '羽月要塞',
    'Feathermoon Stronghold': '羽月要塞',
    'Flame Crest': '烈焰峰',
    'Freewind Post': '乱风岗',
    'Gadgetzan': '加基森',
    'Hammerfall': '落锤镇',
    'Kargath': '卡加斯',
    'Lakeshire': '湖畔镇',
    "Light's Hope Chapel": '圣光之愿礼拜堂',
    "Marshal's Refuge": '马绍尔营地',
    'Menethil Harbor': '米奈希尔港',
    "Morgan's Vigil": '摩根的岗哨',
    'Nethergarde Keep': '守望堡',
    'Nighthaven': '永夜港',
    "Nijel's Point": '尼耶尔前哨站',
    'Powderfuse Port': '引信港',
    'Farholde Keep': '远霍德堡',
    'Ratchet': '棘齿城',
    'Refuge Pointe': '避难谷地',
    'Revantusk Village': '恶齿村',
    "Rog'mar": '洛格玛',
    "Rut'theran Village": '鲁瑟兰村',
    'Sentinel Hill': '哨兵岭',
    'Shadowprey Village': '葬影村',
    'Southshore': '南海镇',
    'Splintertree Post': '碎木岗哨',
    'Stonard': '斯通纳德',
    'Stonetalon Peak': '石爪峰',
    'Stormwind': '暴风城',
    'Sun Rock Retreat': '烈日石居',
    'Talonbranch Glade': '刺枝林地',
    'Talrendis Point': '塔伦迪斯营地',
    'Tarren Mill': '塔伦米尔',
    'The Sepulcher': '瑟伯切尔',
    'Thelsamar': '塞尔萨玛',
    'Theramore': '塞拉摩',
    'Thorium Point': '瑟银哨塔',
    'Valormok': '瓦罗莫克',
    "Zoram'gar Outpost": '佐拉姆加前哨站',
    'Uldaman': '奥达曼',
    'Hillsbrad Tailor': '希尔斯布莱德裁缝',
    'Pyrewood Tailor': '焚木村裁缝',
}


# ---------------------------------------------------------------------------
# QuestieDB: CBOR rows and the zhCN localisation block
# ---------------------------------------------------------------------------

def _cbor(buf, st):
    if st[0] >= len(buf):
        return None
    initial = buf[st[0]]
    st[0] += 1
    major, info = initial >> 5, initial & 31

    def length():
        if info < 24:
            return info
        if info == 24:
            value = buf[st[0]]
            st[0] += 1
            return value
        if info == 25:
            value = struct.unpack_from('>H', buf, st[0])[0]
            st[0] += 2
            return value
        if info == 26:
            value = struct.unpack_from('>I', buf, st[0])[0]
            st[0] += 4
            return value
        if info == 27:
            value = struct.unpack_from('>Q', buf, st[0])[0]
            st[0] += 8
            return value
        return 0

    if major == 0:
        return length()
    if major == 1:
        return -1 - length()
    if major == 2:
        size = length()
        value = buf[st[0]:st[0] + size]
        st[0] += size
        return value
    if major == 3:
        size = length()
        value = buf[st[0]:st[0] + size].decode('utf-8', 'replace')
        st[0] += size
        return value
    if major == 4:
        return [_cbor(buf, st) for _ in range(length())]
    if major == 5:
        out = {}
        for _ in range(length()):
            key = _cbor(buf, st)
            out[key] = _cbor(buf, st)
        return out
    if major == 6:
        length()
        return _cbor(buf, st)
    return None


class QuestieToc:
    """The `## X-*` metadata keys of QuestieDB's TOC, chunks joined."""

    def __init__(self, text):
        self.values = {}
        self.chunks = {}
        for line in text.splitlines():
            m = re.match(r'^## (X-[^:]+):\s*(.*)$', line)
            if not m:
                continue
            key, value = m.group(1).strip(), m.group(2).strip()
            chunked = re.match(r'^(.*)-(\d+)$', key)
            if chunked and chunked.group(1) in self.values:
                self.chunks.setdefault(chunked.group(1), {})[int(chunked.group(2))] = value
            else:
                self.values[key] = value

    def get(self, key):
        head = self.values.get(key)
        if head is None:
            return None
        parts = self.chunks.get(key)
        if not parts:
            return head
        return ''.join(parts.get(i, '') for i in range(1, max(parts) + 1))


def decode_payload(text):
    if not text:
        return None
    raw = base64.b64decode(text)
    data = raw
    if raw[:2] == b'\x78\x9c' or raw[:2] == b'\x78\xda':
        data = zlib.decompress(raw)
    return _cbor(data, [0])


def questie_npc_names():
    if not os.path.exists(QUESTIE_DB):
        return {}
    with zipfile.ZipFile(QUESTIE_DB) as zf:
        toc_name = next((n for n in zf.namelist() if n.endswith('.toc')), None)
        if not toc_name:
            return {}
        toc = QuestieToc(zf.read(toc_name).decode('utf-8', 'replace'))
    ids = decode_payload(toc.get('X-Npc-IDS')) or []
    block = decode_payload(toc.get('X-l10n-zhCN-Npc')) or [[], {}]
    translated = block[0] if block else []
    pairs = {}
    for index, npc_id in enumerate(ids):
        if index >= len(translated):
            break
        value = translated[index]
        if isinstance(value, bytes):
            zh = value.decode('utf-8', 'replace')
        elif isinstance(value, str):
            zh = value
        else:
            continue
        row = decode_payload(toc.get('X-Npc-%d-S' % npc_id))
        if not isinstance(row, dict):
            continue
        en = row.get(1)
        if isinstance(en, bytes):
            en = en.decode('utf-8', 'replace')
        if isinstance(en, str) and en and en != zh:
            pairs.setdefault(en, zh)
    return pairs


# ---------------------------------------------------------------------------
# Questie zone translations
# ---------------------------------------------------------------------------

def questie_zone_names():
    if not os.path.exists(QUESTIE_CORE):
        return {}
    out = {}
    with zipfile.ZipFile(QUESTIE_CORE) as zf:
        for name in zf.namelist():
            if not re.search(r'Questie/Localization/Translations/Zones/[^/]+\.lua$', name):
                continue
            text = zf.read(name).decode('utf-8', 'replace')
            starts = [(m.start(), m.group(1)) for m in re.finditer(r'\n\s{4}\["([^"]+)"\] = \{', text)]
            for index, (start, key) in enumerate(starts):
                end = starts[index + 1][0] if index + 1 < len(starts) else len(text)
                body = text[start:end]
                zh = re.search(r'\["zhCN"\] = "([^"]*)"', body)
                if zh and zh.group(1) and key not in out:
                    out[key] = zh.group(1)
    return out


# ---------------------------------------------------------------------------
# DungeonsForever trainer rows: town and zone names side by side
# ---------------------------------------------------------------------------

def dungeons_place_names():
    if not os.path.exists(DUNGEONS):
        return {}
    out = {}
    with zipfile.ZipFile(DUNGEONS) as zf:
        for name in zf.namelist():
            if not name.endswith('Data_ProfTrainers.lua') or '/enUS/' in name:
                continue
            text = zf.read(name).decode('utf-8', 'replace')
            for m in re.finditer(r'loc_en = "([^"]*)",\s*loc_zh = "([^"]*)"', text):
                en_parts = [part.strip() for part in m.group(1).split(',')]
                zh_parts = [part.strip() for part in m.group(2).split('·')]
                if len(en_parts) != len(zh_parts):
                    continue
                for en, zh in zip(en_parts, zh_parts):
                    if en and zh and en != zh:
                        out.setdefault(en, zh)
    return out


# ---------------------------------------------------------------------------
# The names Blackthornes can print, read from its own data tables
# ---------------------------------------------------------------------------

def blackthornes_names():
    if not os.path.isdir(BT_DIR):
        return set(), set()
    names, zones = set(), set()

    def read(rel):
        with open(os.path.join(BT_DIR, rel), encoding='utf-8') as fh:
            return fh.read()

    learn = read('Data/LearnSpots.lua')
    trainers = learn[learn.index('Spots.TRAINERS = {'):learn.index('\n-- ["vendor|zone"]')]
    for m in re.finditer(r'\{\s*"([^"]*)",\s*"([^"]*)"', trainers):
        names.add(m.group(1))
        zones.add(m.group(2))
    for m in re.finditer(r'\["([^"]*)\|([^"]*)"\]\s*=\s*\{', learn):
        names.add(m.group(1))
        zones.add(m.group(2))

    book = read('Data/RecipeBook.lua')
    for m in re.finditer(r'v = \{ "([^"]*)", "([^"]*)"', book):
        names.add(m.group(1))
        zones.add(m.group(2))

    vendor_spots = read('Data/VendorSpots.lua')
    for m in re.finditer(r'\[\d+\] = \{ "([^"]*)", "([^"]*)"', vendor_spots):
        names.add(m.group(1))
        zones.add(m.group(2))

    for rel in ('Data/ForeverVendorSpots.lua', 'Data/ForeverTrainerSpots.lua'):
        try:
            text = read(rel)
        except OSError:
            continue
        for m in re.finditer(r'\[\d+\] = \{\s*"([^"]*)"', text):
            names.add(m.group(1))

    writs = read('Data/ForeverWritCustomers.lua')
    for m in re.finditer(r'name = "([^"]*)", zone = "([^"]*)"', writs):
        names.add(m.group(1))
        zones.add(m.group(2))

    learn_next = read('Logic/LearnNext.lua')
    # RANK_TRAINERS holds trainer names; the recipe name sets right after it
    # (WEAPON_CRAFTS, ARMOR_CRAFTS) are recipes, not people, so the slice stops
    # at the table's own closing brace.
    ranks_at = learn_next.index('LearnNext.RANK_TRAINERS = {')
    ranks_end = learn_next.index('\n}\n', ranks_at)
    ranks = learn_next[ranks_at:ranks_end]
    for m in re.finditer(r'Set\(((?:"[^"]*"(?:,\s*)?)+)\)', ranks):
        for inner in re.finditer(r'"([^"]*)"', m.group(1)):
            names.add(inner.group(1))
    towns_at = learn_next.index('LearnNext.TOWNS = {')
    towns_block = learn_next[towns_at:learn_next.index('\n}', towns_at)]
    for m in re.finditer(r'\[\s*"([^"]*)"\s*\] = "([^"]*)"', towns_block):
        names.add(m.group(1))
        zones.add(m.group(2))
    for m in re.finditer(r'\{ "([^"]*)", "([^"]*)", [\d.]+, [\d.]+, "[A-Z]*", \d+, "([^"]*)" \}', learn_next):
        names.add(m.group(1))
        zones.add(m.group(2))
        names.add(m.group(3))

    travel = read('Data/Travel.lua')
    flights_at = travel.index('flights = {')
    docks_at = travel.index('docks = {', flights_at)
    rides_at = travel.index('rides = {', docks_at)
    for m in re.finditer(r'\[\d+\] = \{ "([^"]*)"', travel[flights_at:docks_at]):
        names.add(m.group(1).split(',')[0].strip())
    for m in re.finditer(r'= \{ "([^"]*)"', travel[docks_at:rides_at]):
        names.add(m.group(1))
    for m in re.finditer(r'\["([^"]*)"\] = \d+', read('Data/TravelZones.lua')):
        zones.add(m.group(1))

    names.discard('')
    names.discard('vendor')
    zones.discard('')
    zones.discard('zone')
    return names, zones


def fail(message):
    """打印原因并以非零状态退出，绝不覆盖已有的名字表。"""
    print('error: ' + message, file=sys.stderr)
    sys.exit(1)


def main():
    # 采集源必须先到位：缺了上游包或插件目录时，采集结果会是空表。
    # 这时宁可失败退出，也不能用空表覆盖掉仓库里已有的好数据。
    if not os.path.isdir(BT_DIR):
        fail('Blackthornes 未解包：缺少 %s（先运行 scripts/fetch-addons.js --only=blackthornes）' % BT_DIR)

    npc_source = questie_npc_names()
    if not npc_source:
        fail('QuestieDB NPC 名称为空：缺少或无法解析 %s' % QUESTIE_DB)
    zone_source = questie_zone_names()
    if not zone_source:
        fail('Questie 地区名称为空：缺少或无法解析 %s' % QUESTIE_CORE)
    place_source = dungeons_place_names()
    place_source.update(CURATED_PLACES)

    names, zones = blackthornes_names()
    if not names:
        fail('没有从 %s 采集到任何 NPC 名，拒绝写出空名字表' % BT_DIR)

    npc = {name: npc_source[name] for name in sorted(names) if name in npc_source}
    if not npc:
        fail('Blackthornes 的 NPC 名一个都没对上中文来源，拒绝写出空表')

    place = {}
    for name in sorted(names | zones):
        if name in npc:
            continue
        zh = place_source.get(name) or zone_source.get(name)
        if zh and zh != name:
            place[name] = zh

    missing_npc = sorted(n for n in names if n not in npc)
    missing_place = sorted(n for n in (names | zones) if n not in npc and n not in place)
    print('npc %d/%d translated' % (len(npc), len(names)))
    print('place %d translated' % len(place))
    if missing_npc:
        print('untranslated NPC (%d): %s' % (len(missing_npc), json.dumps(missing_npc, ensure_ascii=False)))
    if missing_place:
        print('untranslated place (%d): %s' % (len(missing_place), json.dumps(missing_place, ensure_ascii=False)))

    # 先写临时文件再替换，写到一半出错也不会留下半截名字表。
    payload = json.dumps({'npc': npc, 'place': place}, ensure_ascii=False, indent=1) + '\n'
    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        fh.write(payload)
    os.replace(tmp, OUT)
    print('wrote', OUT)


if __name__ == '__main__':
    main()
