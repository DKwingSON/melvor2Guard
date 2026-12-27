#!/usr/bin/env python3
"""Read-only helper for the periodic DSH progress check.

It never clicks, edits goals, runs tick, or installs schedulers. It reads the
current save/status and appends agent-written reports to the gitignored
hourly_reports.jsonl file at the workspace root. The root location stays
writable under the DSH workspace-write sandbox, unlike the state/ subdirectory.
"""
import argparse
import datetime as dt
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
ROOT = os.path.dirname(HERE)
STATE = os.path.join(ROOT, 'state')
REPORTS = os.path.join(ROOT, 'hourly_reports.jsonl')
GOALS = os.path.join(STATE, 'goals.json')
STATUS = os.path.join(STATE, 'status.json')
HISTORY = os.path.join(STATE, 'history.md')
FAIL = os.path.join(STATE, 'fail.json')
TS_FMT = '%Y-%m-%d %H:%M:%S'
STATUS_STALE_MINUTES = 15
HISTORY_TS = re.compile(r'^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \|')

import core  # noqa: E402

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    sys.stdin.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass


def now_dt():
    return dt.datetime.now().replace(microsecond=0)


def now_str():
    return now_dt().strftime(TS_FMT)


def parse_ts(value):
    try:
        return dt.datetime.strptime(value, TS_FMT)
    except Exception:
        return None


def read_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def read_last_report():
    if not os.path.exists(REPORTS):
        return None
    last = None
    with open(REPORTS, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                last = json.loads(line)
            except Exception:
                continue
    return last


def history_entries():
    if not os.path.exists(HISTORY):
        return []
    out = []
    with open(HISTORY, encoding='utf-8') as f:
        for line in f:
            line = line.rstrip('\n')
            m = HISTORY_TS.match(line)
            if m:
                out.append((m.group(1), line))
    return out


def build_context():
    now = now_dt()
    goals = read_json(GOALS, {}) or {}
    status = read_json(STATUS, {}) or {}
    fail = read_json(FAIL)
    target = goals.get('target') or ''

    try:
        st = core.read_state()
    except Exception as e:  # noqa: BLE001
        st = {'alive': False, 'error': str(e), 'active': {'entity': '', 'action': ''},
              'skills': {}, 'bank': {}}
    active = st.get('active') or {}
    skill = (st.get('skills') or {}).get(target) if target else None
    level = skill.get('level') if isinstance(skill, dict) else None
    xp = skill.get('xp') if isinstance(skill, dict) else None
    status_updated = status.get('updated')
    status_age = None
    updated_dt = parse_ts(status_updated)
    if updated_dt:
        status_age = round((now - updated_dt).total_seconds() / 60.0, 1)

    prev = read_last_report()
    last_at = prev.get('reported_at') if isinstance(prev, dict) else None
    last_dt = parse_ts(last_at)
    elapsed = round((now - last_dt).total_seconds() / 60.0, 1) if last_dt else None

    prev_snap = prev.get('snapshot') if isinstance(prev, dict) else None
    prev_snap = prev_snap if isinstance(prev_snap, dict) else {}
    prev_supplies = prev_snap.get('supplies') if isinstance(prev_snap.get('supplies'), dict) else {}
    supplies = []
    for s in status.get('supplies') or []:
        sid = s.get('id')
        have = s.get('have')
        old_have = prev_supplies.get(sid)
        supplies.append({
            'id': sid,
            'label': s.get('label'),
            'have': have,
            'need': s.get('need'),
            'ok': s.get('ok'),
            'prev_have': old_have,
            'delta': (have - old_have) if isinstance(have, (int, float))
            and isinstance(old_have, (int, float)) else None,
        })

    snapshot = {
        'target': target,
        'level': level,
        'xp': xp,
        'active': {'entity': active.get('entity', ''), 'action': active.get('action', '')},
        'save_time': st.get('save_time'),
        'save_age_s': st.get('age_s'),
        'game_alive': bool(st.get('alive')),
        'status_updated': status_updated,
        'mode': status.get('mode'),
        'supplies': {s['id']: s.get('have') for s in supplies if s.get('id')},
    }

    problems = []

    def problem(code, detail):
        problems.append({'code': code, 'detail': detail})

    if not target:
        problem('no_goal', '未设置目标技能（state/goals.json 缺少 target）')
    if not st.get('alive'):
        if st.get('error'):
            detail = '游戏存档不可用：%s' % st.get('error')
        else:
            detail = '存档 %s，%s 秒前未更新（阈值 75 秒）' % (
                st.get('save_time'), st.get('age_s'))
        problem('game_offline', detail)
    action = (active.get('action') or '').strip()
    if not action:
        problem('idle', '当前没有任何动作（active.action 为空）：%s/%s' % (
            active.get('entity') or '-', action or '空闲'))
    if status.get('mode') == 'blocked' or status.get('blocked'):
        b = status.get('blocked') or {}
        problem('blocked', b.get('message') or status.get('message') or '状态为 blocked')
    if fail:
        problem('failure', '存在失败记录：%s x%s（%s）' % (
            fail.get('playbook'), fail.get('count'), fail.get('reason')))
    if status_age is None:
        problem('status_missing', '找不到 state/status.json 或缺少 updated 时间，Windows 定时轮询可能未运行')
    elif status_age > STATUS_STALE_MINUTES:
        problem('status_stale', '最近一次 tick 状态更新于 %s，距今 %s 分钟（>%s），Windows 定时轮询可能未运行' % (
            status_updated, status_age, STATUS_STALE_MINUTES))

    entries = history_entries()
    since_entries = []
    for ts, line in entries:
        if last_dt and parse_ts(ts) and parse_ts(ts) <= last_dt:
            continue
        since_entries.append(line)
    recent = since_entries[-30:]

    level_delta = None
    xp_delta = None
    target_changed = bool(prev_snap) and prev_snap.get('target') != target
    if isinstance(level, (int, float)) and isinstance(prev_snap.get('level'), (int, float)) and not target_changed:
        level_delta = level - prev_snap.get('level')
    if isinstance(xp, (int, float)) and isinstance(prev_snap.get('xp'), (int, float)) and not target_changed:
        xp_delta = round(xp - prev_snap.get('xp'), 2)

    context = {
        'now': now.strftime(TS_FMT),
        'report_file': 'hourly_reports.jsonl',
        'first_report': prev is None,
        'last_report_at': last_at,
        'elapsed_minutes_since_last_report': elapsed,
        'last_report': {
            'reported_at': last_at,
            'summary': prev.get('summary') if isinstance(prev, dict) else None,
            'problems': prev.get('problems') if isinstance(prev, dict) else None,
        } if isinstance(prev, dict) else None,
        'problems': problems,
        'current': snapshot,
        'supplies': supplies,
        'delta_since_last_report': {
            'target_changed': target_changed,
            'level': level_delta,
            'xp': xp_delta,
        },
        'history': {
            'entries_since_last_report': len(since_entries),
            'idle_entries_since_last_report': sum('当前 -/空闲' in x for x in since_entries),
            'blocked_entries_since_last_report': sum('[blocked]' in x for x in since_entries),
            'failed_action_entries_since_last_report': sum('FAIL' in x for x in since_entries),
            'recent_lines': recent,
        },
    }
    return context


def save_report(summary):
    summary = (summary or '').strip()
    if not summary:
        raise SystemExit('汇报正文为空，未保存')
    ctx = build_context()
    record = {
        'reported_at': ctx['now'],
        'summary': summary,
        'problems': ctx['problems'],
        'snapshot': ctx['current'],
    }
    os.makedirs(STATE, exist_ok=True)
    with open(REPORTS, 'a', encoding='utf-8') as f:
        f.write(json.dumps(record, ensure_ascii=False) + '\n')
    return record


def main():
    parser = argparse.ArgumentParser(description='DSH periodic progress-check helper')
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('context', help='print JSON: last report, current state, deltas, problems')
    save = sub.add_parser('save', help='append a report; defaults to reading summary from stdin')
    save.add_argument('--summary', help='report text; if omitted, read UTF-8 text from stdin')
    args = parser.parse_args()
    if args.command == 'context':
        print(json.dumps(build_context(), ensure_ascii=False, indent=1))
        return 0
    summary = args.summary if args.summary is not None else sys.stdin.read()
    record = save_report(summary)
    print('已保存汇报：hourly_reports.jsonl @ %s' % record['reported_at'])
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
