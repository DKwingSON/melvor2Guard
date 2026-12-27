"""Decision logic: goals + current state -> next action.

One goal = one primary skill + an explicit target level + a guaranteed fallback
task once that level is reached (goals.json). Legacy goals without a level /
fallback are still read (train the skill, as before) but new goals must be set
through `runner.py set-goals <Skill> --to <level> --then <fallback>`.

Goal chain:
  skill node  : {"target": "Ranged", "target_level": 60,
                 "fallback": <node>}            -> train until the level is met,
  playbook    : {"type": "playbook", "playbook": "cut_NormalLog"}
                 -> keep running that playbook (fallback busy = busy_ok),
  supply      : {"type": "supply", "skill": "Ranged", "rule": "arrows"}
                 -> maintain one supply rule with the existing recipe chain
                    (met = maintenance_ok, never "blocked"),
  skill       : {"type": "skill", "target": "Fletching", "target_level": 40,
                 "fallback": <node>}            -> chain to the next stage.
The last node must be playbook/supply: a leveling goal cannot be its own
fallback.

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


SKILL_LEVEL_CAP = 99  # melvor2.com meta: levelCap 99 (xpTableMaxLevel 120)


def _resolved_skill(name):
    try:
        import core
        return core.resolve_skill(name) or name
    except Exception:
        return name


def _skill_of(state, skill):
    v = ((state.get('skills') or {}).get(skill) or {})
    return v.get('level'), v.get('xp')


def _xp_table():
    try:
        import core
        return core.XP_TABLE
    except Exception:
        return []


def progress_info(state, skill, target_level, start_level=None, start_xp=None):
    """XP progress of a skill node from its start snapshot to target_level."""
    lvl, xp = _skill_of(state, skill)
    info = {'skill': skill, 'level': lvl, 'xp': xp, 'target_level': target_level,
            'start_level': start_level if start_level is not None else lvl,
            'start_xp': start_xp, 'percent': None, 'done': False}
    try:
        tl = int(target_level)
    except Exception:
        return info
    info['target_level'] = tl
    if lvl is None or xp is None:
        return info
    if lvl >= tl:
        info['percent'] = 100.0
        info['done'] = True
        return info
    table = _xp_table()
    if not table or tl >= len(table):
        return info
    try:
        sl = int(start_level) if start_level is not None else int(lvl)
        sx = float(start_xp) if start_xp is not None else float(table[max(1, min(sl, len(table) - 1))])
    except Exception:
        sx = 0.0
    tx = float(table[tl])
    info['target_xp'] = tx
    if tx <= sx:
        info['percent'] = 100.0 if lvl >= tl else 0.0
        return info
    info['percent'] = round(max(0.0, min(100.0, (float(xp) - sx) / (tx - sx) * 100.0)), 2)
    return info


def save_progress(state):
    """Total skill-level progress (official Completion 'Skills' pillar only)."""
    skills = state.get('skills') or {}
    total = sum(int((v or {}).get('level') or 0) for v in skills.values())
    max_total = len(skills) * SKILL_LEVEL_CAP
    return {'total_level': total, 'max_total_level': max_total,
            'percent': round(100.0 * total / max_total, 2) if max_total else 0.0,
            'note': '仅技能总等级（官方六项完成度中的 Skills 项）'}


def _fallback_node(fb):
    if not isinstance(fb, dict):
        return None
    kind = fb.get('type')
    if kind == 'skill':
        target = fb.get('target')
        if not target or fb.get('target_level') is None:
            return None
        return {'kind': 'skill', 'target': target, 'target_level': fb.get('target_level'),
                'start_level': fb.get('start_level'), 'start_xp': fb.get('start_xp'),
                'fallback': fb.get('fallback'), 'label': fb.get('label') or target,
                'from_fallback': True}
    if kind in ('playbook', 'supply'):
        node = dict(fb)
        node['kind'] = kind
        node['from_fallback'] = True
        return node
    return None


def resolve_goal(state, goals, plans=None):
    """Walk the goal chain to the first skill not yet at its target level, or
    to the terminal playbook/supply fallback. Legacy goals (no target_level)
    stay at their skill node forever, exactly as before."""
    g = goals or {}
    target = g.get('target') or next((t for t in (g.get('targets') or []) if t), '')
    out = {'root_target': target, 'active': None, 'completed': [], 'chain': [], 'error': None}
    if not target:
        out['error'] = 'no_goal'
        return out
    node = {'kind': 'skill', 'target': target, 'target_level': g.get('target_level'),
            'start_level': g.get('start_level'), 'start_xp': g.get('start_xp'),
            'fallback': g.get('fallback'), 'label': g.get('label') or target,
            'from_fallback': False}
    for _ in range(32):
        out['chain'].append(node)
        if node.get('kind') != 'skill':
            out['active'] = node
            return out
        lvl, _ = _skill_of(state, node['target'])
        tl = node.get('target_level')
        if tl is None:
            out['active'] = node  # legacy goal: train forever
            return out
        try:
            reached = lvl is not None and lvl >= int(tl)
        except Exception:
            reached = False
        if not reached:
            out['active'] = node
            return out
        out['completed'].append(node)
        fb = node.get('fallback')
        if not fb:
            out['error'] = 'missing_fallback'
            out['failed_after'] = node
            return out
        nxt = _fallback_node(fb)
        if nxt is None:
            out['error'] = 'bad_fallback'
            out['failed_after'] = node
            return out
        node = nxt
    out['error'] = 'fallback_loop'
    return out


def _supply_label(plans, skill, rid):
    for r in ((plans or {}).get('skills', {}).get(skill, {}) or {}).get('supplies', []):
        if r.get('id') == rid:
            return r.get('label') or rid
    return rid


def describe_fallback(fb, plans=None, ui_map=None, depth=0):
    if not isinstance(fb, dict):
        return ''
    if depth > 16:
        return '...'
    t = fb.get('type')
    if t == 'playbook':
        name = fb.get('playbook') or ''
        pb = ((ui_map or {}).get('playbooks') or {}).get(name) or {}
        return '保底任务：%s（playbook:%s）' % (fb.get('label') or pb.get('label') or name, name)
    if t == 'supply':
        sk, rid = fb.get('skill'), fb.get('rule')
        return '保底任务：维持 %s（supply:%s:%s）' % (
            fb.get('label') or _supply_label(plans, sk, rid), sk, rid)
    if t == 'skill':
        sk, lv = fb.get('target'), fb.get('target_level')
        label = fb.get('label') or ((plans or {}).get('skills', {}).get(sk, {}) or {}).get('label') or sk
        nxt = describe_fallback(fb.get('fallback'), plans, ui_map, depth + 1)
        return '保底目标：%s（%s）lv%s%s' % (label, sk, lv, (' → ' + nxt) if nxt else '')
    return ''


def goal_view(state, resolved, plans=None, ui_map=None):
    """JSON-safe description of the currently active goal stage (for status)."""
    if not resolved or not resolved.get('chain'):
        return None
    active = resolved.get('active')
    completed = resolved.get('completed') or []
    view = {'completed': [
        {'target': c.get('target'), 'target_level': c.get('target_level'),
         'label': c.get('label') or c.get('target'),
         'level': _skill_of(state, c.get('target'))[0]} for c in completed]}
    if resolved.get('error') and resolved['error'] != 'no_goal':
        view['error'] = resolved['error']
    if not active:
        view['stage'] = 'error'
        return view
    kind = active.get('kind')
    if kind == 'skill':
        t = active['target']
        p = progress_info(state, t, active.get('target_level'),
                          active.get('start_level'), active.get('start_xp'))
        label = (active.get('label') or
                 ((plans or {}).get('skills', {}).get(t, {}) or {}).get('label') or t)
        view.update({'stage': 'skill', 'kind': 'train', 'target': t, 'label': label,
                     'target_level': p.get('target_level'), 'level': p.get('level'),
                     'xp': p.get('xp'), 'start_level': p.get('start_level'),
                     'start_xp': p.get('start_xp'), 'target_xp': p.get('target_xp'),
                     'percent': p.get('percent'), 'done': p.get('done', False),
                     'is_fallback': bool(active.get('from_fallback')),
                     'fallback': describe_fallback(active.get('fallback'), plans, ui_map)})
    elif kind == 'supply':
        sk, rid = active.get('skill'), active.get('rule')
        view.update({'stage': 'supply', 'kind': 'supply', 'target': sk, 'rule': rid,
                     'label': active.get('label') or _supply_label(plans, sk, rid),
                     'is_fallback': bool(active.get('from_fallback'))})
    elif kind == 'playbook':
        name = active.get('playbook')
        pb = ((ui_map or {}).get('playbooks') or {}).get(name) or {}
        view.update({'stage': 'playbook', 'kind': 'playbook', 'target': '',
                     'playbook': name,
                     'label': active.get('label') or pb.get('label') or name,
                     'is_fallback': bool(active.get('from_fallback'))})
    return view


def active_skill_target(state, goals, plans=None):
    """Skill whose plan (supplies/train) is currently driving the game, if any."""
    node = (resolve_goal(state, goals, plans) or {}).get('active') or {}
    if node.get('kind') == 'skill':
        return node.get('target') or ''
    if node.get('kind') == 'supply':
        return node.get('skill') or ''
    return ''


def active_inject_target(state, goals, plans=None):
    """Skill for which the dynamic train playbook should be prepared."""
    node = (resolve_goal(state, goals, plans) or {}).get('active') or {}
    if node.get('kind') == 'skill':
        return node.get('target') or ''
    if node.get('kind') == 'supply':
        return node.get('skill') or ''
    if node.get('kind') == 'playbook':
        name = node.get('playbook') or ''
        if name.startswith('train_') and name.endswith('_auto'):
            return name[len('train_'):-len('_auto')]
    return ''


def parse_then_specs(specs):
    """Parse --then values into fallback node specs (no validation yet)."""
    nodes = []
    for raw in (specs or []):
        s = str(raw or '').strip()
        if not s:
            continue
        if s.startswith('playbook:'):
            name = s.split(':', 1)[1].strip()
            if not name:
                return None, '保底 playbook 名字为空：%s' % s
            nodes.append({'type': 'playbook', 'playbook': name})
        elif s.startswith('supply:'):
            parts = s.split(':')
            if len(parts) != 3 or not parts[1].strip() or not parts[2].strip():
                return None, '保底 supply 格式应为 supply:<Skill>:<rule>：%s' % s
            nodes.append({'type': 'supply', 'skill': parts[1].strip(), 'rule': parts[2].strip()})
        elif s.startswith('skill:'):
            parts = s.split(':')
            if len(parts) != 3 or not parts[1].strip():
                return None, '保底技能格式应为 skill:<Skill>:<level>：%s' % s
            try:
                lv = int(parts[2])
            except Exception:
                return None, '保底技能等级不是整数：%s' % s
            if lv < 2 or lv > SKILL_LEVEL_CAP:
                return None, '保底技能目标等级必须在 2..%d：%s' % (SKILL_LEVEL_CAP, s)
            nodes.append({'type': 'skill', 'target': parts[1].strip(), 'target_level': lv})
        else:
            return None, ('无法解析 --then 参数：%s（格式：playbook:<name> / '
                          'supply:<Skill>:<rule> / skill:<Skill>:<level>）' % s)
    if not nodes:
        return None, '没有保底任务：--then 至少给出一个保底任务'
    if nodes[-1]['type'] == 'skill':
        return None, ('保底链的最后一环必须是可执行的干活任务（playbook:... 或 supply:...），'
                      '不能只写另一个练级目标')
    for n in nodes[:-1]:
        if n['type'] in ('playbook', 'supply'):
            return None, ('保底链中 playbook/supply 任务必须是最后一环，'
                          '不能在其后继续追加 --then（%s）' % n['type'])
    return nodes, None


def build_fallback(specs, state, plans, ui_map):
    """Validate --then specs and build the nested fallback node."""
    nodes, err = parse_then_specs(specs)
    if err:
        return None, err
    pbs = (ui_map or {}).get('playbooks') or {}
    sk = (plans or {}).get('skills', {})
    for n in nodes:
        if n['type'] == 'playbook':
            if n['playbook'] not in pbs:
                return None, '保底 playbook 不存在：%s' % n['playbook']
            pb = pbs[n['playbook']] or {}
            n['label'] = pb.get('label') or n['playbook']
        elif n['type'] == 'supply':
            skill = _resolved_skill(n['skill'])
            n['skill'] = skill
            rules = (sk.get(skill) or {}).get('supplies', [])
            rule = next((r for r in rules if r.get('id') == n['rule']), None)
            if rule is None:
                return None, '技能 %s 没有名为 %s 的补给规则' % (skill, n['rule'])
            n['label'] = rule.get('label') or rule['id']
        elif n['type'] == 'skill':
            target = _resolved_skill(n['target'])
            n['target'] = target
            plan = sk.get(target)
            if not plan:
                return None, '保底技能 %s 没有方案（data/plans.json）' % target
            tr = plan.get('train') or {}
            if not tr.get('playbook') or tr.get('playbook') not in pbs:
                return None, '保底技能 %s 没有可执行的训练 playbook' % target
            lvl, xp = _skill_of(state, target)
            n['label'] = plan.get('label') or target
            n['start_level'] = lvl
            n['start_xp'] = xp
    fb = nodes[-1]
    for n in reversed(nodes[:-1]):
        n['fallback'] = fb
        fb = n
    return fb, None


def completed_train_hit(state, plans, completed, entity, action):
    """Find a completed goal node whose training action is still running."""
    sk = (plans or {}).get('skills', {})
    for c in completed or []:
        if c.get('kind') != 'skill':
            continue
        tr = (sk.get(c.get('target')) or {}).get('train') or {}
        names = set(tr.get('actions', [])) | {c.get('target', '')}
        if entity in names or action in names or _matches_action(action, tr.get('actions', [])):
            return c, tr
    return None, None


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
    res = {'mode': '', 'target': '', 'targets': [], 'supplies': [], 'pending': None,
           'action': None, 'message': '', 'blocked': None,
           'active': {'entity': '', 'action': ''}, 'goal': None,
           'save_progress': save_progress(state)}
    if state.get('active'):
        res['active'] = {'entity': state['active'].get('entity', ''),
                         'action': state['active'].get('action', '')}
    resolved = resolve_goal(state, g, plans)
    res['goal'] = goal_view(state, resolved, plans, ui_map)
    if resolved.get('error') == 'no_goal':
        res['mode'] = 'no_goals'
        res['message'] = '未设置目标技能（state/goals.json 缺少 target）'
        return res
    if not state.get('alive'):
        res['mode'] = 'offline'
        res['message'] = ('游戏未运行或存档超过 %ss 未更新（age=%s）' %
                          (75, state.get('age_s')))
        return res
    if resolved.get('error') in ('missing_fallback', 'bad_fallback', 'fallback_loop'):
        node = resolved.get('failed_after') or {}
        why = ('缺少保底任务' if resolved['error'] == 'missing_fallback'
               else ('保底任务配置无法解析' if resolved['error'] == 'bad_fallback'
                     else '保底任务链过长/存在循环'))
        msg = '目标 %s 已达标（lv%s），但%s；请重新 set-goals 并明确保底任务' % (
            node.get('target', '?'), node.get('target_level', '?'), why)
        res['mode'] = 'blocked'
        res['blocked'] = {'kind': 'fallback_config', 'message': msg}
        res['message'] = msg
        return res

    active = resolved.get('active') or {}
    if active.get('kind') == 'playbook':
        return _decide_playbook_fallback(state, goals, active, resolved, plans, pbs, res)

    supply_only = active.get('rule') if active.get('kind') == 'supply' else None
    target = active.get('skill') if supply_only else active.get('target')
    target = target or ''
    sk = (plans or {}).get('skills', {})
    res['target'] = target
    res['targets'] = [target] if target else []
    if not target or target not in sk:
        res['mode'] = 'blocked'
        res['blocked'] = {'kind': 'no_plan', 'targets': [target] if target else [],
                          'message': 'plans.json 里没有这些技能的方案：%s' % target}
        res['message'] = res['blocked']['message']
        return res

    # 1) supply rules, top-down
    rules = []
    for r in sk[target].get('supplies', []):
        rule = {
            'target': target, 'id': r.get('id'), 'label': r.get('label', r.get('id')),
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

    by_id = {r['id']: r for r in uniq}

    def _closure(rule):
        """Selected rule + all supply rules it depends on (recipe graph)."""
        ids = set()
        stack = [rule]
        while stack:
            r = stack.pop()
            if r['id'] in ids:
                continue
            ids.add(r['id'])
            for nid in r.get('needs') or []:
                dep = by_id.get(nid)
                if dep is not None:
                    stack.append(dep)
        return ids

    if supply_only:
        sel = by_id.get(supply_only)
        if sel is None:
            res['mode'] = 'blocked'
            res['blocked'] = {'kind': 'fallback_config',
                              'message': '保底任务 %s/%s 的补给规则不存在' % (target, supply_only)}
            res['message'] = res['blocked']['message']
            return res
        active_ids = _closure(sel)
        active_rules = [r for r in uniq if r['id'] in active_ids]
        pending_rule = sel if not sel['ok'] else None
        res['goal'].update({'rule_have': sel['have'], 'rule_need': sel['need'],
                            'rule_ok': sel['ok'], 'rule_kind': sel['kind']})
    else:
        active_rules = uniq
        pending_rule = next((r for r in uniq if not r['ok']), None)

    # 2) training target (skill stages only; a supply fallback only maintains a rule)
    trains = []
    train_info = None
    train_ready = False
    train_manual = False
    if not supply_only:
        tr = sk[target].get('train')
        if tr:
            trains.append(dict(tr, target=target))
        train_info = next((t for t in trains if t.get('playbook') in pbs), None)
        if train_info is None and trains:
            train_info = dict(trains[0])
        train_ready = bool(train_info and train_info.get('playbook') in pbs)
        train_manual = bool(train_info and train_info.get('manual') and not train_ready)

    # ammo guard (e.g. Ranged quiver): combat training stage only
    ammo_cfg = None
    if not supply_only:
        cfg = sk[target].get('ammo')
        if cfg:
            ammo_cfg = dict(cfg, target=target)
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
        if supply_only:
            if pending_rule:
                k, p = ensure(pending_rule)
                if k:
                    return k, p
            return ('maintenance_ok', None)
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
            res['message'] = ('保底任务 → ' if supply_only else '空闲 → ') + payload['why']
        elif kind == 'maintenance_ok':
            res['mode'] = 'maintenance_ok'
            res['message'] = '保底任务已达标：维持 %s（%s / %s）' % (
                res['goal'].get('label') or supply_only, target, supply_only)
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
    fr = next((r for r in active_rules if r['kind'] == 'food' and not r['ok']), None)
    if fr:
        warn = '；⚠ 食物不足（%s %d/%d，生料 %s %d/%d），战斗中不打断，结束后会自动补' % (
            fr.get('current') or '?', fr['have'], fr['need'],
            fr.get('raw') or '?', fr.get('raw_have', 0), fr.get('raw_min', 0))
    rule_hit = None
    for r in active_rules:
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

    # ---------------- busy: a completed goal stage is still training → switch stage
    c_node, c_tr = completed_train_hit(state, plans, resolved.get('completed') or [],
                                        entity, action)
    if c_node is not None:
        label = c_node.get('label') or c_node.get('target')
        stop_pb = c_tr.get('stop_playbook')
        kind, payload = pending_step()
        if stop_pb and stop_pb in pbs:
            action_obj = {'type': 'playbook', 'playbook': stop_pb,
                          'why': '%s 已达到目标 lv%s → 停止当前训练，转入下一阶段' % (
                              label, c_node.get('target_level'))}
            if kind in ('supply', 'train'):
                action_obj['then'] = payload
            res['mode'] = 'idle_action'
            res['action'] = action_obj
            res['pending'] = payload if kind in ('supply', 'train') else None
            res['message'] = action_obj['why']
            return res
        if kind in ('supply', 'train'):
            res['mode'] = 'idle_action'
            res['action'] = payload
            res['pending'] = payload
            res['message'] = '%s 已达到目标 lv%s → 转入下一阶段：%s' % (
                label, c_node.get('target_level'), payload['why'])
            return res
        if kind == 'maintenance_ok':
            res['mode'] = 'maintenance_ok'
            res['message'] = '%s 已达到目标 lv%s，保底任务已达标：维持 %s' % (
                label, c_node.get('target_level'), target)
            return res
        res['mode'] = 'blocked'
        res['blocked'] = payload
        res['message'] = payload['message']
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
            goal = res.get('goal') or {}
            prog = ''
            if goal.get('percent') is not None:
                prog = '（lv%s/%s，进度 %.2f%%）' % (
                    goal.get('level'), goal.get('target_level'), goal.get('percent'))
            res['message'] = '正在训练目标技能 %s：%s / %s%s%s' % (
                tr.get('target'), entity, action, prog, warn)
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
        if kind == 'maintenance_ok':
            res['mode'] = 'maintenance_ok'
            res['message'] = '保底任务已达标：维持 %s（当前无关动作 %s / %s 未打断）' % (
                target, entity, action)
            return res
        res['mode'] = 'blocked'
        res['blocked'] = payload
        res['message'] = payload['message']
        return res

    res['mode'] = 'busy_other'
    res['message'] = '正在做与目标无关的事：%s / %s（未干预；如需接管在 goals.json 设 interrupt_unrelated=true）' % (entity, action)
    return res


def _decide_playbook_fallback(state, goals, node, resolved, plans, pbs, res):
    """Terminal fallback: keep a playbook running (e.g. continuous woodcutting)."""
    name = node.get('playbook')
    pb = pbs.get(name)
    if not pb:
        res['mode'] = 'blocked'
        res['blocked'] = {'kind': 'fallback_playbook_missing', 'playbook': name,
                          'message': '保底任务的 playbook 不存在：%s' % name}
        res['message'] = res['blocked']['message']
        return res
    entity, action = res['active']['entity'], res['active']['action']
    em = node.get('entity_match')
    am = node.get('action_match')
    if em is None and am is None:
        em = [pb.get('expect_entity')] if pb.get('expect_entity') else []
        am = pb.get('match') or []
    matched = bool(action) and (_matches_action(action, am) or (entity and entity in (em or [])))
    label = node.get('label') or pb.get('label') or name
    if matched:
        res['mode'] = 'busy_ok'
        res['message'] = '保底任务执行中：%s（%s / %s）' % (label, entity, action)
        return res
    c_node, c_tr = completed_train_hit(state, plans, resolved.get('completed') or [],
                                        entity, action)
    c_hit = c_node is not None
    if c_hit:
        stop_pb = c_tr.get('stop_playbook')
        if stop_pb and stop_pb in pbs:
            res['mode'] = 'idle_action'
            res['action'] = {'type': 'playbook', 'playbook': stop_pb,
                             'why': '%s 已达到目标 lv%s → 停止当前训练，转入保底任务：%s' % (
                                 c_node.get('label') or c_node.get('target'),
                                 c_node.get('target_level'), label)}
            res['pending'] = {'type': 'playbook', 'playbook': name,
                              'why': '目标阶段已完成，执行保底任务：%s' % label}
            res['message'] = res['action']['why']
            return res
    if not action or goals.get('interrupt_unrelated') or c_hit:
        why = '目标阶段已完成 → 执行保底任务：%s' % label
        res['mode'] = 'idle_action'
        res['action'] = {'type': 'playbook', 'playbook': name, 'why': why}
        res['pending'] = res['action']
        res['message'] = why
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
