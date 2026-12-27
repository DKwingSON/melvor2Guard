"""Decision logic: goals + current state -> next action.

One goal = exactly one target skill (goals.json: {"target": "Ranged"}). Legacy
{"targets": [...]} files are tolerated but only the first entry is used.

Rule model (data/plans.json):
  target skill -> supplies[] (ordered stock floors, each with a playbook to fix)
               -> train (final training action, optional playbook)
Supply rule kinds:
  * (default) item  : items[] sum in bank (+equipment) >= min
  * food            : combat food chain. Current combat food comes from the save
                      `Food` slot (state.food.default, e.g. Perch).
                      cooked stock of that item >= min
                      AND raw stock (recipe.raw) >= raw_min (when a fish route exists).
                      Below floors: cook with raw -> else fish for raw; stop when met.
Evaluation:
  * idle  -> first unsatisfied supply rule -> its action; else train.
  * busy with a target's train action -> leave it alone (busy_ok).
  * busy with a supply action that is still needed -> leave it (busy_ok).
  * busy with a supply action whose floors are already met -> stop it
    (rule.stop_playbook / cook_stop / fish_stop), next tick moves on.
  * busy with something unrelated -> untouched unless goals.interrupt_unrelated.
"""
import json
import os

import recipe_data

SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(SKILL_DIR, 'data')
STATE_DIR = os.path.join(SKILL_DIR, 'state')


def _load(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def load_plans():
    return _load(os.path.join(DATA_DIR, 'plans.json'), {})


def load_ui_map():
    base = _load(os.path.join(DATA_DIR, 'ui_map.json'), {'playbooks': {}})
    over = _load(os.path.join(STATE_DIR, 'ui_map.json'), None)
    if over:
        pb = dict(base.get('playbooks', {}))
        pb.update(over.get('playbooks', {}))
        base = {'playbooks': pb}
    return base


def load_goals():
    return _load(os.path.join(STATE_DIR, 'goals.json'), None)


def stock_of(state, items, include_equipment=False):
    total = 0
    bank = state.get('bank', {})
    for it in items:
        total += bank.get(it, 0) or 0
    if include_equipment:
        eq = state.get('equipment') or {}
        active = eq.get('Equipment') or {}
        counts = ((state.get('equipment_counts') or {}).get('Equipment') or {})
        for it in items:
            found = False
            for slot, v in active.items():
                if v == it:
                    total += max(1, int(counts.get(slot, 1) or 1))
                    found = True
            if found:
                continue
            for name, g in eq.items():
                if name != 'Equipment' and it in g.values():
                    total += 1
                    break
    return total


def eval_food_rule(state, r, cooking_recipes=None):
    """Evaluate a kind=food rule against the current combat-food slot.

    The raw ingredient is derived from the official cooking recipe
    (`cooking_recipes`: output item id -> recipe), never stored in plans.json.
    """
    food = state.get('food') or {}
    current = food.get('default') or ''
    bank = state.get('bank') or {}
    recipes = r.get('recipes') or {}
    rec = recipes.get(current) if current else None
    cook_recipe = (cooking_recipes or {}).get(current) if current else None
    raw = next((ing.get('item') for ing in (cook_recipe or {}).get('ingredients') or []
                if ing.get('item')), None)
    need = int(r.get('min', 0))
    raw_min = int(r.get('raw_min', 0))
    info = {
        'current': current, 'have': bank.get(current, 0) if current else 0,
        'need': need, 'raw': raw, 'raw_have': 0, 'raw_min': raw_min,
        'cook_playbook': (rec or {}).get('cook'), 'fish_playbook': (rec or {}).get('fish'),
        'food_error': None,
    }
    if raw:
        info['raw_have'] = bank.get(raw, 0)
    if not current:
        info['food_error'] = '存档里读不到战斗食物槽（Food），无法自动判断食物'
        info['ok'] = False
        return info
    if not rec:
        info['food_error'] = ('当前战斗食物是 %s，但 plans 的 recipes 没配置它（可配 cook/fish）' % current)
        info['ok'] = False
        return info
    if not raw:
        info['food_error'] = ('当前战斗食物是 %s，但官网数据里找不到它的烹饪配方/原料' % current)
        info['ok'] = False
        return info
    deficit = info['have'] < need
    raw_low = bool(info['fish_playbook']) and info['raw_have'] < raw_min
    info['ok'] = (not deficit) and (not raw_low)
    return info


def _active_text(active):
    return (active.get('entity', '') or '').strip(), (active.get('action', '') or '').strip()


def _matches_action(action, words):
    a = action.lower()
    return any(w.lower() in a for w in (words or []) if w)


def _rule_matches(rule, entity, action):
    if _matches_action(action, rule.get('action_match')):
        return True
    em = rule.get('entity_match') or []
    if entity and entity in em:
        return True
    return False


def decide(state, goals, plans, ui_map=None, preferred_monster=None, recipes=None):
    ui_map = ui_map or load_ui_map()
    pbs = ui_map.get('playbooks', {})
    g = goals or {}
    recipes = recipes if recipes is not None else recipe_data.load_recipes()
    cooking_recipes = recipe_data.index_by_output(recipes, skill='cooking')
    target = g.get('target') or next((t for t in (g.get('targets') or []) if t), '')
    targets = [target] if target else []
    res = {'mode': '', 'target': target, 'targets': targets, 'supplies': [], 'pending': None,
           'action': None, 'message': '', 'blocked': None,
           'active': {'entity': '', 'action': ''}}

    if not target:
        res['mode'] = 'no_goals'
        res['message'] = '未设置目标技能（state/goals.json 缺少 target）'
        return res

    if state.get('active'):
        res['active'] = {'entity': state['active'].get('entity', ''),
                         'action': state['active'].get('action', '')}
    if not state.get('alive'):
        res['mode'] = 'offline'
        res['message'] = ('游戏未运行或存档超过 %ss 未更新（age=%s）' %
                          (75, state.get('age_s')))
        return res

    sk = (plans or {}).get('skills', {})
    missing = [t for t in targets if t not in sk]
    if missing:
        res['mode'] = 'blocked'
        res['blocked'] = {'kind': 'no_plan', 'targets': missing,
                          'message': 'plans.json 里没有这些技能的方案：%s' % ', '.join(missing)}
        res['message'] = res['blocked']['message']
        return res

    # 1) supply rules, top-down
    rules = []
    for t in targets:
        for r in sk[t].get('supplies', []):
            rule = {
                'target': t, 'id': r.get('id'), 'label': r.get('label', r.get('id')),
                'items': r.get('items', []), 'min': int(r.get('min', 0)),
                'kind': r.get('kind', 'item'), 'playbook': r.get('playbook'),
                'action_match': r.get('action_match', []),
                'entity_match': r.get('entity_match', []),
                'stop_playbook': r.get('stop_playbook') or 'stop_craft',
                'stop_when_met': r.get('stop_when_met', True),
                'note': r.get('note', ''),
            }
            if rule['kind'] == 'food':
                rule.update(eval_food_rule(state, r, cooking_recipes))
                rule['cook_stop'] = r.get('cook_stop') or 'stop_cook'
                rule['fish_stop'] = r.get('fish_stop') or 'stop_fish'
            else:
                have = stock_of(state, rule['items'], r.get('include_equipment', False))
                rule['have'] = have
                rule['need'] = int(r.get('min', 0))
                rule['ok'] = have >= rule['need']
            rules.append(rule)
    # dedupe by id, keep first occurrence order
    seen = set()
    uniq = []
    for r in rules:
        if r['id'] in seen:
            continue
        seen.add(r['id'])
        uniq.append(r)
    # Dependencies are derived from the official recipe graph, never read
    # from plans.json. An ingredient with no rule (e.g. Bowstring) is treated
    # as externally stocked, like a raw resource.
    needs_by_rule = recipe_data.derive_supply_needs(uniq, recipes)
    for r in uniq:
        r['needs'] = needs_by_rule.get(r['id'], [])
    res['supplies'] = []
    for r in uniq:
        item = {'id': r['id'], 'label': r['label'], 'have': r['have'],
                'need': r['need'], 'ok': r['ok'], 'target': r['target'], 'kind': r['kind'],
                'needs': list(r['needs'])}
        if r['kind'] == 'food':
            item.update({'food': r.get('current'), 'raw': r.get('raw'),
                         'raw_have': r.get('raw_have', 0), 'raw_min': r.get('raw_min', 0)})
        res['supplies'].append(item)

    pending_rule = next((r for r in uniq if not r['ok']), None)

    # 2) training target: first target whose playbook exists, else first with hint
    trains = []
    for t in targets:
        tr = sk[t].get('train')
        if tr:
            trains.append(dict(tr, target=t))
    train_info = next((tr for tr in trains if tr.get('playbook') in pbs), None)
    if train_info is None and trains:
        train_info = dict(trains[0])
    train_ready = bool(train_info and train_info.get('playbook') in pbs)
    train_manual = bool(train_info and train_info.get('manual') and not train_ready)

    # ammo guard (e.g. Ranged quiver): config lives in sk[target]['ammo']
    ammo_cfg = None
    for t in targets:
        cfg = sk[t].get('ammo')
        if cfg:
            ammo_cfg = dict(cfg, target=t)
            break
    ammo_item, ammo_count = None, 0
    if ammo_cfg:
        _eq = ((state.get('equipment') or {}).get('Equipment') or {})
        _it = _eq.get('Ammo')
        if _it and str(_it).endswith('Arrows') and 'Headless' not in str(_it):
            ammo_item = _it
            ammo_count = int((((state.get('equipment_counts') or {}).get('Equipment') or {})
                              .get('Ammo', 1)) or 1)
        res['ammo'] = {'item': ammo_item, 'count': ammo_count,
                       'min': int(ammo_cfg.get('min', 0))}

    def food_action(r):
        """(kind, payload) for an unsatisfied food rule (cook first, else fish)."""
        cur, raw = r.get('current'), r.get('raw')
        deficit = r['have'] < r['need']
        cook, fish = r.get('cook_playbook'), r.get('fish_playbook')
        if r.get('food_error'):
            return ('blocked', {'kind': 'food_config', 'rule': r['id'],
                                'message': '%s：%s' % (r['label'], r['food_error'])})
        if deficit and r.get('raw_have', 0) > 0 and cook and cook in pbs:
            return ('supply', {'type': 'playbook', 'playbook': cook, 'rule': r['id'], 'target': r['target'],
                               'why': '食物不足：%s %d/%d → 烹饪（%s x%d）' %
                                      (cur, r['have'], r['need'], raw, r['raw_have'])})
        if fish and fish in pbs and (deficit or r.get('raw_have', 0) < r.get('raw_min', 0)):
            why = ('食物不足且没有生料 %s' % raw) if deficit else \
                  ('生料 %s 储备偏低 %d/%d' % (raw, r.get('raw_have', 0), r.get('raw_min', 0)))
            return ('supply', {'type': 'playbook', 'playbook': fish, 'rule': r['id'], 'target': r['target'],
                               'why': '%s → 去钓鱼（%s）' % (why, raw)})
        if deficit:
            return ('blocked', {'kind': 'no_food_route', 'rule': r['id'],
                                'message': '没食物了：%s %d/%d，且缺生料 %s 或没有可用的烹饪/钓鱼 playbook' %
                                           (cur or '?', r['have'], r['need'], raw or '?')})
        return (None, None)

    by_id = {r['id']: r for r in uniq}

    def rule_action(r):
        """(kind, payload) to make progress on an unsatisfied rule itself."""
        if r['kind'] == 'food':
            return food_action(r)
        if r['playbook'] and r['playbook'] in pbs:
            return ('supply', {'type': 'playbook', 'playbook': r['playbook'],
                               'why': '%s 不足：%d/%d → %s' % (r['label'], r['have'], r['need'], r['playbook']),
                               'rule': r['id'], 'target': r['target']})
        return ('blocked', {'kind': 'no_supply_route', 'rule': r['id'],
                            'message': '缺 %s（%d/%d），且没有可自动执行的补货方案：%s' %
                                       (r['label'], r['have'], r['need'],
                                        r.get('note') or '需要补充 plan/playbook')})

    def ensure(r, seen=()):
        """Recursive production graph: satisfy r's derived deps first, then r.

        `needs` is computed by recipe_data.derive_supply_needs from the official
        recipes: CopperArrows -> CopperArrowtips + HeadlessArrows, HeadlessArrows
        -> ArrowShaft + Feathers, Smithing CopperArrowtips -> CopperBar ->
        CopperOre, etc. Only ingredients covered by another supply rule become
        edges.
        Returns ('supply', payload) for the first missing step, ('blocked', ...)
        only for impossible config, or (None, None) if rule is already satisfied.
        """
        if r['ok']:
            return (None, None)
        if r['id'] in seen:
            return rule_action(r)
        seen = seen + (r['id'],)
        for dep_id in r.get('needs') or []:
            dep = by_id.get(dep_id)
            if dep is None or dep['ok']:
                continue
            k2, p2 = ensure(dep, seen)
            if k2 == 'blocked':
                return k2, p2
            if k2:
                if p2.get('rule') != r['id']:
                    p2 = dict(p2)
                    p2['for'] = r['id']
                return k2, p2
        return rule_action(r)

    def pending_step():
        """(kind, payload) for the first thing that needs doing when idle."""
        if ammo_cfg and ammo_count < int(ammo_cfg.get('min', 0)):
            eq_pb = ammo_cfg.get('equip_playbook', 'equip_ammo')
            eq_item = ammo_cfg.get('equip_item', 'CopperArrows')
            bank_have = (state.get('bank') or {}).get(eq_item, 0) or 0
            if bank_have > 0 and eq_pb in pbs:
                return ('supply', {'type': 'playbook', 'playbook': eq_pb, 'rule': 'ammo',
                                   'target': ammo_cfg['target'],
                                   'why': '箭袋不足（%s ×%d/%d）→ 从银行补装备 %s ×%d' % (
                                       ammo_item or '空', ammo_count,
                                       int(ammo_cfg.get('min', 0)), eq_item, bank_have)})
            # no arrows in bank: produce them through the full chain (never block on ammo)
            ar = next((x for x in uniq if eq_item in (x.get('items') or [])), None)
            if ar is not None:
                k, p = ensure(ar)
                if k:
                    return k, p
            if pending_rule is None and bank_have <= 0 and eq_pb not in pbs:
                return ('blocked', {'kind': 'ammo_no_route', 'rule': 'ammo',
                                    'message': '箭袋弹药 %s ×%d 低于 %d，但银行没有可装备的 %s（或缺少 %s playbook）' % (
                                        ammo_item or '空', ammo_count,
                                        int(ammo_cfg.get('min', 0)), eq_item, eq_pb)})
        if pending_rule:
            k, p = ensure(pending_rule)
            if k:
                return k, p
        if train_ready:
            tier = train_info.get('tier')
            return ('train', {'type': 'playbook', 'playbook': train_info['playbook'],
                              'why': '补给已满足，开始练 %s%s' % (
                                  train_info.get('label', train_info['target']),
                                  ('（%s）' % tier) if tier else ''),
                              'target': train_info['target']})
        if train_manual:
            return ('blocked', {'kind': 'train_manual', 'target': train_info['target'],
                                'message': train_info.get('hint') or
                                           ('练习 %s 需要手动开始或校准 %s playbook' %
                                            (train_info['target'], train_info.get('playbook')))})
        return ('blocked', {'kind': 'train_missing', 'message': '目标技能没有可用的训练动作'})

    entity, action = res['active']['entity'], res['active']['action']

    # ---------------- idle
    if not action:
        kind, payload = pending_step()
        if kind in ('supply', 'train'):
            res['mode'] = 'idle_action'
            res['action'] = payload
            res['pending'] = payload
            res['message'] = '空闲 → ' + payload['why']
        else:
            res['mode'] = 'blocked'
            res['blocked'] = payload
            res['message'] = payload['message']
        return res

    # ---------------- busy: ammo guard for combat training (never shoot/swing dry)
    if ammo_cfg and ammo_count < int(ammo_cfg.get('min', 0)):
        tr0 = next((tr for tr in trains if tr.get('target') == ammo_cfg['target']), None)
        if tr0:
            tr_names = set(tr0.get('actions', [])) | {tr0.get('target', '')}
            if entity in tr_names or entity == 'Combat' or _matches_action(action, tr0.get('actions', [])):
                flee_pb = ammo_cfg.get('flee_playbook', 'flee_combat')
                if flee_pb in pbs:
                    res['mode'] = 'idle_action'
                    res['action'] = {'type': 'playbook', 'playbook': flee_pb, 'rule': 'ammo',
                                     'why': '箭袋弹药 %s ×%d 低于 %d → 先脱离战斗，下步补箭/重装再续练' % (
                                         ammo_item or '空', ammo_count, int(ammo_cfg.get('min', 0)))}
                    res['pending'] = res['action']
                    res['message'] = res['action']['why']
                    return res

    # ---------------- busy: is it a supply action of the plan?
    # (checked before training: combat-based supplies such as hunting Giant
    #  Chickens are entity=Combat and would otherwise look like Ranged training)
    warn = ''
    fr = next((r for r in uniq if r['kind'] == 'food' and not r['ok']), None)
    if fr:
        warn = '；⚠ 食物不足（%s %d/%d，生料 %s %d/%d），战斗中不打断，结束后会自动补' % (
            fr.get('current') or '?', fr['have'], fr['need'],
            fr.get('raw') or '?', fr.get('raw_have', 0), fr.get('raw_min', 0))
    rule_hit = None
    for r in uniq:
        if _rule_matches(r, entity, action):
            rule_hit = r
            break
    if rule_hit:
        r = rule_hit
        if r['kind'] == 'food':
            # stop as soon as THIS activity has done its job (cooking fills cooked
            # floor; fishing fills raw floor) - the other half is the next step.
            if entity == 'Fishing':
                done = r.get('raw_have', 0) >= r.get('raw_min', 0)
            elif entity == 'Cooking':
                done = r['have'] >= r['need']
            else:
                done = r['ok']
        else:
            done = r['ok']
        if not done:
            res['mode'] = 'busy_ok'
            if r['kind'] == 'food':
                what = '钓鱼补充生料' if entity == 'Fishing' else '烹饪补充食物'
                res['message'] = '正在%s：%s %d/%d，生料 %s %d/%d（%s / %s）' % (
                    what, r.get('current'), r['have'], r['need'],
                    r.get('raw'), r.get('raw_have', 0), r.get('raw_min', 0), entity, action)
            else:
                res['message'] = '正在补齐 %s：%d/%d（%s / %s）' % (r['label'], r['have'], r['need'], entity, action)
            return res
        # floors met for this activity -> stop overproduction and hand over to next step
        kind, payload = pending_step()
        if r['kind'] == 'food':
            stop_name = r.get('fish_stop') if entity == 'Fishing' else r.get('cook_stop')
        else:
            stop_name = r.get('stop_playbook')
        same_rule_next = bool(kind == 'supply' and payload and payload.get('rule') == r['id']
                              and r['kind'] != 'food')
        can_stop = bool(r['stop_when_met'] and stop_name and stop_name in pbs and not same_rule_next)
        if can_stop:
            res['mode'] = 'idle_action'
            res['action'] = {'type': 'playbook', 'playbook': stop_name,
                             'why': '%s 已达标（%d/%d%s），停止并转入下一步' % (
                                 r['label'], r['have'], r['need'],
                                 ('，生料 %d/%d' % (r.get('raw_have', 0), r.get('raw_min', 0)))
                                 if r['kind'] == 'food' else ''),
                             'then': payload}
            res['pending'] = payload
            res['message'] = res['action']['why']
            return res
        res['mode'] = 'busy_ok'
        res['message'] = '正在执行 %s（库存已达标：%d/%d）' % (r['label'], r['have'], r['need'])
        return res

    # ---------------- busy: training, but not the data-recommended monster?
    # preferred_monster comes from the official game-data simulator (not a
    # hardcoded table). If the current fight is a different monster, flee and
    # re-open the optimal one in the same tick.
    if preferred_monster and train_ready and entity == 'Combat' and action:
        def _norm(s):
            return ''.join(ch for ch in str(s or '').lower() if ch.isalnum())
        cur = _norm(action)
        wanted = {_norm(preferred_monster.get('monster_id')),
                  _norm(preferred_monster.get('monster_name'))}
        if cur and cur not in wanted:
            flee_pb = ((ammo_cfg or {}).get('flee_playbook') or 'flee_combat')
            if flee_pb in pbs:
                then = {'type': 'playbook', 'playbook': train_info['playbook'],
                        'why': '切换到数据推荐目标：%s / %s（%s XP/h）' % (
                            preferred_monster.get('area_name', ''),
                            preferred_monster.get('monster_name', ''),
                            preferred_monster.get('xp_per_hour', '?')),
                        'target': train_info['target']}
                why = '官方数据推荐 %s（%s XP/h），当前 %s 不是最优目标 → 脱离并切换' % (
                    preferred_monster.get('monster_name', ''),
                    preferred_monster.get('xp_per_hour', '?'), action)
                res['mode'] = 'idle_action'
                res['action'] = {'type': 'playbook', 'playbook': flee_pb, 'why': why, 'then': then}
                res['pending'] = then
                res['message'] = why
                return res

    # ---------------- busy: is it training one of the targets?
    for tr in trains:
        names = set(tr.get('actions', [])) | {tr.get('target', '')}
        if entity in names or action in names or _matches_action(action, tr.get('actions', [])):
            res['mode'] = 'busy_ok'
            res['message'] = '正在训练目标技能 %s：%s / %s%s' % (tr.get('target'), entity, action, warn)
            return res

    # ---------------- busy with something unrelated
    if goals.get('interrupt_unrelated'):
        kind, payload = pending_step()
        if kind in ('supply', 'train'):
            res['mode'] = 'idle_action'
            res['action'] = payload
            res['pending'] = payload
            res['message'] = '接管当前无关动作（%s / %s）→ %s' % (entity, action, payload['why'])
            return res
        res['mode'] = 'blocked'
        res['blocked'] = payload
        res['message'] = payload['message']
        return res

    res['mode'] = 'busy_other'
    res['message'] = '正在做与目标无关的事：%s / %s（未干预；如需接管在 goals.json 设 interrupt_unrelated=true）' % (entity, action)
    return res


if __name__ == '__main__':
    import sys
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import core
    st = core.read_state()
    g = load_goals() or {'targets': []}
    print(json.dumps(decide(st, g, load_plans()), ensure_ascii=False, indent=1))
