"""Melvor Idle 2 auto-attendant CLI.

One goal = exactly one target skill. Scheduling is done by a Windows Task
Scheduler task every 5 minutes (installed by `install-scheduler`, which wraps
`tick --quiet` into scripts/run_tick.cmd and starts it through the hidden
scripts/run_tick_hidden.vbs launcher so no console window appears). Each tick
writes a human-readable summary of the current situation to state/summary.md
and appends one line to state/history.md.

Commands (run with the Windows python that has brotli / pillow installed):
  set-goals <skill> [--interrupt] [--note TEXT]   set the SINGLE target skill
  install-scheduler [--minutes 5] [--name N]      create/replace the 5-min Windows task
  uninstall-scheduler                             delete the Windows task
  tick [--dry-run]                                one watcher iteration (+ summary file)
  status [--json]                                 human/agent readable current situation
  clear-goals                                     stop acting (tick exits when no target)
  play <playbook> [--dry-run]                     execute one UI playbook directly
  shot [out.png]                                  save a window screenshot (lock-screen safe)
"""
import argparse
import datetime
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
ROOT = os.path.dirname(HERE)
STATE = os.path.join(ROOT, 'state')
os.makedirs(STATE, exist_ok=True)

import core          # noqa: E402
import planner       # noqa: E402
import winio         # noqa: E402
import game_data_driver  # noqa: E402

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

GOALS = os.path.join(STATE, 'goals.json')
STATUS = os.path.join(STATE, 'status.json')
SCHED = os.path.join(STATE, 'scheduler.json')
FAIL = os.path.join(STATE, 'fail.json')
LOG = os.path.join(STATE, 'log.jsonl')
SUMMARY = os.path.join(STATE, 'summary.md')
HISTORY = os.path.join(STATE, 'history.md')
LOCK = os.path.join(STATE, 'tick.lock')
DEFAULT_TASK = 'MelvorIdleTrainer'
SUMMARY_REL = 'state/summary.md'
HISTORY_REL = 'state/history.md'


def now():
    return datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def read_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def write_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def log_event(event, **kw):
    rec = {'t': now(), 'event': event}
    rec.update({k: v for k, v in kw.items() if v is not None})
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(json.dumps(rec, ensure_ascii=False) + '\n')


def say(msg, quiet=False):
    if not quiet:
        print(msg, flush=True)


# ------------------------------------------------------------------ tick core

def save_mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def wait_for_new_save(save_path, since_mtime, timeout=16.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        time.sleep(0.6)
        if save_mtime(save_path) > since_mtime + 0.01:
            time.sleep(0.35)  # let the file finish writing
            try:
                return core.read_state()
            except Exception:
                continue
    return None


def _ammo_of(st):
    g = ((st.get('equipment') or {}).get('Equipment') or {})
    c = ((st.get('equipment_counts') or {}).get('Equipment') or {})
    item = g.get('Ammo')
    cnt = int(c.get('Ammo', 0) or 0) if item else 0
    return item, cnt


def verify(pb, before, after):
    """before/after are full state dicts (read_state())."""
    if pb.get('expect_ammo'):
        b_item, b_cnt = _ammo_of(before)
        a_item, a_cnt = _ammo_of(after)
        base = b_cnt if b_item == a_item else 0
        if a_item and str(a_item).endswith('Arrows') and a_cnt > base:
            return True, '弹药已装入：%s ×%d → ×%d' % (a_item, base, a_cnt)
        return False, '弹药未增加（当前 %s ×%d，之前 %s ×%d）' % (a_item or '空', a_cnt, b_item or '空', b_cnt)
    before, after = (before or {}).get('active') or {}, (after or {}).get('active') or {}
    b_ent, b_act = (before.get('entity', ''), before.get('action', ''))
    a_ent, a_act = (after.get('entity', ''), after.get('action', ''))
    if pb.get('expect_idle'):
        if not a_act.strip():
            return True, '已空闲'
        return False, '仍是 %s / %s（停止未生效）' % (a_ent, a_act)
    if not a_act.strip():
        return False, '动作仍为空（点击未生效）'
    exp = pb.get('expect_entity')
    match = pb.get('match') or []
    entity_ok = (not exp) or (a_ent == exp)
    match_ok = (not match) or any(m.lower() in a_act.lower() for m in match)
    changed = (a_ent, a_act) != (b_ent, b_act)
    if entity_ok and match_ok:
        note = '' if changed else '（原本就是该动作，已确认保持）'
        return True, '%s / %s%s' % (a_ent, a_act, note)
    if not changed:
        return False, '动作未变化，仍为 %s / %s' % (a_ent, a_act)
    if not entity_ok:
        return False, '实体不符：期望 %s，实际 %s / %s' % (exp, a_ent, a_act)
    return True, '%s / %s（动作名与预期关键词 %s 不完全一致，但实体正确）' % (a_ent, a_act, '/'.join(match))


def run_playbook(name, ui_map, st, quiet=False, dry=False):
    """Execute + verify one playbook. Returns (ok, detail, after_state).

    Verification is save-driven: wait for autosaves newer than the click; a save
    written in the first ~0.8s after the clicks may still carry the pre-click
    state (autosave already in flight), so a failing check on such an early save
    keeps waiting for the next save instead of declaring failure.
    """
    pb = (ui_map.get('playbooks') or {}).get(name)
    if not pb:
        return False, 'ui_map 缺少 playbook: %s' % name, st
    if dry:
        return True, '[dry-run] 将执行 %s：%s' % (name, json.dumps(pb.get('steps'), ensure_ascii=False)), st
    before = st
    mtime = save_mtime(st['save'])
    say('执行 %s（%s）…' % (name, pb.get('label', '')), quiet)
    winio.run_steps(pb['steps'], logger=(None if quiet else print))
    t_done = time.time()
    deadline = t_done + 18.0
    last_st, last_detail = None, '等待存档刷新超时（是否暂停/卡死？）'
    while time.time() < deadline:
        time.sleep(0.5)
        m = save_mtime(st['save'])
        if m <= mtime + 0.01:
            continue
        mtime = m
        time.sleep(0.35)  # let the file finish writing
        try:
            st2 = core.read_state()
        except Exception:
            continue
        ok, detail = verify(pb, before, st2)
        last_st, last_detail = st2, detail
        if ok:
            return True, detail, st2
        if m >= t_done + 0.8:  # save written after the action had time to register
            return False, detail, st2
    if last_st is not None:
        return False, last_detail, last_st
    return False, last_detail, st


def record_fail(playbook, active, reason):
    cur = read_json(FAIL, {}) or {}
    sig = '%s|%s|%s' % (playbook, active.get('entity'), active.get('action'))
    if cur.get('sig') == sig:
        cur['count'] = cur.get('count', 1) + 1
    else:
        cur = {'sig': sig, 'count': 1, 'playbook': playbook}
    cur['t'] = now()
    cur['reason'] = reason
    write_json(FAIL, cur)
    try:
        img = winio.printwindow()
        if img:
            img.save(os.path.join(STATE, 'last_fail.png'))
    except Exception:
        pass
    return cur


def has_goal(goals):
    return bool((goals or {}).get('target') or (goals or {}).get('targets'))


def goal_summary_lines(goal, prefix='- '):
    """Human-readable goal stage / progress / fallback lines (summary + status)."""
    goal = goal or {}
    out = []
    completed = goal.get('completed') or []
    if completed:
        out.append(prefix + '已完成     : ' + '；'.join(
            '%s lv%s/%s' % (c.get('label') or c.get('target'), c.get('level'), c.get('target_level'))
            for c in completed))
    stage = goal.get('stage')
    if stage == 'skill':
        label = goal.get('label') or goal.get('target') or ''
        title = '保底目标' if goal.get('is_fallback') else '目标技能'
        tl = goal.get('target_level')
        if tl is None:
            out.append('%s%s : %s（%s）lv%s（旧目标：未设目标等级与保底）' % (
                prefix, title, label, goal.get('target'), goal.get('level')))
        else:
            out.append('%s%s : %s（%s）lv%s → lv%s%s' % (
                prefix, title, label, goal.get('target'), goal.get('level'), tl,
                ' [保底阶段]' if goal.get('is_fallback') else ''))
            if goal.get('percent') is not None:
                extra = ''
                if goal.get('xp') is not None:
                    extra = '（XP %s / %s，起点 lv%s）' % (
                        ('%.0f' % goal['xp']),
                        ('%.0f' % goal['target_xp']) if goal.get('target_xp') else '?',
                        goal.get('start_level'))
                out.append('%s目标进度   : %.2f%%%s' % (prefix, goal['percent'], extra))
        if goal.get('fallback'):
            out.append(prefix + goal['fallback'])
    elif stage == 'supply':
        state_txt = ''
        if goal.get('rule_have') is not None:
            state_txt = '：%s/%s %s' % (goal.get('rule_have'), goal.get('rule_need'),
                                        '✔' if goal.get('rule_ok') else '✘')
        out.append('%s保底任务   : 维持 %s（%s / %s）%s' % (
            prefix, goal.get('label') or goal.get('rule'), goal.get('target'),
            goal.get('rule'), state_txt))
    elif stage == 'playbook':
        out.append('%s保底任务   : %s（playbook:%s）' % (
            prefix, goal.get('label') or goal.get('playbook'), goal.get('playbook')))
    elif stage == 'error':
        out.append('%s目标       : 目标阶段无法解析（%s）' % (prefix, goal.get('error')))
    else:
        out.append('%s目标       : 未设置' % prefix)
    return out


def save_progress_line(dec, prefix='- '):
    sp = (dec or {}).get('save_progress') or {}
    if not sp or not sp.get('max_total_level'):
        return ''
    return '%s存档进度   : 技能总等级 %s/%s = %.2f%%（仅 Skills 项，非官方六项总完成度）' % (
        prefix, sp.get('total_level'), sp.get('max_total_level'), sp.get('percent') or 0.0)


# ------------------------------------------------------------------ summary files

def _food_brief(st):
    food = st.get('food') or {}
    if not food.get('default'):
        return ''
    return '%s（银行 %s）' % (food['default'], (st.get('bank') or {}).get(food['default'], 0))


def _ammo_brief(st):
    item, cnt = _ammo_of(st)
    bank = (st.get('bank') or {}).get('CopperArrows', 0) or 0
    if item:
        return '箭袋 %s ×%d（银行铜箭 %d）' % (item, cnt, bank)
    return '箭袋空（银行铜箭 %d）' % bank


def build_summary(st, goals, dec, actions, blocked, last_result):
    """Human-readable snapshot for state/summary.md (overwritten every tick)."""
    act = st.get('active', {}) or {}
    lines = ['# Melvor Idle guard 模式摘要', '']
    lines.append('- 生成时间   : %s' % now())
    lines.extend(goal_summary_lines(dec.get('goal')))
    sp_line = save_progress_line(dec)
    if sp_line:
        lines.append(sp_line)
    lines.append('- 游戏       : %s（存档 %s，%ss 前）' % (
        '在跑' if st.get('alive') else '离线/暂停', st.get('save_time'), st.get('age_s')))
    lines.append('- 当前动作   : %s / %s' % (act.get('entity') or '-', act.get('action') or '空闲'))
    fb = _food_brief(st)
    if fb:
        lines.append('- 战斗食物   : %s' % fb)
    lines.append('- 弹药       : %s' % _ammo_brief(st))
    lines.append('- 判定       : [%s] %s' % (dec['mode'], dec['message']))
    if dec.get('supplies'):
        lines.append('')
        lines.append('## 补给水位')
        for s in dec['supplies']:
            extra = ''
            if s.get('kind') == 'food':
                extra = '（生料 %s %s/%s）' % (s.get('raw'), s.get('raw_have'), s.get('raw_min'))
            lines.append('- %s %s：%s/%s%s' % ('✔' if s['ok'] else '✘', s['label'], s['have'], s['need'], extra))
    lines.append('')
    lines.append('## 本次执行')
    if actions:
        for a in actions:
            lines.append('- %s %s -> %s（原因：%s）' % ('[OK]' if a['ok'] else '[FAIL]', a['playbook'], a['detail'], a.get('why', '')))
    else:
        lines.append('- 无界面操作')
    if last_result and not actions:
        lines.append('- 上次操作   : %s %s %s -> %s' % (
            last_result.get('t'), '[OK]' if last_result.get('ok') else '[FAIL]',
            last_result.get('playbook'), last_result.get('detail')))
    if blocked:
        lines.append('- 阻塞       : %s' % blocked.get('message'))
    elif dec.get('action'):
        lines.append('- 下一步     : %s（%s）' % (dec['action'].get('playbook'), dec['action'].get('why')))
    else:
        lines.append('- 下一步     : 无（判定无需操作）')
    fail = read_json(FAIL)
    if fail:
        lines.append('- 失败计数   : %s x%s @ %s（%s）' % (
            fail.get('playbook'), fail.get('count'), fail.get('t'), fail.get('reason')))
    lines.append('')
    return '\n'.join(lines)


def append_history(st, dec, actions, blocked):
    """One compact line per tick in state/history.md (keeps the latest ~500)."""
    try:
        if not os.path.exists(HISTORY):
            with open(HISTORY, 'w', encoding='utf-8') as f:
                f.write('# Melvor Idle guard 模式历史（每 5 分钟一轮，最新在下）\n\n')
        act = st.get('active', {}) or {}
        acts = '；'.join('%s %s->%s' % ('OK' if a['ok'] else 'FAIL', a['playbook'], a['detail']) for a in actions) or '无'
        line = '- %s | [%s] %s | 当前 %s/%s | 操作 %s\n' % (
            now(), dec['mode'], (blocked or {}).get('message', dec['message']),
            act.get('entity') or '-', act.get('action') or '空闲', acts)
        line = ' '.join(line.split())  # single line
        with open(HISTORY, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
        # trim: keep header + last 500 entries
        with open(HISTORY, encoding='utf-8') as f:
            rows = f.read().splitlines()
        entries = [r for r in rows if r.startswith('- ')]
        if len(entries) > 500:
            head = [r for r in rows if not r.startswith('- ') and r.strip()]
            with open(HISTORY, 'w', encoding='utf-8') as f:
                f.write('\n'.join(head[:1] + [''] + entries[-500:]) + '\n')
    except Exception:
        pass  # summary history must never break a tick


def preferred_monster(target=None):
    """Best monster computed from official game data (state/recommendation.json)."""
    rec = read_json(os.path.join(STATE, 'recommendation.json')) or {}
    if target and rec.get('target') != target:
        return None
    return rec.get('best')


def refresh_decision_view(st, goals):
    """Final read-only decision after the actions so summary/status are current."""
    plans = planner.load_plans()
    ui_map = planner.load_ui_map()
    eff = planner.active_inject_target(st, goals, plans) or goals.get('target')
    game_data_driver.inject_dynamic_train(ui_map, st, eff)
    dec = planner.decide(st, goals, plans, ui_map, preferred_monster=preferred_monster(eff))
    goal = dec.get('goal') or {}
    status = {
        'updated': now(), 'goals': goals, 'target': dec.get('target'),
        'target_level': goal.get('target_level'),
        'target_progress': goal.get('percent'),
        'goal': goal, 'save_progress': dec.get('save_progress'),
        'mode': dec['mode'], 'message': dec['message'],
        'active': st.get('active', {}), 'supplies': dec['supplies'],
        'ammo': dec.get('ammo'),
        'pending': dec.get('action'), 'blocked': dec.get('blocked'),
        'save_time': st.get('save_time'), 'save_age_s': st.get('age_s'),
        'save_path': st.get('save'),
        'game_alive': st.get('alive'),
        'skills': {k: v.get('level') for k, v in (st.get('skills') or {}).items()},
    }
    return dec, status


def _acquire_lock():
    for _ in range(2):
        try:
            fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(fd, str(os.getpid()).encode())
            os.close(fd)
            return True
        except FileExistsError:
            try:
                age = time.time() - os.path.getmtime(LOCK)
            except OSError:
                age = 999.0
            if age > 150.0:  # stale lock from a killed run (a tick takes <= ~70s)
                try:
                    os.remove(LOCK)
                except OSError:
                    return False
                continue
            return False
    return False


def tick(dry=False, quiet=False):
    if not _acquire_lock():
        say('上一轮 tick 仍在运行，跳过本轮', quiet)
        return 0
    try:
        return _tick(dry=dry, quiet=quiet)
    finally:
        try:
            os.remove(LOCK)
        except OSError:
            pass


def _tick(dry=False, quiet=False):
    goals = read_json(GOALS) or {}
    if not has_goal(goals):
        st = core.read_state()
        dec = {'mode': 'no_goals', 'message': '未设置目标技能（state/goals.json 缺少 target）',
               'supplies': [], 'action': None, 'blocked': None, 'target': ''}
        try:
            with open(SUMMARY, 'w', encoding='utf-8') as f:
                f.write(build_summary(st, goals, dec, [], None, None))
            append_history(st, dec, [], None)
        except Exception:
            pass
        say('未设置目标技能，跳过（state/goals.json 缺少 target）', quiet)
        return 0
    plans, ui_map = planner.load_plans(), planner.load_ui_map()
    st = core.read_state()
    injected = {'target': None}

    def _prepare(state, force=False):
        eff = planner.active_inject_target(state, goals, plans) or goals.get('target')
        if force or eff != injected['target']:
            game_data_driver.inject_dynamic_train(ui_map, state, eff)
            injected['target'] = eff
        return eff

    _prepare(st, force=True)
    rounds_log = []
    last_result = None
    blocked_override = None
    for _ in range(3):  # at most 3 actions per tick, each verified via save refresh
        eff = _prepare(st)
        dec = planner.decide(st, goals, plans, ui_map, preferred_monster=preferred_monster(eff))
        act = dec.get('action')
        if dec['mode'] != 'idle_action' or not act:
            break
        name = act.get('playbook')
        fail = read_json(FAIL, {}) or {}
        sig = '%s|%s|%s' % (name, st['active'].get('entity'), st['active'].get('action'))
        if fail.get('sig') == sig and fail.get('count', 0) >= 2:
            blocked_override = {'kind': 'repeated_failure', 'playbook': name,
                                'message': '同一状态连续失败 2 次，暂停自动操作：%s' % fail.get('reason')}
            break
        ok, detail, st2 = run_playbook(name, ui_map, st, quiet=quiet, dry=dry)
        last_result = {'t': now(), 'playbook': name, 'why': act.get('why'), 'ok': ok, 'detail': detail}
        rounds_log.append(last_result)
        log_event('action', playbook=name, why=act.get('why'), ok=ok, detail=detail, dry=dry)
        say(('[OK] ' if ok else '[FAIL] ') + '%s -> %s' % (name, detail), quiet)
        if not ok:
            if not dry:
                record_fail(name, st['active'], detail)
            break
        if dry:
            break
        # success: clear fail state and continue evaluating with the fresh state
        if os.path.exists(FAIL):
            os.remove(FAIL)
        same = st2.get('active') == st.get('active')
        st = st2
        if same and name not in ('equip_ammo',):
            break  # action already matched (idempotent ensure), no point looping

    dec, status = refresh_decision_view(st, goals)
    if blocked_override:
        dec['mode'] = 'blocked'
        dec['blocked'] = blocked_override
        dec['action'] = None
        dec['message'] = blocked_override['message']
        status.update(mode=dec['mode'], message=dec['message'],
                      blocked=dec['blocked'], pending=None)
    prev = read_json(STATUS, {}) or {}
    status['last_result'] = last_result or prev.get('last_result')
    status['last_result_this_run'] = last_result is not None
    status['summary_file'] = SUMMARY_REL
    status['history_file'] = HISTORY_REL
    write_json(STATUS, status)
    blocked = status.get('blocked')
    try:
        with open(SUMMARY, 'w', encoding='utf-8') as f:
            f.write(build_summary(st, goals, dec, rounds_log, blocked, status['last_result']))
        append_history(st, dec, rounds_log, blocked)
    except Exception:
        pass
    if not rounds_log:
        log_event('tick', mode=dec['mode'], message=dec['message'],
                  active='%s/%s' % (st['active'].get('entity'), st['active'].get('action')))
    return 0


# ------------------------------------------------------------------ commands

def _goal_requirement_hint():
    print('练级目标不完整：必须明确「技能 + 目标等级」和「达标后的保底任务」。')
    print('请先向用户确认这两项，再执行，例如：')
    print('  python scripts/runner.py set-goals Ranged --to 60 --then playbook:cut_NormalLog')
    print('  python scripts/runner.py set-goals Ranged --to 60 --then supply:Ranged:arrows')
    print('  python scripts/runner.py set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:hunt_Feathers')


def cmd_set_goals(args):
    if len(args.skills) != 1:
        print('每次只练一个技能：请只给 1 个技能名（收到 %d 个：%s）。'
              '要换目标就用 set-goals <新技能> 覆盖。' % (len(args.skills), ' '.join(args.skills)))
        return 2
    s = core.resolve_skill(args.skills[0])
    if not s:
        print('无法识别的技能：%s（可用英文名如 Ranged/Smithing/Fletching，或中文名 远程/锻造/弓匠）' % args.skills[0])
        return 2
    if args.level is None or not args.then:
        _goal_requirement_hint()
        return 2
    if args.level < 2 or args.level > planner.SKILL_LEVEL_CAP:
        print('目标等级必须在 2..%d（游戏等级上限 %d）。' % (planner.SKILL_LEVEL_CAP, planner.SKILL_LEVEL_CAP))
        return 2
    st = core.read_state()
    cur_level, cur_xp = planner._skill_of(st, s)
    if cur_level is not None and cur_level >= args.level:
        print('目标等级必须高于当前等级：%s 现在已是 lv%s，练到 lv%s 不是有效的练级要求。' % (
            s, cur_level, args.level))
        print('请提高目标等级，或与用户确认另一个技能/保底任务。')
        return 2
    plans = planner.load_plans()
    ui_map = planner.load_ui_map()
    plan = (plans.get('skills') or {}).get(s)
    if not plan:
        print('plans.json 里没有技能 %s 的方案，先按 references/plan-authoring.md 添加。' % s)
        return 2
    fb, err = planner.build_fallback(args.then, st, plans, ui_map)
    if err:
        print('保底任务不合法：%s' % err)
        return 2
    old = read_json(GOALS, {}) or {}
    goals = {'target': s, 'label': plan.get('label') or core.SKILL_ZH.get(s, s),
             'target_level': args.level, 'start_level': cur_level, 'start_xp': cur_xp,
             'created': now(), 'interrupt_unrelated': bool(args.interrupt),
             'note': args.note or '', 'fallback': fb}
    write_json(GOALS, goals)
    if os.path.exists(FAIL):
        os.remove(FAIL)
    fb_text = planner.describe_fallback(fb, plans, ui_map)
    log_event('set_goals', target=s, target_level=args.level, fallback=fb_text,
              previous=old.get('target') or old.get('targets'),
              interrupt=goals['interrupt_unrelated'])
    print('目标已写入：%s（%s）lv%s → lv%s（起点 XP %s）' % (
        s, goals['label'], cur_level if cur_level is not None else '?', args.level,
        cur_xp if cur_xp is not None else '?'))
    print(fb_text)
    sched = read_json(SCHED, {}) or {}
    if sched.get('name'):
        print('定时任务：Windows 计划任务 %s 每 %s 分钟自动 tick（%s）' % (
            sched['name'], sched.get('minutes', 5), sched.get('command', '')))
    else:
        print('定时任务：尚未安装，运行 `python runner.py install-scheduler`（默认每 5 分钟）。')
    # dry decision preview (live, read-only)
    st = core.read_state()
    eff = planner.active_inject_target(st, goals, plans) or s
    game_data_driver.inject_dynamic_train(ui_map, st, eff)
    dec = planner.decide(st, goals, plans, ui_map, preferred_monster=preferred_monster(eff))
    print('当前判定：[%s] %s' % (dec['mode'], dec['message']))
    for line in goal_summary_lines(dec.get('goal'), prefix='  '):
        print(line)
    for sp in dec['supplies']:
        extra = ''
        if sp.get('kind') == 'food':
            extra = '  [食物槽 %s，生料 %s %s/%s]' % (sp.get('food'), sp.get('raw'),
                                                    sp.get('raw_have'), sp.get('raw_min'))
        print('  - %-14s %s  %s/%s%s' % (sp['id'], 'OK ' if sp['ok'] else '缺 ', sp['have'], sp['need'], extra))
    return 0


def _run_schtasks(*args):
    try:
        r = subprocess.run(['schtasks', *args], capture_output=True, text=True,
                           errors='replace', timeout=30)
        out = ((r.stdout or '') + (r.stderr or '')).strip()
        return r.returncode, out
    except Exception as e:  # noqa: BLE001
        return 1, str(e)


def build_scheduler_wrapper():
    """Self-locating cmd wrapper with no machine-specific absolute paths."""
    return '\r\n'.join([
        '@echo off',
        'setlocal',
        'for %%I in ("%~dp0..") do set "ROOT=%%~fI"',
        'cd /d "%ROOT%"',
        'set "PY=python"',
        'if exist "%ROOT%\\.venv\\Scripts\\python.exe" set "PY=%ROOT%\\.venv\\Scripts\\python.exe"',
        '"%PY%" "%ROOT%\\scripts\\runner.py" tick --quiet >> "%ROOT%\\state\\tick.log" 2>&1',
        '',
    ])


def build_hidden_launcher():
    """Self-locating VBS launcher: run the cmd wrapper without a console window.

    Task Scheduler starts wscript.exe (a GUI-subsystem host, so no console);
    the VBS then runs run_tick.cmd with window style 0 (hidden). This keeps
    the interactive logon token needed by PostMessage without flashing a
    cmd window every tick.
    """
    return '\r\n'.join([
        'Option Explicit',
        'Dim fso, sh, root, cmd',
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        'Set sh = CreateObject("WScript.Shell")',
        'root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))',
        'cmd = "cmd.exe /d /s /c " & Chr(34) & Chr(34) & root & "\\scripts\\run_tick.cmd" & Chr(34) & Chr(34)',
        'sh.Run cmd, 0, False',
        '',
    ])


def build_scheduler_command(vbs_path):
    """Task Scheduler action: GUI-subsystem wscript.exe runs the hidden launcher."""
    return 'wscript.exe //B //Nologo "%s"' % vbs_path


def cmd_install_scheduler(args):
    """Install/replace a Windows Task Scheduler task running `tick --quiet` every N minutes."""
    minutes = int(args.minutes)
    if minutes < 1:
        print('--minutes 至少为 1')
        return 2
    name = args.name
    cmd_path = os.path.join(HERE, 'run_tick.cmd')
    vbs_path = os.path.join(HERE, 'run_tick_hidden.vbs')
    with open(cmd_path, 'w', encoding='ascii', newline='') as f:
        f.write(build_scheduler_wrapper())
    with open(vbs_path, 'w', encoding='ascii', newline='') as f:
        f.write(build_hidden_launcher())
    code, out = _run_schtasks('/Create', '/TN', name, '/TR', build_scheduler_command(vbs_path),
                              '/SC', 'MINUTE', '/MO', str(minutes), '/F')
    if code != 0:
        print('安装 Windows 计划任务失败（schtasks exit=%s）：%s' % (code, out))
        return 1
    info = {'type': 'windows-schtasks', 'name': name, 'minutes': minutes,
            'command': 'scripts/run_tick_hidden.vbs', 'wrapper': 'scripts/run_tick.cmd',
            'python': 'python',
            'log': 'state/tick.log', 'created': now()}
    write_json(SCHED, info)
    log_event('install_scheduler', **info)
    print('已安装 Windows 计划任务：%s（每 %s 分钟执行 %s，隐藏窗口）' % (
        name, minutes, 'scripts/run_tick_hidden.vbs'))
    print('  命令：python scripts/runner.py tick --quiet（输出追加到 state/tick.log）')
    print('  每轮摘要：%s（最新）+ %s（历史）' % (SUMMARY_REL, HISTORY_REL))
    print('  立即跑一次：schtasks /Run /TN %s' % name)
    return 0


def cmd_uninstall_scheduler(args):
    sched = read_json(SCHED, {}) or {}
    name = args.name or sched.get('name') or DEFAULT_TASK
    code, out = _run_schtasks('/Delete', '/TN', name, '/F')
    if code != 0 and 'cannot find' not in out.lower() and '找不到' not in out:
        print('删除 Windows 计划任务失败（exit=%s）：%s' % (code, out))
        return 1
    if os.path.exists(SCHED):
        os.remove(SCHED)
    for fname in ('run_tick.cmd', 'run_tick_hidden.vbs'):
        path = os.path.join(HERE, fname)
        if os.path.exists(path):
            try:
                os.remove(path)
            except OSError:
                pass
    log_event('uninstall_scheduler', name=name)
    print('已删除 Windows 计划任务：%s（状态文件与摘要保留）' % name)
    return 0


def _decision_now(st, goals, plans, ui_map):
    eff = planner.active_inject_target(st, goals, plans) or goals.get('target')
    game_data_driver.inject_dynamic_train(ui_map, st, eff)
    return planner.decide(st, goals, plans, ui_map, preferred_monster=preferred_monster(eff))


def print_status(data=None):
    if data is None:
        data = read_json(STATUS, {}) or {}
    st = core.read_state()
    plans = planner.load_plans()
    goals = read_json(GOALS) or {}
    ui_map = planner.load_ui_map()
    dec = _decision_now(st, goals, plans, ui_map)
    print('时间       : %s   （存档 %s，%ss 前，%s）' % (now(), st.get('save_time'), st.get('age_s'),
                                                '游戏在跑' if st.get('alive') else '游戏离线/暂停'))
    for line in goal_summary_lines(dec.get('goal'), prefix=''):
        print(line)
    sp_line = save_progress_line(dec, prefix='')
    if sp_line:
        print(sp_line)
    print('当前动作   : %s / %s' % (st['active'].get('entity') or '-', st['active'].get('action') or '空闲'))
    food = st.get('food') or {}
    if food.get('default'):
        bank = st.get('bank', {})
        lo = food.get('loadouts') or {}
        print('战斗食物   : %s（银行 %s）%s' % (
            food['default'], bank.get(food['default'], 0),
            ('  各配装指定：' + '，'.join('%s→%s' % (k, v) for k, v in lo.items())) if lo else ''))
    print('弹药       : %s%s' % (_ammo_brief(st),
                                ('  阈值 %d' % dec['ammo']['min']) if dec.get('ammo') else ''))
    print('判定       : [%s] %s' % (dec['mode'], dec['message']))
    if dec['supplies']:
        print('补给水位   :')
        for s in dec['supplies']:
            extra = ''
            if s.get('kind') == 'food':
                extra = '  [食物槽 %s，生料 %s %s/%s]' % (s.get('food'), s.get('raw'),
                                                        s.get('raw_have'), s.get('raw_min'))
            print('   %s %-15s %6s / %-6s%s  (%s)' % ('✔' if s['ok'] else '✘', s['label'], s['have'], s['need'], extra, s['target']))
    if dec.get('action'):
        print('下一动作   : %s — %s' % (dec['action'].get('playbook'), dec['action'].get('why')))
    if dec.get('blocked'):
        print('阻塞       : %s' % dec['blocked'].get('message'))
    sched = read_json(SCHED, {}) or {}
    if sched.get('name'):
        print('定时任务   : Windows 计划任务 %s（每 %s 分钟）→ 摘要 %s' % (
            sched['name'], sched.get('minutes', 5), SUMMARY_REL))
    else:
        print('定时任务   : 未安装（python runner.py install-scheduler）')
    lr = (data or {}).get('last_result')
    if lr:
        print('上次操作   : %s %s %s -> %s' % (lr.get('t'), '[OK]' if lr.get('ok') else '[FAIL]',
                                         lr.get('playbook'), lr.get('detail')))
    fail = read_json(FAIL)
    if fail:
        print('失败计数   : %s x%s @ %s' % (fail.get('playbook'), fail.get('count'), fail.get('t')))


def cmd_tick(args):
    return tick(dry=args.dry_run, quiet=args.quiet)


def cmd_status(args):
    if args.json:
        st = core.read_state()
        goals = read_json(GOALS) or {}
        plans = planner.load_plans()
        ui_map = planner.load_ui_map()
        dec = _decision_now(st, goals, plans, ui_map)
        goal = dec.get('goal') or {}
        out = {'updated': now(), 'goals': goals, 'target': dec.get('target'),
               'target_level': goal.get('target_level'),
               'target_progress': goal.get('percent'),
               'goal': goal, 'save_progress': dec.get('save_progress'),
               'mode': dec['mode'], 'message': dec['message'],
               'active': st.get('active'), 'supplies': dec['supplies'],
               'ammo': dec.get('ammo'),
               'action': dec.get('action'), 'blocked': dec.get('blocked'),
               'status_file': read_json(STATUS, {}), 'fail': read_json(FAIL),
               'scheduler': read_json(SCHED, {}),
               'summary_file': SUMMARY_REL, 'history_file': HISTORY_REL}
        print(json.dumps(out, ensure_ascii=False, indent=1))
        return 0
    print_status()
    return 0


def cmd_clear_goals(args):
    sched = read_json(SCHED, {}) or {}
    for p in (GOALS, STATUS, FAIL):
        if os.path.exists(p):
            os.remove(p)
    log_event('clear_goals')
    print('已清除目标与状态（之后 tick 会直接退出，不再操作游戏）')
    if sched.get('name'):
        print('Windows 计划任务仍在：%s（每 %s 分钟空跑一次，只写“未设置目标”摘要）。要彻底停止：python runner.py uninstall-scheduler'
              % (sched['name'], sched.get('minutes', 5)))
    # refresh summary with the "no goals" snapshot right away
    tick(quiet=True)
    return 0


def cmd_play(args):
    ui_map = planner.load_ui_map()
    st = core.read_state()
    game_data_driver.inject_dynamic_train(ui_map, st)
    ok, detail, _ = run_playbook(args.playbook, ui_map, st, quiet=False, dry=args.dry_run)
    print(('[OK] ' if ok else '[FAIL] ') + detail)
    return 0 if ok else 1


def cmd_shot(args):
    img = winio.printwindow()
    if not img:
        print('Melvor2 窗口未找到')
        return 1
    out = args.out or os.path.join(STATE, 'shot.png')
    img.save(out)
    print('saved', out, img.size)
    return 0


def main():
    ap = argparse.ArgumentParser(
        prog='runner.py',
        description='Melvor Idle 2 auto attendant (skill + target level + guaranteed fallback task)')
    sub = ap.add_subparsers(dest='cmd')

    p = sub.add_parser('set-goals'); p.add_argument('skills', nargs='+', metavar='SKILL')
    p.add_argument('--to', '--level', dest='level', type=int, default=None,
                   help='target level for the skill (required, > current level)')
    p.add_argument('--then', action='append', default=None, metavar='FALLBACK',
                   help='fallback task after the level is reached; repeatable chain: '
                        'playbook:<name> | supply:<Skill>:<rule> | skill:<Skill>:<level>')
    p.add_argument('--interrupt', action='store_true'); p.add_argument('--note', default='')
    p.set_defaults(fn=cmd_set_goals)

    p = sub.add_parser('install-scheduler')
    p.add_argument('--minutes', type=int, default=5)
    p.add_argument('--name', default=DEFAULT_TASK)
    p.set_defaults(fn=cmd_install_scheduler)

    p = sub.add_parser('uninstall-scheduler')
    p.add_argument('--name', default=None)
    p.set_defaults(fn=cmd_uninstall_scheduler)

    p = sub.add_parser('tick'); p.add_argument('--dry-run', action='store_true')
    p.add_argument('--quiet', action='store_true'); p.set_defaults(fn=cmd_tick)

    p = sub.add_parser('status'); p.add_argument('--json', action='store_true'); p.set_defaults(fn=cmd_status)

    p = sub.add_parser('clear-goals')
    p.set_defaults(fn=cmd_clear_goals)

    p = sub.add_parser('play'); p.add_argument('playbook'); p.add_argument('--dry-run', action='store_true')
    p.set_defaults(fn=cmd_play)

    p = sub.add_parser('shot'); p.add_argument('out', nargs='?'); p.set_defaults(fn=cmd_shot)

    args = ap.parse_args()
    if not getattr(args, 'fn', None):
        ap.print_help()
        return 1
    return args.fn(args) or 0


if __name__ == '__main__':
    sys.exit(main())
