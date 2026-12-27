"""Melvor Idle 2 read-only save parser.

Reads the newest local .sav (Brotli stream, .NET BrotliStream without final
marker), decodes SaveHeader, skill levels/XP (StandardExperienceTable formula
recovered from GamesByMalcs.Melvor2.dll), bank records, equipment loadouts.

Never writes to the game directory.
"""
import datetime
import glob
import json
import math
import os
import re
import struct
import time
import uuid

import brotli

SAVE_GLOBS = [
    os.path.expandvars(r'%APPDATA%\Games By Malcs\Melvor Idle 2\steam\*\saves\*.sav'),
    os.path.expandvars(r'%APPDATA%\Games By Malcs\Melvor Idle 2\steam\*\saves\*.sav'.replace('steam', 'local')),
]
ALIVE_AGE_S = 75.0  # game autosaves every 10s; older than this => game paused/closed

# ---------------------------------------------------------------- save search

def find_save():
    cands = []
    for g in SAVE_GLOBS:
        cands.extend(glob.glob(g))
    if not cands:
        return None
    cands.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    return cands[0]


# ---------------------------------------------------------------- decompress

def decompress_bytes(d):
    dec = brotli.Decompressor()
    out = bytearray()
    for i in range(0, len(d), 8192):
        out += dec.process(d[i:i + 8192])
        while True:
            more = dec.process(b'')
            if not more:
                break
            out += more
    return bytes(out)


def decompress(path):
    with open(path, 'rb') as f:
        return decompress_bytes(f.read())


# ---------------------------------------------------------------- header


class Reader:
    def __init__(self, data):
        self.d = data
        self.pos = 0

    def u8(self):
        v = self.d[self.pos]
        self.pos += 1
        return v

    def i32(self):
        v = struct.unpack_from('<i', self.d, self.pos)[0]
        self.pos += 4
        return v

    def i64(self):
        v = struct.unpack_from('<q', self.d, self.pos)[0]
        self.pos += 8
        return v

    def read7(self):
        val = 0
        shift = 0
        while True:
            b = self.u8()
            val |= (b & 0x7f) << shift
            if not (b & 0x80):
                return val
            shift += 7

    def rstr(self):
        n = self.read7()
        s = self.d[self.pos:self.pos + n].decode('utf-8', errors='replace')
        self.pos += n
        return s


def parse_header(data):
    """SaveHeader layout (version 34, game 0.11.9-alpha.7):
    i32 version, 16B UUID, str CharacterName, str Gamemode, i64 DateTime.ToBinary,
    str ActiveEntityName, str ActiveEntityIcon, str ActiveActionName,
    str ActiveActionIcon, i32 TotalLevel, i64 GP, i64 SlayerCoins, u8 IsDemo
    """
    r = Reader(data)
    version = r.i32()
    uid = uuid.UUID(bytes=data[r.pos:r.pos + 16])
    r.pos += 16
    name = r.rstr()
    gamemode = r.rstr()
    rawts = r.i64()
    ticks = rawts & 0x3FFFFFFFFFFFFFFF
    dt = datetime.datetime(1, 1, 1) + datetime.timedelta(microseconds=ticks / 10)
    try:
        dt = dt.replace(tzinfo=datetime.timezone.utc).astimezone().replace(tzinfo=None)
    except Exception:
        pass
    entity = r.rstr()
    entity_icon = r.rstr()
    action = r.rstr()
    action_icon = r.rstr()
    total_level = r.i32()
    gp = r.i64()
    slayer = r.i64()
    is_demo = bool(r.u8())
    return {
        'Version': version, 'UUID': str(uid), 'CharacterName': name,
        'Gamemode': gamemode, 'Timestamp': dt.strftime('%Y-%m-%d %H:%M:%S'),
        'ActiveEntityName': entity, 'ActiveActionName': action,
        'ActiveEntityIcon': os.path.basename(entity_icon.replace('res://', '')),
        'ActiveActionIcon': os.path.basename(action_icon.replace('res://', '')),
        'TotalLevel': total_level, 'GP': gp, 'SlayerCoins': slayer,
        'IsDemo': is_demo, 'header_end': r.pos,
    }


# ---------------------------------------------------------------- skills

SCALING = 0.25
EXP_SCALING = 300.0
BASE = 2.0 ** (1.0 / 7.0)
SKILL_ZH = {
    'Attack': '攻击', 'Strength': '力量', 'Defence': '防御', 'Hitpoints': '生命值',
    'Ranged': '远程', 'Magic': '魔法', 'Prayer': '祝祭', 'Slayer': '屠杀者',
    'Farming': '农务', 'Ranching': '畜牧', 'Woodcutting': '伐木', 'Firemaking': '生火',
    'Fishing': '钓鱼', 'Cooking': '烹饪', 'Mining': '采矿', 'Smithing': '锻造',
    'Fletching': '弓匠', 'Crafting': '制造', 'Runecrafting': '符文锻造',
    'Hunting': '狩猎', 'Beastcrafting': '猎物加工', 'Astrology': '星象学',
    'Herblore': '草药学', 'Thieving': '扒窃', 'Agility': '灵巧',
}
SKILL_ALIASES = {v: k for k, v in SKILL_ZH.items()}
SKILL_ALIASES.update({k.lower(): k for k in SKILL_ZH})
SKILL_ALIASES.update({'远程攻击': 'Ranged', 'range': 'Ranged', 'smith': 'Smithing',
                      'fletch': 'Fletching', 'woodcut': 'Woodcutting', 'wc': 'Woodcutting'})


def resolve_skill(name):
    if name in SKILL_ZH:
        return name
    key = name.strip()
    if key in SKILL_ALIASES:
        return SKILL_ALIASES[key]
    if key.lower() in SKILL_ALIASES:
        return SKILL_ALIASES[key.lower()]
    return None


def build_xp_table(max_level=120):
    cache = [0.0] * max_level
    xp_sum = 0.0
    for level in range(1, max_level):
        xp_sum += math.floor(level + EXP_SCALING * (BASE ** level))
        cache[level] = math.floor(SCALING * xp_sum)
    return cache


XP_TABLE = build_xp_table()


def level_from_xp(xp):
    if xp <= 0:
        return 1
    for n in range(1, len(XP_TABLE)):
        if XP_TABLE[n] > xp:
            return n
    return len(XP_TABLE) - 1


def read_skills(d):
    pat = b'\nExperience\x08\x00\x00\x00'
    rows = {}
    start = 0
    while True:
        i = d.find(pat, start)
        if i < 0:
            break
        start = i + 1
        xp = struct.unpack_from('<d', d, i + len(pat))[0]
        j = d.rfind(b'MelvorBase:', max(0, i - 100), i)
        if j < 1:
            continue
        n = d[j - 1]
        key = d[j:j + n].decode('utf-8', 'replace').split(':')[-1]
        rows[key] = {'xp': round(xp, 2), 'level': level_from_xp(xp)}
    return rows


# ---------------------------------------------------------------- bank

def read7_at(d, pos):
    val = 0
    shift = 0
    while True:
        if pos >= len(d):
            return None, None
        b = d[pos]
        pos += 1
        val |= (b & 0x7f) << shift
        if not (b & 0x80):
            return val, pos
        shift += 7
        if shift > 21:
            return None, None


def _parse_bank_rec(d, pos):
    """Record: [6B LE qty][7-bit len][UTF-8 item id starting with MelvorBase:]"""
    if pos + 7 > len(d):
        return None
    qty = struct.unpack_from('<Q', d + b'\0' * 8, pos)[0] & 0xFFFFFFFFFFFF
    n, j = read7_at(d, pos + 6)
    if n is None or not (6 <= n <= 80) or j + n > len(d):
        return None
    key = d[j:j + n]
    if not key.startswith(b'MelvorBase:') or not all(32 <= c < 127 for c in key):
        return None
    return (pos, key.decode()[len('MelvorBase:'):], qty, j + n)


def _walk_bank_back_to_start(d, anchor_key=b'\x14MelvorBase:CopperOre'):
    """Bank dict is one contiguous run of [6B LE qty][len][UTF-8 "MelvorBase:<id>"].
    Walk backwards from a known record to the first record of the run."""
    i = d.find(anchor_key)
    if i < 0:
        return -1
    cur = i - 6  # record start: 6 qty bytes then len byte then key
    for _ in range(800):
        prev = None
        for p in range(cur - 1, max(-1, cur - 110), -1):
            if p + 7 > len(d) or p + 7 + 10 > cur:
                continue
            n = d[p + 6]
            if not (11 <= n <= 80) or p + 7 + n != cur:
                continue
            key = d[p + 7:cur]
            if key.startswith(b'MelvorBase:') and all(32 <= c < 127 for c in key):
                prev = p
                break
        if prev is None:
            break
        cur = prev
    return cur


_BANK_TAB_HDR = (b'\x00\x00\x00\x00\x00\xff\xff\xff\x7f\x00\x00\x00\x00'
                 b'\xff\xff\xff\x7f\x01\x00')


def _parse_bank_block(d, pos):
    """Records from pos -> (dict, end_pos). Stops at first non-record."""
    out = {}
    while True:
        rec = _parse_bank_rec(d, pos)
        if not rec:
            break
        out[rec[1]] = rec[2]
        pos = rec[3]
    return out, pos


def read_bank(d):
    """Parse the whole bank: main Inventory block + every custom tab (面板1..N).

    The save keeps bank items in separate dictionaries that partition the
    inventory (no overlap): the `Inventory` block (qty-first records, currently
    155 items starting at NormalLog) and one block per custom bank tab
    `面板N`: 19-byte header (also present before tabs) + i32 count + records in
    the same [6B LE qty][7-bit len]["MelvorBase:<id>"] format. Current save:
    Inventory 155 + tab1 6 + tab2 61 + tab3 8 + tab4 0 = 230 items (= UI 230/305).
    Returns the merged {itemId: qty}.
    """
    bank = {}
    pos = _walk_bank_back_to_start(d)
    if pos >= 0:
        inv, _ = _parse_bank_block(d, pos)
        bank.update(inv)
    start = 0
    while True:
        i = d.find(_BANK_TAB_HDR, start)
        if i < 0:
            break
        start = i + 1
        cnt = struct.unpack_from('<i', d, i + len(_BANK_TAB_HDR))[0]
        if not (0 <= cnt <= 500):
            continue
        p = i + len(_BANK_TAB_HDR) + 4
        tab = {}
        ok = True
        for _ in range(cnt):
            rec = _parse_bank_rec(d, p)
            if not rec:
                ok = False
                break
            tab[rec[1]] = rec[2]
            p = rec[3]
        if ok:
            bank.update(tab)
    return bank


# ---------------------------------------------------------------- food selection

_FOOD_ITEM_RE = re.compile(rb'MelvorBase:([A-Za-z0-9_]+)')
_FOOD_LOADOUT_RE = re.compile(rb'MelvorBase:(Loadout\d)[\x00-\x40]MelvorBase:([A-Za-z0-9_]+)')


def read_food(d):
    """Combat food selections.

    Save layout (reverse-engineered, version 34): a `Food` block holds the active
    combat food item (shown at the bottom bar of the combat page, e.g. Perch) and
    a per-loadout food map (Loadout1->Mackerel, Loadout3->Beef).
    Returns {'default': 'Perch', 'loadouts': {'Loadout1': 'Mackerel', ...}}.
    """
    out = {'default': None, 'loadouts': {}}
    i = d.find(b'\x04Food')
    while i >= 0:
        chunk = d[i:i + 220]
        if b'MelvorBase:Loadout' in chunk:
            m = _FOOD_ITEM_RE.search(chunk[:60])
            if m:
                out['default'] = m.group(1).decode()
            for mm in _FOOD_LOADOUT_RE.finditer(chunk):
                out['loadouts'][mm.group(1).decode()] = mm.group(2).decode()
            break
        i = d.find(b'\x04Food', i + 1)
    return out


# ---------------------------------------------------------------- equipment

SLOTS = ('Helmet', 'Cape', 'Amulet', 'Ammo', 'Weapon', 'Torso', 'Offhand',
         'Legs', 'RingSlot1', 'Gloves', 'Boots')


def read_equipment(d):
    """Returns {'Equipment': {...}, 'Loadout1': {...}, ...} from the save."""
    i = d.find(b'Equipment')
    if i < 0:
        return {}
    end = d.find(b'Item', i)
    if end < 0 or end - i > 4000:
        end = i + 3000
    keys = [m.group().decode().split(':')[-1]
            for m in re.finditer(rb'MelvorBase:[A-Za-z0-9_]+', d[i:end])]
    groups = {}
    cur = 'Equipment'
    groups[cur] = []
    for k in keys:
        if k.startswith('Loadout'):
            cur = k
            groups.setdefault(cur, [])
        else:
            groups[cur].append(k)

    out = {}
    for g, toks in groups.items():
        slots = {}
        idx = 0
        cur_slot = None
        for t in toks:
            if t in SLOTS:
                cur_slot = t
                slots[cur_slot] = None
            elif cur_slot:
                slots[cur_slot] = t
                cur_slot = None
        out[g] = {k: v for k, v in slots.items() if v}
    return out


def read_equipment_counts(d):
    """Stack counts of equipped slots per loadout: {'Equipment': {'Ammo': 606}, ...}.

    Slot value layout: [int32 count][2 bytes][optional item ref]; count is -1 for
    non-stackables / empty slots and >1 only for stacked ammo. Only positive
    counts are returned; missing slot => empty or non-stackable single item.
    """
    i = d.find(b'Equipment')
    if i < 0:
        return {}
    end = d.find(b'Item', i)
    if end < 0 or end - i > 4000:
        end = i + 3000
    slot_pat = re.compile(rb'(?<![A-Za-z0-9_])MelvorBase:(' +
                          b'|'.join(s.encode() for s in SLOTS) + rb')(?![A-Za-z0-9_])')
    group_pat = re.compile(rb'MelvorBase:(Loadout\d+)')
    events = [(m.start(), 'slot', m) for m in slot_pat.finditer(d, i, end)]
    events += [(m.start(), 'group', m) for m in group_pat.finditer(d, i, end)]
    events.sort(key=lambda e: e[0])
    out = {'Equipment': {}}
    cur = 'Equipment'
    for pos, kind, m in events:
        if kind == 'group':
            cur = m.group(1).decode()
            out.setdefault(cur, {})
            continue
        vpos = m.end()
        if vpos + 8 > end:
            continue
        vlen = struct.unpack_from('<i', d, vpos)[0]
        if not (0 <= vlen <= 256):
            continue
        cnt = struct.unpack_from('<i', d, vpos + 4)[0]
        if cnt > 0:
            out[cur][m.group(1).decode()] = cnt
    return out


def equipped_items(equipment):
    """All item names referenced by any loadout (for stock checks)."""
    s = set()
    for g in equipment.values():
        for v in g.values():
            if v:
                s.add(v)
    return s


# ---------------------------------------------------------------- state

def read_state():
    path = find_save()
    if not path:
        return {'alive': False, 'error': 'save file not found',
                'active': {'entity': '', 'action': ''}, 'skills': {}, 'bank': {},
                'equipment': {}, 'food': {'default': None, 'loadouts': {}}, 'header': {}}
    mtime = os.path.getmtime(path)
    age = max(0.0, time.time() - mtime)
    data = decompress(path)
    header = parse_header(data)
    skills = read_skills(data)
    bank = read_bank(data)
    equipment = read_equipment(data)
    equipment_counts = read_equipment_counts(data)
    food = read_food(data)
    return {
        'alive': age <= ALIVE_AGE_S,
        'age_s': round(age, 1),
        'save': path,
        'save_time': datetime.datetime.fromtimestamp(mtime).strftime('%Y-%m-%d %H:%M:%S'),
        'header': header,
        'active': {'entity': header.get('ActiveEntityName', ''),
                   'action': header.get('ActiveActionName', '')},
        'skills': skills,
        'bank': bank,
        'equipment': equipment,
        'equipment_counts': equipment_counts,
        'equipped': sorted(equipped_items(equipment)),
        'food': food,
    }


if __name__ == '__main__':
    st = read_state()
    print(json.dumps({k: v for k, v in st.items() if k not in ('skills', 'bank')},
                     ensure_ascii=False, indent=1)[:3000])
    print('bank items:', len(st.get('bank', {})), 'skills:', len(st.get('skills', {})))
