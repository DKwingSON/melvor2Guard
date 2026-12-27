'use strict';
/**
 * Melvor Idle 2 auto-attendant CLI. Node.js port of scripts/runner.py.
 *
 * One goal = exactly one target skill. Scheduling is done by a Windows Task
 * Scheduler task every minute (installed by `install-scheduler`, which wraps
 * `tick --quiet` into scripts/run_tick.cmd and starts it through the hidden
 * scripts/run_tick_hidden.vbs launcher so no console window appears). Each tick
 * writes a human-readable summary of the current situation to state/summary.md
 * and appends one line to state/history.md.
 *
 * Commands (run with Node.js LTS, `npm ci` installed):
 *   set-goals <skill> [--to N] [--then FALLBACK]... [--interrupt] [--note TEXT]
 *   install-scheduler [--minutes 1] [--name N]      create/replace the 1-min Windows task
 *   uninstall-scheduler                             delete the Windows task
 *   tick [--dry-run] [--quiet]                      one watcher iteration (+ summary file)
 *   repair                                          scan recent error logs and apply safe self-repairs
 *   status [--json]                                 human/agent readable current situation
 *   clear-goals                                     stop acting (tick exits when no target)
 *   play <playbook> [--dry-run]                     execute one UI playbook directly
 *   shot [out.png]                                  save a window screenshot (lock-screen safe)
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { nowStr, readJson, writeJson, sleepSync } = require('./util');
const core = require('./core');
const planner = require('./planner');
const winio = require('./winio');
const gameDataDriver = require('./game_data_driver');
const selfRepair = require('./self_repair');

const R = module.exports = {};

R.HERE = __dirname;
R.ROOT = path.dirname(R.HERE);
R.STATE = path.join(R.ROOT, 'state');
fs.mkdirSync(R.STATE, { recursive: true });
R.GOALS = path.join(R.STATE, 'goals.json');
R.STATUS = path.join(R.STATE, 'status.json');
R.SCHED = path.join(R.STATE, 'scheduler.json');
R.FAIL = path.join(R.STATE, 'fail.json');
R.LOG = path.join(R.STATE, 'log.jsonl');
R.SUMMARY = path.join(R.STATE, 'summary.md');
R.HISTORY = path.join(R.STATE, 'history.md');
R.LOCK = path.join(R.STATE, 'tick.lock');
R.DEFAULT_TASK = 'MelvorIdleTrainer';
R.DEFAULT_SCHEDULER_MINUTES = 1;
R.SUMMARY_REL = 'state/summary.md';
R.HISTORY_REL = 'state/history.md';

// Exposed module objects so callers/tests can substitute behaviour (CJS exports are mutable).
R.core = core;
R.planner = planner;
R.winio = winio;
R.gameDataDriver = gameDataDriver;
R.selfRepair = selfRepair;

function now() { return nowStr(); }

function logEvent(event, kw = {}) {
  const rec = { t: now(), event };
  for (const [k, v] of Object.entries(kw || {})) {
    if (v !== null && v !== undefined) rec[k] = v;
  }
  fs.appendFileSync(R.LOG, JSON.stringify(rec) + '\n', 'utf8');
}

function say(msg, quiet = false) {
  if (!quiet) console.log(msg);
}

// ------------------------------------------------------------------ tick core

function saveMtime(file) {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch (e) {
    return 0.0;
  }
}

function waitForNewSave(savePath, sinceMtime, timeout = 16.0) {
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < timeout) {
    sleepSync(600);
    if (saveMtime(savePath) > sinceMtime + 0.01) {
      sleepSync(350); // let the file finish writing
      try {
        return core.readState();
      } catch (e) {
        continue;
      }
    }
  }
  return null;
}

function ammoOf(st) {
  const g = ((st.equipment || {}).Equipment) || {};
  const c = ((st.equipment_counts || {}).Equipment) || {};
  const item = g.Ammo;
  const cnt = item ? Math.trunc(Number(c.Ammo ?? 0) || 0) : 0;
  return [item ?? null, cnt];
}

/** before/after are full state dicts (core.readState()). */
function verify(pb, before, after) {
  if (pb.expect_ammo) {
    const [bItem, bCnt] = ammoOf(before);
    const [aItem, aCnt] = ammoOf(after);
    const base = bItem === aItem ? bCnt : 0;
    if (aItem && String(aItem).endsWith('Arrows') && aCnt > base) {
      return [true, `弹药已装入：${aItem} ×${base} → ×${aCnt}`];
    }
    return [false, `弹药未增加（当前 ${aItem || '空'} ×${aCnt}，之前 ${bItem || '空'} ×${bCnt}）`];
  }
  const b = (before || {}).active || {};
  const a = (after || {}).active || {};
  const bEnt = b.entity ?? '';
  const bAct = b.action ?? '';
  const aEnt = a.entity ?? '';
  const aAct = a.action ?? '';
  if (pb.expect_idle) {
    if (!String(aAct).trim()) return [true, '已空闲'];
    return [false, `仍是 ${aEnt} / ${aAct}（停止未生效）`];
  }
  if (!String(aAct).trim()) return [false, '动作仍为空（点击未生效）'];
  const exp = pb.expect_entity;
  const match = pb.match || [];
  const entityOk = (!exp) || (aEnt === exp);
  const matchOk = (!match.length) ||
    match.some(m => String(aAct).toLowerCase().includes(String(m).toLowerCase()));
  const changed = (aEnt !== bEnt) || (aAct !== bAct);
  if (entityOk && matchOk) {
    const note = changed ? '' : '（原本就是该动作，已确认保持）';
    return [true, `${aEnt} / ${aAct}${note}`];
  }
  if (!changed) return [false, `动作未变化，仍为 ${aEnt} / ${aAct}`];
  if (!entityOk) return [false, `实体不符：期望 ${exp}，实际 ${aEnt} / ${aAct}`];
  return [true, `${aEnt} / ${aAct}（动作名与预期关键词 ${match.join('/')} 不完全一致，但实体正确）`];
}

/**
 * Execute + verify one playbook. Returns [ok, detail, afterState].
 * Verification is save-driven: wait for autosaves newer than the click; a save
 * written in the first ~0.8s after the clicks may still carry the pre-click
 * state, so a failing check on such an early save keeps waiting.
 */
function runPlaybook(name, uiMap, st, quiet = false, dry = false) {
  const pb = ((uiMap || {}).playbooks || {})[name];
  if (!pb) return [false, `ui_map 缺少 playbook: ${name}`, st];
  if (dry) return [true, `[dry-run] 将执行 ${name}：${JSON.stringify(pb.steps)}`, st];
  const before = st;
  let mtime = saveMtime(st.save);
  say(`执行 ${name}（${pb.label || ''}）…`, quiet);
  winio.runSteps(pb.steps, quiet ? null : console.log);
  const tDone = Date.now();
  const deadline = tDone + 18000;
  let lastSt = null;
  let lastDetail = '等待存档刷新超时（是否暂停/卡死？）';
  while (Date.now() < deadline) {
    sleepSync(500);
    const m = saveMtime(st.save);
    if (m <= mtime + 0.01) continue;
    mtime = m;
    sleepSync(350); // let the file finish writing
    let st2;
    try {
      st2 = core.readState();
    } catch (e) {
      continue;
    }
    const [ok, detail] = verify(pb, before, st2);
    lastSt = st2;
    lastDetail = detail;
    if (ok) return [true, detail, st2];
    if (m >= tDone / 1000 + 0.8) { // save written after the action had time to register
      return [false, detail, st2];
    }
  }
  if (lastSt !== null) return [false, lastDetail, lastSt];
  return [false, lastDetail, st];
}

function recordFail(playbook, active, reason) {
  let cur = readJson(R.FAIL, {}) || {};
  const sig = `${playbook}|${(active || {}).entity ?? 'None'}|${(active || {}).action ?? 'None'}`;
  if (cur.sig === sig) {
    cur.count = (cur.count ?? 1) + 1;
  } else {
    cur = { sig, count: 1, playbook };
  }
  cur.t = now();
  cur.reason = reason;
  writeJson(R.FAIL, cur);
  try {
    const img = winio.printWindow();
    if (img) img.save(path.join(R.STATE, 'last_fail.png'));
  } catch (e) {
    // screenshot failure must not hide the recorded failure
  }
  return cur;
}

function hasGoal(goals) {
  const g = goals || {};
  return Boolean(g.target || ((g.targets || []).length));
}

/** Human-readable goal stage / progress / fallback lines (summary + status). */
function goalSummaryLines(goal, prefix = '- ') {
  goal = goal || {};
  const out = [];
  const completed = goal.completed || [];
  if (completed.length) {
    out.push(prefix + '已完成     : ' + completed.map(
      c => `${c.label || c.target} lv${c.level}/${c.target_level}`).join('；'));
  }
  const stage = goal.stage;
  if (stage === 'skill') {
    const label = goal.label || goal.target || '';
    const title = goal.is_fallback ? '保底目标' : '目标技能';
    const tl = goal.target_level;
    if (tl === null || tl === undefined) {
      out.push(`${prefix}${title} : ${label}（${goal.target}）lv${goal.level}（旧目标：未设目标等级与保底）`);
    } else {
      out.push(`${prefix}${title} : ${label}（${goal.target}）lv${goal.level} → lv${tl}` +
        `${goal.is_fallback ? ' [保底阶段]' : ''}`);
      if (goal.percent !== null && goal.percent !== undefined) {
        let extra = '';
        if (goal.xp !== null && goal.xp !== undefined) {
          extra = `（XP ${Number(goal.xp).toFixed(0)} / ` +
            `${goal.target_xp ? Number(goal.target_xp).toFixed(0) : '?'}，起点 lv${goal.start_level}）`;
        }
        out.push(`${prefix}目标进度   : ${Number(goal.percent).toFixed(2)}%${extra}`);
      }
    }
    if (goal.fallback) out.push(prefix + goal.fallback);
  } else if (stage === 'supply') {
    let stateTxt = '';
    if (goal.rule_have !== null && goal.rule_have !== undefined) {
      stateTxt = `：${goal.rule_have}/${goal.rule_need} ${goal.rule_ok ? '✔' : '✘'}`;
    }
    out.push(`${prefix}保底任务   : 维持 ${goal.label || goal.rule}（${goal.target} / ${goal.rule}）${stateTxt}`);
  } else if (stage === 'playbook') {
    out.push(`${prefix}保底任务   : ${goal.label || goal.playbook}（playbook:${goal.playbook}）`);
  } else if (stage === 'error') {
    out.push(`${prefix}目标       : 目标阶段无法解析（${goal.error}）`);
  } else {
    out.push(`${prefix}目标       : 未设置`);
  }
  return out;
}

function saveProgressLine(dec, prefix = '- ') {
  const sp = (dec || {}).save_progress || {};
  if (!sp.max_total_level) return '';
  return `${prefix}存档进度   : 技能总等级 ${sp.total_level}/${sp.max_total_level} = ` +
    `${Number(sp.percent || 0).toFixed(2)}%（仅 Skills 项，非官方六项总完成度）`;
}

// ------------------------------------------------------------------ summary files

function foodBrief(st) {
  const food = st.food || {};
  if (!food.default) return '';
  return `${food.default}（银行 ${(st.bank || {})[food.default] ?? 0}）`;
}

function ammoBrief(st) {
  const [item, cnt] = ammoOf(st);
  const bank = (st.bank || {}).CopperArrows || 0;
  if (item) return `箭袋 ${item} ×${cnt}（银行铜箭 ${bank}）`;
  return `箭袋空（银行铜箭 ${bank}）`;
}

/** Human-readable snapshot for state/summary.md (overwritten every tick). */
function buildSummary(st, goals, dec, actions, blocked, lastResult) {
  const act = st.active || {};
  const lines = ['# Melvor Idle guard 模式摘要', ''];
  lines.push(`- 生成时间   : ${now()}`);
  lines.push(...goalSummaryLines(dec.goal));
  const spLine = saveProgressLine(dec);
  if (spLine) lines.push(spLine);
  lines.push(`- 游戏       : ${st.alive ? '在跑' : '离线/暂停'}（存档 ${st.save_time}，${st.age_s}s 前）`);
  lines.push(`- 当前动作   : ${act.entity || '-'} / ${act.action || '空闲'}`);
  const fb = foodBrief(st);
  if (fb) lines.push(`- 战斗食物   : ${fb}`);
  lines.push(`- 弹药       : ${ammoBrief(st)}`);
  lines.push(`- 判定       : [${dec.mode}] ${dec.message}`);
  if ((dec.supplies || []).length) {
    lines.push('');
    lines.push('## 补给水位');
    for (const s of dec.supplies) {
      let extra = '';
      if (s.kind === 'food') extra = `（生料 ${s.raw} ${s.raw_have}/${s.raw_min}）`;
      lines.push(`- ${s.ok ? '✔' : '✘'} ${s.label}：${s.have}/${s.need}${extra}`);
    }
  }
  lines.push('');
  lines.push('## 本次执行');
  if (actions && actions.length) {
    for (const a of actions) {
      lines.push(`- ${a.ok ? '[OK]' : '[FAIL]'} ${a.playbook} -> ${a.detail}（原因：${a.why ?? ''}）`);
    }
  } else {
    lines.push('- 无界面操作');
  }
  if (lastResult && !(actions && actions.length)) {
    lines.push(`- 上次操作   : ${lastResult.t} ${lastResult.ok ? '[OK]' : '[FAIL]'} ` +
      `${lastResult.playbook} -> ${lastResult.detail}`);
  }
  if (blocked) {
    lines.push(`- 阻塞       : ${blocked.message}`);
  } else if (dec.action) {
    lines.push(`- 下一步     : ${dec.action.playbook}（${dec.action.why}）`);
  } else {
    lines.push('- 下一步     : 无（判定无需操作）');
  }
  const fail = readJson(R.FAIL);
  if (fail) {
    lines.push(`- 失败计数   : ${fail.playbook} x${fail.count} @ ${fail.t}（${fail.reason}）`);
  }
  lines.push('');
  return lines.join('\n');
}

/** One compact line per tick in state/history.md (keeps the latest ~500). */
function appendHistory(st, dec, actions, blocked) {
  try {
    if (!fs.existsSync(R.HISTORY)) {
      fs.writeFileSync(R.HISTORY,
        '# Melvor Idle guard 模式历史（由 Windows 计划任务定时驱动，最新在下）\n\n', 'utf8');
    }
    const act = st.active || {};
    const acts = (actions || []).map(
      a => `${a.ok ? 'OK' : 'FAIL'} ${a.playbook}->${a.detail}`).join('；') || '无';
    const msg = blocked ? blocked.message : dec.message;
    let line = `- ${now()} | [${dec.mode}] ${msg} | 当前 ${act.entity || '-'}/${act.action || '空闲'} | 操作 ${acts}`;
    line = line.split(/\s+/).filter(Boolean).join(' '); // single line
    fs.appendFileSync(R.HISTORY, line + '\n', 'utf8');
    const rows = fs.readFileSync(R.HISTORY, 'utf8').split(/\r?\n/);
    const entries = rows.filter(r => r.startsWith('- '));
    if (entries.length > 500) {
      const head = rows.filter(r => !r.startsWith('- ') && r.trim());
      fs.writeFileSync(R.HISTORY,
        [...head.slice(0, 1), '', ...entries.slice(-500)].join('\n') + '\n', 'utf8');
    }
  } catch (e) {
    // summary history must never break a tick
  }
}

/** Best monster computed from official game data (state/recommendation.json). */
function preferredMonster(target = null) {
  const rec = readJson(path.join(R.STATE, 'recommendation.json')) || {};
  if (target && rec.target !== target) return null;
  return rec.best ?? null;
}

/** Final read-only decision after the actions so summary/status are current. */
function refreshDecisionView(st, goals) {
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  const eff = planner.activeInjectTarget(st, goals, plans) || goals.target;
  gameDataDriver.injectDynamicTrain(uiMap, st, eff);
  const dec = planner.decide(st, goals, plans, uiMap, R.preferredMonster(eff));
  const goal = dec.goal || {};
  const skills = {};
  for (const [k, v] of Object.entries(st.skills || {})) skills[k] = (v || {}).level;
  const status = {
    updated: now(), goals, target: dec.target ?? null,
    target_level: goal.target_level ?? null,
    target_progress: goal.percent ?? null,
    goal, save_progress: dec.save_progress ?? null,
    mode: dec.mode, message: dec.message,
    active: st.active || {}, supplies: dec.supplies || [],
    ammo: dec.ammo ?? null,
    pending: dec.action ?? null, blocked: dec.blocked ?? null,
    save_time: st.save_time ?? null, save_age_s: st.age_s ?? null,
    save_path: st.save ?? null,
    game_alive: st.alive ?? null,
    skills,
  };
  return [dec, status];
}

function acquireLock() {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(R.LOCK, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age;
      try {
        age = Date.now() / 1000 - fs.statSync(R.LOCK).mtimeMs / 1000;
      } catch (e2) {
        age = 999.0;
      }
      if (age > 150.0) { // stale lock from a killed run (a tick takes <= ~70s)
        try {
          fs.unlinkSync(R.LOCK);
        } catch (e3) {
          return false;
        }
        continue;
      }
      return false;
    }
  }
  return false;
}

/** Persist an uncaught tick error so the next scheduled run can recover. */
function recordUnexpectedTick(exc, tb, quiet = false) {
  const error = { t: now(), type: exc.name || 'Error', message: String(exc.message ?? exc) };
  try {
    logEvent('tick_error', { error_type: error.type, error: error.message, traceback: tb.slice(-8000) });
  } catch (e) {
    // logging must not mask the original error
  }
  if (!quiet) console.error(`[ERROR] tick 异常：${error.type}: ${error.message}`);
  console.error(tb);
  const blocked = {
    kind: 'tick_exception',
    message: `tick 异常：${error.type}: ${error.message}（已记录，下一轮自动重试）`,
  };
  const prev = readJson(R.STATUS, {}) || {};
  const goals = readJson(R.GOALS, {}) || {};
  let st;
  let dec;
  let status;
  try {
    st = core.readState();
    [dec, status] = R.refreshDecisionView(st, goals);
  } catch (e) {
    st = { alive: false, active: {}, skills: {}, bank: {}, age_s: null, save_time: null };
    dec = {
      mode: 'error', message: blocked.message, goal: {},
      supplies: [], action: null, blocked, save_progress: {},
    };
    status = {
      goal: {}, target: goals.target ?? null, supplies: [],
      active: {}, save_progress: {},
    };
  }
  dec.mode = 'error';
  dec.message = blocked.message;
  dec.blocked = blocked;
  dec.action = null;
  Object.assign(status, {
    updated: now(), goals, mode: 'error',
    message: blocked.message, blocked,
    pending: null, last_error: error,
    last_result: prev.last_result ?? null, last_result_this_run: false,
    summary_file: R.SUMMARY_REL, history_file: R.HISTORY_REL,
  });
  try {
    writeJson(R.STATUS, status);
    fs.writeFileSync(R.SUMMARY, buildSummary(st, goals, dec, [], blocked, status.last_result), 'utf8');
    appendHistory(st, dec, [], blocked);
  } catch (e) {
    // best effort
  }
  return error;
}

function tick(dry = false, quiet = false) {
  if (!acquireLock()) {
    say('上一轮 tick 仍在运行，跳过本轮', quiet);
    return 0;
  }
  try {
    return R._tick(dry, quiet);
  } catch (exc) { // keep the scheduled runner alive and visible
    R.recordUnexpectedTick(exc, exc && exc.stack ? exc.stack : String(exc), quiet);
    return 1;
  } finally {
    try {
      fs.unlinkSync(R.LOCK);
    } catch (e) {
      // already gone
    }
  }
}

function _tick(dry = false, quiet = false) {
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  try {
    const repaired = selfRepair.preflight(uiMap);
    if ((repaired.detected || []).length || (repaired.repairs || []).length) {
      const list = (repaired.repairs || []).length ? repaired.repairs : (repaired.detected || [{}]);
      logEvent('auto_repair', {
        detected: (repaired.detected || []).length,
        repairs: (repaired.repairs || []).map(r => r.kind),
        detail: list[list.length - 1].detail,
      });
    }
  } catch (exc) {
    logEvent('auto_repair_error', { error_type: exc.name || 'Error', error: String(exc.message ?? exc) });
  }
  const goals = readJson(R.GOALS) || {};
  if (!hasGoal(goals)) {
    const st = core.readState();
    const dec = {
      mode: 'no_goals', message: '未设置目标技能（state/goals.json 缺少 target）',
      supplies: [], action: null, blocked: null, target: '',
    };
    try {
      fs.writeFileSync(R.SUMMARY, buildSummary(st, goals, dec, [], null, null), 'utf8');
      appendHistory(st, dec, [], null);
    } catch (e) {
      // best effort
    }
    say('未设置目标技能，跳过（state/goals.json 缺少 target）', quiet);
    return 0;
  }
  let st = core.readState();
  const injected = { target: null };
  const prepare = (state, force = false) => {
    const eff = planner.activeInjectTarget(state, goals, plans) || goals.target;
    if (force || eff !== injected.target) {
      gameDataDriver.injectDynamicTrain(uiMap, state, eff);
      injected.target = eff;
    }
    return eff;
  };

  prepare(st, true);
  const roundsLog = [];
  let lastResult = null;
  let blockedOverride = null;
  let lastError = null;
  let hadActionException = false;
  for (let round = 0; round < 3; round++) { // at most 3 actions per tick, each verified via save refresh
    const eff = prepare(st);
    const dec = planner.decide(st, goals, plans, uiMap, R.preferredMonster(eff));
    const act = dec.action;
    if (dec.mode !== 'idle_action' || !act) break;
    const name = act.playbook;
    const fail = readJson(R.FAIL, {}) || {};
    const sig = `${name}|${st.active.entity}|${st.active.action}`;
    if (fail.sig === sig && (fail.count || 0) >= 2) {
      blockedOverride = {
        kind: 'repeated_failure', playbook: name,
        message: `同一状态连续失败 2 次，暂停自动操作：${fail.reason}`,
      };
      break;
    }
    let ok;
    let detail;
    let st2;
    try {
      [ok, detail, st2] = R.runPlaybook(name, uiMap, st, quiet, dry);
    } catch (exc) {
      const tb = exc && exc.stack ? exc.stack : String(exc);
      detail = `执行异常 ${exc.name || 'Error'}: ${exc.message}`;
      lastError = {
        t: now(), type: exc.name || 'Error',
        message: String(exc.message ?? exc), playbook: name,
      };
      lastResult = {
        t: now(), playbook: name, why: act.why,
        ok: false, detail,
        error: exc.name || 'Error',
      };
      roundsLog.push(lastResult);
      logEvent('action_error', {
        playbook: name, why: act.why,
        error_type: exc.name || 'Error', error: String(exc.message ?? exc),
        traceback: tb.slice(-6000), dry,
      });
      say(`[ERROR] ${name} -> ${detail}`, quiet);
      console.error(tb);
      if (!dry) {
        try {
          R.recordFail(name, st.active, detail);
        } catch (e) {
          // best effort
        }
      }
      hadActionException = true;
      break;
    }
    lastResult = { t: now(), playbook: name, why: act.why, ok, detail };
    roundsLog.push(lastResult);
    logEvent('action', { playbook: name, why: act.why, ok, detail, dry });
    say((ok ? '[OK] ' : '[FAIL] ') + `${name} -> ${detail}`, quiet);
    if (!ok) {
      if (!dry) R.recordFail(name, st.active, detail);
      break;
    }
    if (dry) break;
    // success: clear fail state and continue evaluating with the fresh state
    if (fs.existsSync(R.FAIL)) fs.unlinkSync(R.FAIL);
    const same = isDeepStrictEqual(st2.active, st.active);
    st = st2;
    if (same && name !== 'equip_ammo') {
      break; // action already matched (idempotent ensure), no point looping
    }
  }

  let dec;
  let status;
  [dec, status] = R.refreshDecisionView(st, goals);
  if (blockedOverride) {
    dec.mode = 'blocked';
    dec.blocked = blockedOverride;
    dec.action = null;
    dec.message = blockedOverride.message;
    Object.assign(status, {
      mode: dec.mode, message: dec.message,
      blocked: dec.blocked, pending: null,
    });
  }
  const prev = readJson(R.STATUS, {}) || {};
  status.last_result = lastResult || prev.last_result || null;
  status.last_result_this_run = lastResult !== null;
  status.summary_file = R.SUMMARY_REL;
  status.history_file = R.HISTORY_REL;
  if (lastError) status.last_error = lastError;
  writeJson(R.STATUS, status);
  const blocked = status.blocked || null;
  try {
    fs.writeFileSync(R.SUMMARY,
      buildSummary(st, goals, dec, roundsLog, blocked, status.last_result), 'utf8');
    appendHistory(st, dec, roundsLog, blocked);
  } catch (e) {
    // best effort
  }
  if (!roundsLog.length) {
    logEvent('tick', {
      mode: dec.mode, message: dec.message,
      active: `${st.active.entity}/${st.active.action}`,
    });
  }
  return hadActionException ? 1 : 0;
}

// ------------------------------------------------------------------ commands

function goalRequirementHint() {
  console.log('练级目标不完整：必须明确「技能 + 目标等级」和「达标后的保底任务」。');
  console.log('请先向用户确认这两项，再执行，例如：');
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then playbook:cut_NormalLog');
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then supply:Ranged:arrows');
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:hunt_Feathers');
}

function cmdSetGoals(args) {
  const skills = args.skills || [];
  if (skills.length !== 1) {
    console.log(`每次只练一个技能：请只给 1 个技能名（收到 ${skills.length} 个：${skills.join(' ')}）。` +
      '要换目标就用 set-goals <新技能> 覆盖。');
    return 2;
  }
  const s = core.resolveSkill(skills[0]);
  if (!s) {
    console.log(`无法识别的技能：${skills[0]}（可用英文名如 Ranged/Smithing/Fletching，或中文名 远程/锻造/弓匠）`);
    return 2;
  }
  if (args.level === null || args.level === undefined || !args.then || !args.then.length) {
    goalRequirementHint();
    return 2;
  }
  if (args.level < 2 || args.level > planner.SKILL_LEVEL_CAP) {
    console.log(`目标等级必须在 2..${planner.SKILL_LEVEL_CAP}（游戏等级上限 ${planner.SKILL_LEVEL_CAP}）。`);
    return 2;
  }
  const st = core.readState();
  const [curLevel, curXp] = planner._skillOf(st, s);
  if (curLevel !== null && curLevel !== undefined && curLevel >= args.level) {
    console.log(`目标等级必须高于当前等级：${s} 现在已是 lv${curLevel}，练到 lv${args.level} 不是有效的练级要求。`);
    console.log('请提高目标等级，或与用户确认另一个技能/保底任务。');
    return 2;
  }
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  const plan = (plans.skills || {})[s];
  if (!plan) {
    console.log(`plans.json 里没有技能 ${s} 的方案，先按 references/plan-authoring.md 添加。`);
    return 2;
  }
  const [fb, err] = planner.buildFallback(args.then, st, plans, uiMap);
  if (err) {
    console.log(`保底任务不合法：${err}`);
    return 2;
  }
  const old = readJson(R.GOALS, {}) || {};
  const goals = {
    target: s, label: plan.label || core.SKILL_ZH[s] || s,
    target_level: args.level, start_level: curLevel ?? null, start_xp: curXp ?? null,
    created: now(), interrupt_unrelated: Boolean(args.interrupt),
    note: args.note || '', fallback: fb,
  };
  writeJson(R.GOALS, goals);
  if (fs.existsSync(R.FAIL)) fs.unlinkSync(R.FAIL);
  const fbText = planner.describeFallback(fb, plans, uiMap);
  logEvent('set_goals', {
    target: s, target_level: args.level, fallback: fbText,
    previous: old.target || old.targets || null,
    interrupt: goals.interrupt_unrelated,
  });
  console.log(`目标已写入：${s}（${goals.label}）lv${curLevel ?? '?'} → lv${args.level}（起点 XP ${curXp ?? '?'}）`);
  console.log(fbText);
  const sched = readJson(R.SCHED, {}) || {};
  if (sched.name) {
    console.log(`定时任务：Windows 计划任务 ${sched.name} 每 ` +
      `${sched.minutes ?? R.DEFAULT_SCHEDULER_MINUTES} 分钟自动 tick（${sched.command || ''}）`);
  } else {
    console.log('定时任务：尚未安装，运行 `node scripts/runner.js install-scheduler`（默认每分钟）。');
  }
  // dry decision preview (live, read-only)
  const st2 = core.readState();
  const eff = planner.activeInjectTarget(st2, goals, plans) || s;
  gameDataDriver.injectDynamicTrain(uiMap, st2, eff);
  const dec = planner.decide(st2, goals, plans, uiMap, R.preferredMonster(eff));
  console.log(`当前判定：[${dec.mode}] ${dec.message}`);
  for (const line of goalSummaryLines(dec.goal, '  ')) console.log(line);
  for (const sp of dec.supplies) {
    let extra = '';
    if (sp.kind === 'food') {
      extra = `  [食物槽 ${sp.food}，生料 ${sp.raw} ${sp.raw_have}/${sp.raw_min}]`;
    }
    console.log(`  - ${String(sp.id).padEnd(14)} ${sp.ok ? 'OK ' : '缺 '}  ` +
      `${sp.have}/${sp.need}${extra}`);
  }
  return 0;
}

function runSchtasks(...args) {
  const r = spawnSync('schtasks', args, {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  let out = ((r.stdout || '') + (r.stderr || '')).trim();
  if (r.error) out = out || String(r.error.message || r.error);
  return [r.status === null ? 1 : r.status, out];
}

/** Self-locating cmd wrapper with no machine-specific absolute paths. */
function buildSchedulerWrapper() {
  return [
    '@echo off',
    'setlocal',
    'for %%I in ("%~dp0..") do set "ROOT=%%~fI"',
    'cd /d "%ROOT%"',
    'set "NODE=node"',
    'if exist "%ROOT%\\node\\node.exe" set "NODE=%ROOT%\\node\\node.exe"',
    'if exist "%ROOT%\\tools\\node\\node.exe" set "NODE=%ROOT%\\tools\\node\\node.exe"',
    '"%NODE%" "%ROOT%\\scripts\\runner.js" tick --quiet >> "%ROOT%\\state\\tick.log" 2>&1',
    '',
  ].join('\r\n');
}

function buildHiddenLauncher() {
  return [
    'Option Explicit',
    'Dim fso, sh, root, cmd',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set sh = CreateObject("WScript.Shell")',
    'root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))',
    'cmd = "cmd.exe /d /s /c " & Chr(34) & Chr(34) & root & "\\scripts\\run_tick.cmd" & Chr(34) & Chr(34)',
    'sh.Run cmd, 0, False',
    '',
  ].join('\r\n');
}

function buildSchedulerCommand(vbsPath) {
  return `wscript.exe //B //Nologo "${vbsPath}"`;
}

/** Install/replace a Windows Task Scheduler task running `tick --quiet` every N minutes. */
function cmdInstallScheduler(args) {
  const rawMinutes = args && args.minutes !== undefined ? args.minutes : null;
  const minutes = (rawMinutes === null || rawMinutes === undefined)
    ? R.DEFAULT_SCHEDULER_MINUTES : parseInt(rawMinutes, 10);
  if (!(minutes >= 1)) {
    console.log('--minutes 至少为 1（Windows 单触发器的重复间隔最小为 1 分钟）');
    return 2;
  }
  const name = args.name;
  const cmdPath = path.join(R.HERE, 'run_tick.cmd');
  const vbsPath = path.join(R.HERE, 'run_tick_hidden.vbs');
  fs.writeFileSync(cmdPath, buildSchedulerWrapper(), 'ascii');
  fs.writeFileSync(vbsPath, buildHiddenLauncher(), 'ascii');
  const [code, out] = R._runSchtasks('/Create', '/TN', name, '/TR', buildSchedulerCommand(vbsPath),
    '/SC', 'MINUTE', '/MO', String(minutes), '/F');
  if (code !== 0) {
    console.log(`安装 Windows 计划任务失败（schtasks exit=${code}）：${out}`);
    return 1;
  }
  const info = {
    type: 'windows-schtasks', name, minutes,
    command: 'scripts/run_tick_hidden.vbs', wrapper: 'scripts/run_tick.cmd',
    node: 'node',
    log: 'state/tick.log', created: now(),
  };
  writeJson(R.SCHED, info);
  logEvent('install_scheduler', info);
  console.log(`已安装 Windows 计划任务：${name}（每 ${minutes} 分钟执行 ` +
    'scripts/run_tick_hidden.vbs，隐藏窗口）');
  console.log('  命令：node scripts/runner.js tick --quiet（输出追加到 state/tick.log）');
  console.log(`  每轮摘要：${R.SUMMARY_REL}（最新）+ ${R.HISTORY_REL}（历史）`);
  console.log(`  立即跑一次：schtasks /Run /TN ${name}`);
  return 0;
}

function cmdUninstallScheduler(args) {
  const sched = readJson(R.SCHED, {}) || {};
  const name = (args && args.name) || sched.name || R.DEFAULT_TASK;
  const [code, out] = R._runSchtasks('/Delete', '/TN', name, '/F');
  if (code !== 0 && !out.toLowerCase().includes('cannot find') && !out.includes('找不到')) {
    console.log(`删除 Windows 计划任务失败（exit=${code}）：${out}`);
    return 1;
  }
  if (fs.existsSync(R.SCHED)) fs.unlinkSync(R.SCHED);
  for (const fname of ['run_tick.cmd', 'run_tick_hidden.vbs']) {
    const p = path.join(R.HERE, fname);
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch (e) {
        // best effort
      }
    }
  }
  logEvent('uninstall_scheduler', { name });
  console.log(`已删除 Windows 计划任务：${name}（状态文件与摘要保留）`);
  return 0;
}

function decisionNow(st, goals, plans, uiMap) {
  const eff = planner.activeInjectTarget(st, goals, plans) || goals.target;
  gameDataDriver.injectDynamicTrain(uiMap, st, eff);
  return planner.decide(st, goals, plans, uiMap, R.preferredMonster(eff));
}

function printStatus(data = null) {
  if (data === null || data === undefined) data = readJson(R.STATUS, {}) || {};
  const st = core.readState();
  const plans = planner.loadPlans();
  const goals = readJson(R.GOALS) || {};
  const uiMap = planner.loadUiMap();
  const dec = decisionNow(st, goals, plans, uiMap);
  console.log(`时间       : ${now()}   （存档 ${st.save_time}，${st.age_s}s 前，` +
    `${st.alive ? '游戏在跑' : '游戏离线/暂停'}）`);
  for (const line of goalSummaryLines(dec.goal, '')) console.log(line);
  const spLine = saveProgressLine(dec, '');
  if (spLine) console.log(spLine);
  console.log(`当前动作   : ${(st.active || {}).entity || '-'} / ${(st.active || {}).action || '空闲'}`);
  const food = st.food || {};
  if (food.default) {
    const bank = st.bank || {};
    const lo = food.loadouts || {};
    const loText = Object.keys(lo).length
      ? '  各配装指定：' + Object.entries(lo).map(([k, v]) => `${k}→${v}`).join('，')
      : '';
    console.log(`战斗食物   : ${food.default}（银行 ${bank[food.default] ?? 0}）${loText}`);
  }
  console.log(`弹药       : ${ammoBrief(st)}` +
    `${dec.ammo ? `  阈值 ${dec.ammo.min}` : ''}`);
  console.log(`判定       : [${dec.mode}] ${dec.message}`);
  if ((dec.supplies || []).length) {
    console.log('补给水位   :');
    for (const s of dec.supplies) {
      let extra = '';
      if (s.kind === 'food') {
        extra = `  [食物槽 ${s.food}，生料 ${s.raw} ${s.raw_have}/${s.raw_min}]`;
      }
      console.log(`   ${s.ok ? '✔' : '✘'} ${String(s.label).padEnd(15)} ` +
        `${String(s.have).padStart(6)} / ${String(s.need).padEnd(6)}${extra}  (${s.target})`);
    }
  }
  if (dec.action) console.log(`下一动作   : ${dec.action.playbook} — ${dec.action.why}`);
  if (dec.blocked) console.log(`阻塞       : ${dec.blocked.message}`);
  const sched = readJson(R.SCHED, {}) || {};
  if (sched.name) {
    console.log(`定时任务   : Windows 计划任务 ${sched.name}（每 ` +
      `${sched.minutes ?? R.DEFAULT_SCHEDULER_MINUTES} 分钟）→ 摘要 ${R.SUMMARY_REL}`);
  } else {
    console.log('定时任务   : 未安装（node scripts/runner.js install-scheduler）');
  }
  const lr = (data || {}).last_result;
  if (lr) {
    console.log(`上次操作   : ${lr.t} ${lr.ok ? '[OK]' : '[FAIL]'} ${lr.playbook} -> ${lr.detail}`);
  }
  const fail = readJson(R.FAIL);
  if (fail) console.log(`失败计数   : ${fail.playbook} x${fail.count} @ ${fail.t}`);
  const repair = readJson(path.join(R.STATE, 'auto_repair.json'), {}) || {};
  const lastRepair = repair.last_repair;
  if (lastRepair) {
    console.log(`自动修复   : ${lastRepair.t} ${lastRepair.kind} -> ${lastRepair.detail}`);
  }
}

function cmdTick(args) {
  return tick(Boolean(args.dry_run), Boolean(args.quiet));
}

/** Run the scheduled preflight once without touching the game. */
function cmdRepair(args) {
  const uiMap = planner.loadUiMap();
  const result = selfRepair.preflight(uiMap);
  const repairs = result.repairs || [];
  const detected = result.detected || [];
  for (const item of repairs) logEvent('auto_repair', item);
  console.log(`自动修复预检：发现异常记录 ${detected.length} 条，完成修复 ${repairs.length} 项`);
  for (const item of repairs) {
    console.log(`  [已处理] ${item.kind}：${item.detail}`);
  }
  for (const item of detected) {
    if (!item.ok) console.log(`  [需关注] ${item.kind}：${item.error || item.detail}`);
  }
  const run = ((result.state || {}).last_run) || {};
  if (run.error) {
    console.log(`  [预检异常] ${run.error}`);
    return 1;
  }
  return 0;
}

function cmdStatus(args) {
  if (args.json) {
    const st = core.readState();
    const goals = readJson(R.GOALS) || {};
    const plans = planner.loadPlans();
    const uiMap = planner.loadUiMap();
    const dec = decisionNow(st, goals, plans, uiMap);
    const goal = dec.goal || {};
    const out = {
      updated: now(), goals, target: dec.target ?? null,
      target_level: goal.target_level ?? null,
      target_progress: goal.percent ?? null,
      goal, save_progress: dec.save_progress ?? null,
      mode: dec.mode, message: dec.message,
      active: st.active, supplies: dec.supplies,
      ammo: dec.ammo ?? null,
      action: dec.action ?? null, blocked: dec.blocked ?? null,
      status_file: readJson(R.STATUS, {}) || {}, fail: readJson(R.FAIL),
      auto_repair: selfRepair.loadState(),
      scheduler: readJson(R.SCHED, {}) || {},
      summary_file: R.SUMMARY_REL, history_file: R.HISTORY_REL,
    };
    console.log(JSON.stringify(out, null, 1));
    return 0;
  }
  printStatus();
  return 0;
}

function cmdClearGoals(args) {
  const sched = readJson(R.SCHED, {}) || {};
  for (const p of [R.GOALS, R.STATUS, R.FAIL]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  logEvent('clear_goals');
  console.log('已清除目标与状态（之后 tick 会直接退出，不再操作游戏）');
  if (sched.name) {
    console.log(`Windows 计划任务仍在：${sched.name}（每 ` +
      `${sched.minutes ?? R.DEFAULT_SCHEDULER_MINUTES} 分钟空跑一次，只写“未设置目标”摘要）。` +
      '要彻底停止：node scripts/runner.js uninstall-scheduler');
  }
  // refresh summary with the "no goals" snapshot right away
  tick(false, true);
  return 0;
}

function cmdPlay(args) {
  const uiMap = planner.loadUiMap();
  selfRepair.ensureNonVisualEquip(uiMap);
  const st = core.readState();
  gameDataDriver.injectDynamicTrain(uiMap, st);
  const [ok, detail] = R.runPlaybook(args.playbook, uiMap, st, false, Boolean(args.dry_run));
  console.log((ok ? '[OK] ' : '[FAIL] ') + detail);
  return ok ? 0 : 1;
}

function cmdShot(args) {
  const img = winio.printWindow();
  if (!img) {
    console.log('Melvor2 窗口未找到');
    return 1;
  }
  const out = args.out || path.join(R.STATE, 'shot.png');
  img.save(out);
  console.log('saved', out, img.size);
  return 0;
}

// ------------------------------------------------------------------ CLI parsing

function parseIntStrict(v) {
  if (!/^\s*[+-]?\d+\s*$/.test(String(v))) return null;
  return parseInt(v, 10);
}

function printHelp() {
  console.log('usage: node scripts/runner.js <command> [options]');
  console.log('commands: set-goals | install-scheduler | uninstall-scheduler | tick | repair | ' +
    'status | clear-goals | play | shot');
}

function main(argv = process.argv.slice(2)) {
  if (!argv.length) {
    printHelp();
    return 1;
  }
  const cmd = argv[0];
  const rest = argv.slice(1);
  try {
    if (cmd === 'set-goals') {
      const skills = [];
      let level = null;
      let thens = [];
      let interrupt = false;
      let note = '';
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--to' || a === '--level') {
          level = parseIntStrict(rest[++i]);
          if (level === null) {
            console.log('参数错误：--to 需要整数等级');
            return 2;
          }
        } else if (a.startsWith('--to=') || a.startsWith('--level=')) {
          level = parseIntStrict(a.slice(a.indexOf('=') + 1));
          if (level === null) {
            console.log('参数错误：--to 需要整数等级');
            return 2;
          }
        } else if (a === '--then') {
          if (i + 1 >= rest.length) {
            console.log('参数错误：--then 需要值');
            return 2;
          }
          thens.push(rest[++i]);
        } else if (a.startsWith('--then=')) {
          thens.push(a.slice('--then='.length));
        } else if (a === '--interrupt') {
          interrupt = true;
        } else if (a === '--note') {
          note = rest[++i] ?? '';
        } else if (a.startsWith('--note=')) {
          note = a.slice('--note='.length);
        } else if (a.startsWith('-')) {
          console.log(`未知参数：${a}`);
          return 2;
        } else {
          skills.push(a);
        }
      }
      return cmdSetGoals({ skills, level, then: thens.length ? thens : null, interrupt, note });
    }
    if (cmd === 'install-scheduler') {
      let minutes = R.DEFAULT_SCHEDULER_MINUTES;
      let name = R.DEFAULT_TASK;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--minutes') {
          minutes = parseIntStrict(rest[++i]);
          if (minutes === null) {
            console.log('参数错误：--minutes 需要整数');
            return 2;
          }
        } else if (a.startsWith('--minutes=')) {
          minutes = parseIntStrict(a.slice('--minutes='.length));
          if (minutes === null) {
            console.log('参数错误：--minutes 需要整数');
            return 2;
          }
        } else if (a === '--name') {
          name = rest[++i] ?? '';
        } else if (a.startsWith('--name=')) {
          name = a.slice('--name='.length);
        } else {
          console.log(`未知参数：${a}`);
          return 2;
        }
      }
      return cmdInstallScheduler({ minutes, name });
    }
    if (cmd === 'uninstall-scheduler') {
      let name = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--name') name = rest[++i] ?? '';
        else if (a.startsWith('--name=')) name = a.slice('--name='.length);
        else {
          console.log(`未知参数：${a}`);
          return 2;
        }
      }
      return cmdUninstallScheduler({ name });
    }
    if (cmd === 'tick') {
      const dryRun = rest.includes('--dry-run');
      const quiet = rest.includes('--quiet');
      const unknown = rest.find(a => a !== '--dry-run' && a !== '--quiet');
      if (unknown) {
        console.log(`未知参数：${unknown}`);
        return 2;
      }
      return cmdTick({ dry_run: dryRun, quiet });
    }
    if (cmd === 'repair') {
      if (rest.length) {
        console.log(`未知参数：${rest[0]}`);
        return 2;
      }
      return cmdRepair({});
    }
    if (cmd === 'status') {
      const unknown = rest.find(a => a !== '--json');
      if (unknown) {
        console.log(`未知参数：${unknown}`);
        return 2;
      }
      return cmdStatus({ json: rest.includes('--json') });
    }
    if (cmd === 'clear-goals') {
      if (rest.length) {
        console.log(`未知参数：${rest[0]}`);
        return 2;
      }
      return cmdClearGoals({});
    }
    if (cmd === 'play') {
      let playbook = null;
      let dryRun = false;
      for (const a of rest) {
        if (a === '--dry-run') dryRun = true;
        else if (a.startsWith('-')) {
          console.log(`未知参数：${a}`);
          return 2;
        } else if (playbook === null) playbook = a;
        else {
          console.log(`未知参数：${a}`);
          return 2;
        }
      }
      if (!playbook) {
        console.log('用法：node scripts/runner.js play <playbook> [--dry-run]');
        return 2;
      }
      return cmdPlay({ playbook, dry_run: dryRun });
    }
    if (cmd === 'shot') {
      return cmdShot({ out: rest[0] || null });
    }
    console.log(`未知命令：${cmd}`);
    printHelp();
    return 2;
  } catch (e) {
    console.error(`[ERROR] ${e && e.stack ? e.stack : e}`);
    return 1;
  }
}

Object.assign(R, {
  now, logEvent, say, saveMtime, waitForNewSave, ammoOf, verify, runPlaybook,
  recordFail, hasGoal, goalSummaryLines, saveProgressLine, foodBrief, ammoBrief,
  buildSummary, appendHistory, preferredMonster, refreshDecisionView, acquireLock,
  recordUnexpectedTick, tick, _tick,
  goalRequirementHint, cmdSetGoals, runSchtasks, _runSchtasks: runSchtasks,
  buildSchedulerWrapper, buildHiddenLauncher, buildSchedulerCommand,
  cmdInstallScheduler, cmdUninstallScheduler, decisionNow, printStatus,
  cmdTick, cmdRepair, cmdStatus, cmdClearGoals, cmdPlay, cmdShot, main,
  readJson, writeJson,
});

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
