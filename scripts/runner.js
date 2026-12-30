'use strict';
/**
 * Melvor Idle 2 auto-attendant CLI. Node.js port of scripts/runner.py.
 *
 * One goal = exactly one target skill. The resident every-minute schedule is
 * owned by the TUI process through scripts/scheduler.js (built-in timers, no
 * Windows Task Scheduler; closing the TUI stops future ticks). Each tick writes a human-readable summary
 * to .runtime/summary.md and appends one line to .runtime/history.md.
 *
 * Commands (run with Node.js LTS, `npm ci` installed):
 *   set-goals <skill> [--to N] [--then FALLBACK]... [--interrupt] [--note TEXT]
 *   set-goals --kill <Monster>:<count> [--then FALLBACK]...   (or kill:<Skill>:<Monster>:<count>)
 *   set-goals --produce <Skill>:<item>:<count> [--then FALLBACK]...
 *   tick [--dry-run] [--quiet]                      one watcher iteration (+ summary file)
 *   repair                                          scan recent error logs and apply safe self-repairs
 *   status [--json]                                 human/agent readable current situation
 *   clear-goals                                     stop acting (tick exits when no target)
 *   play <playbook> [--dry-run]                     execute one UI playbook directly
 *   loadout <name> [--dry-run]                      switch a full loadout (OCR-matched name)
 *   shot [out.png]                                  save a window screenshot (lock-screen safe)
 */
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { nowStr, readJson, writeJson, sleepSync } = require('./util');
const core = require('./core');
const planner = require('./planner');
const winio = require('./winio');
const gameDataDriver = require('./game_data_driver');
const skillPlaybooks = require('./skill_playbook_driver');
const weaponTypes = require('./weapon_types');
const uiOcr = require('./ui_ocr');
const selfRepair = require('./self_repair');
const uiTemplates = require('./ui_templates');

const R = module.exports = {};

R.HERE = __dirname;
R.ROOT = path.dirname(R.HERE);
R.STATE = path.join(R.ROOT, '.runtime');
fs.mkdirSync(R.STATE, { recursive: true });
R.GOALS = path.join(R.STATE, 'goals.json');
R.STATUS = path.join(R.STATE, 'status.json');
R.FAIL = path.join(R.STATE, 'fail.json');
R.LOG = path.join(R.STATE, 'log.jsonl');
R.SUMMARY = path.join(R.STATE, 'summary.md');
R.HISTORY = path.join(R.STATE, 'history.md');
R.LOCK = path.join(R.STATE, 'tick.lock');
R.SUMMARY_REL = '.runtime/summary.md';
R.HISTORY_REL = '.runtime/history.md';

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
    const bEq = (((before || {}).equipment || {}).Equipment) || {};
    const aEq = (((after || {}).equipment || {}).Equipment) || {};
    for (const slot of new Set([...Object.keys(bEq), ...Object.keys(aEq)])) {
      if (slot === 'Ammo') continue;
      if ((bEq[slot] ?? null) !== (aEq[slot] ?? null)) {
        return [false, `非消耗装备发生变化：${slot} ${bEq[slot] || '空'} → ${aEq[slot] || '空'}`];
      }
    }
    const expected = pb.expect_item || pb.expect_ammo_item || null;
    if (!expected) {
      return [false, '装弹校验缺少预期物品 ID（expect_item），拒绝按“任意弹药”判定成功'];
    }
    if (aItem !== expected) {
      return [false, `装弹物品不符：期望 ${expected}，实际 ${aItem || '空'} ×${aCnt}`];
    }
    const base = bItem === expected ? bCnt : 0;
    if (aCnt > base) {
      return [true, `弹药已装入：${expected} ×${base} → ×${aCnt}`];
    }
    return [false, `弹药未增加（期望 ${expected}；当前 ${aItem || '空'} ×${aCnt}，之前 ${bItem || '空'} ×${bCnt}）`];
  }
  if (pb.expect_skill_xp) {
    const sk = String(pb.expect_skill_xp);
    const beforeXp = Number((((before || {}).skills || {})[sk] || {}).xp);
    const afterXp = Number((((after || {}).skills || {})[sk] || {}).xp);
    const gain = afterXp - beforeXp;
    if (Number.isFinite(gain) && gain > 0) {
      return [true, `${sk} XP +${gain}（${beforeXp} → ${afterXp}）`];
    }
    return [false, `${sk} XP 未增加（${Number.isFinite(beforeXp) ? beforeXp : '?'} → ` +
      `${Number.isFinite(afterXp) ? afterXp : '?'}）`];
  }
  if (pb.expect_food) {
    const got = core.selectedFood(after, pb.expect_food_skill || null);
    if (got === pb.expect_food) {
      return [true, `已切换食物槽：${got}`];
    }
    return [false, `食物槽未切换：期望 ${pb.expect_food}，实际 ${got || '空'}`];
  }
  if (pb.expect_weapon_kind) {
    const weapon = String(((((after || {}).equipment || {}).Equipment || {}).Weapon) || '');
    const kind = String(pb.expect_weapon_kind);
    const type = weaponTypes.weaponTypeOf(weapon);
    const ok = kind === 'magic' ? weaponTypes.isMagicWeapon(weapon)
      : kind === 'melee' ? weaponTypes.isMeleeWeapon(weapon)
        : kind === 'ranged' ? weaponTypes.isRangedWeapon(weapon)
          : false;
    if (!ok) {
      return [false, `配装切换未生效：期望 ${kind} 武器，当前 ${weapon || '空'}（类型 ${type || '未知'}）`];
    }
    return [true, `已切换到 ${pb.expect_loadout || kind} 配装（武器 ${weapon}，类型 ${type}）`];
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
  return [false, `动作名不符：期望关键词 ${match.join('/')}，实际 ${aEnt} / ${aAct}`];
}

/** Strict enough to label an observation: entity AND an expected action match. */
function actionVerified(pb, after) {
  if (!pb || pb.expect_idle || !pb.expect_entity || !Array.isArray(pb.match) ||
      !pb.match.length) return false;
  const a = (after || {}).active || {};
  return a.entity === pb.expect_entity &&
    pb.match.some(m => String(a.action || '').toLowerCase().includes(String(m).toLowerCase()));
}

/**
 * Record a pre-click observation only when the post-click save strictly
 * matched the expected action. The returned record (if any) is not used for
 * decisions; target selection remains independent of this cache.
 */
function maybeRecordUiTemplate(pb, after, pre, ok, options = {}) {
  if (!ok || !pb || !pb.ui_template || !pre || !pre.image ||
      !actionVerified(pb, after)) return null;
  const root = options.root || path.join(R.STATE, 'ui_templates');
  return uiTemplates.record({
    skill: pb.ui_template.skill,
    action: pb.ui_template.action,
    image: pre.image,
    region: pre.region,
    anchor: pre.anchor,
    source: {
      skill: pb.ui_template.skill,
      action: pb.ui_template.action,
    },
    root,
    confidence: 1,
  });
}

function lastClickIndex(steps) {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i] && steps[i].op === 'click' && Array.isArray(steps[i].xy)) return i;
  }
  return -1;
}

const DEATH_OCR_REGION = [650, 340, 650, 220];
const REVIVE_BUTTON_XY = [1052, 682];

/**
 * The game's death overlay blocks every click while the save still looks
 * idle/online. Detect its title via OCR and click Respawn so the scheduled
 * guard can continue with its existing goal instead of retrying forever.
 */
function recoverDeathModal(dry = false, quiet = false) {
  let hit = null;
  try {
    hit = uiOcr.findText('你阵亡了', DEATH_OCR_REGION, { scale: 3 });
  } catch (e) {
    return false;
  }
  if (!hit || !hit.ok) return false;
  if (dry) {
    say('[dry-run] 检测到阵亡弹窗，将点击重生', quiet);
    return true;
  }
  winio.runSteps([{
    op: 'click', xy: REVIVE_BUTTON_XY.slice(), wait: 1.2,
  }], quiet ? null : console.log);
  logEvent('revive', { reason: '检测到阵亡弹窗，点击重生', xy: REVIVE_BUTTON_XY });
  say('[OK] revive -> 已点击重生，继续当前目标', quiet);
  return true;
}

function runStepsDynamic(steps, log = null) {
  const ocrOptions = (step) => ({
    scale: step.scale || 3,
    prefix: Boolean(step.prefix),
    contains: Boolean(step.contains),
  });
  for (const step of steps) {
    if (step && step.op === 'ocr_click_any') {
      const texts = Array.isArray(step.texts) ? step.texts : [];
      let hit = null;
      let matched = null;
      for (const text of texts) {
        const found = uiOcr.findText(text, step.region, ocrOptions(step));
        if (found && found.ok) {
          hit = found;
          matched = text;
          break;
        }
      }
      if (!hit) {
        throw new Error(`OCR 动态定位失败（任一可见：${texts.join(' / ')}）`);
      }
      if (log) console.log(`  OCR 定位「${matched}」@ [${hit.x}, ${hit.y}]`);
      winio.runSteps([{ op: 'click', xy: [hit.x, hit.y], wait: step.wait }], log);
    } else if (step && step.op === 'ocr_scroll_click') {
      const texts = Array.isArray(step.texts) ? step.texts : [];
      const scroll = Array.isArray(step.scroll_xy) ? step.scroll_xy : null;
      if (!scroll) throw new Error('ocr_scroll_click 缺少 scroll_xy');
      let hit = null;
      let matched = null;
      const maxScrolls = Math.max(0, Math.trunc(Number(step.max_scrolls ?? 0) || 0));
      for (let attempt = 0; attempt <= maxScrolls && !hit; attempt++) {
        if (attempt > 0) {
          winio.runSteps([
            { op: 'move', xy: scroll, wait: 0.05 },
            {
              op: 'wheel', xy: scroll,
              notches: -Math.abs(Number(step.scroll_notches) || 6),
              gap: 0.08, wait: step.scroll_wait ?? 0.5,
            },
          ], log);
        }
        for (const text of texts) {
          const found = uiOcr.findText(text, step.region, ocrOptions(step));
          if (found && found.ok) {
            hit = found;
            matched = text;
            break;
          }
        }
      }
      if (!hit) {
        // Leave the modal closed so the next tick can retry instead of
        // guessing a target or trapping every later click behind the popup.
        if (Array.isArray(step.fail_close_xy)) {
          winio.runSteps([{
            op: 'click', xy: step.fail_close_xy.slice(0, 2), wait: 0.4,
          }], log);
        }
        throw new Error(`OCR 滚动定位失败（${texts.join(' / ')}）`);
      }
      const clickX = Number.isFinite(Number(step.click_x)) ? Number(step.click_x) : hit.x;
      const clickY = Math.round(hit.y + (Number(step.click_y_offset) || 0));
      if (log) {
        console.log(`  OCR 定位「${matched}」@ [${hit.x}, ${hit.y}]，点击 [${clickX}, ${clickY}]`);
      }
      winio.runSteps([{ op: 'click', xy: [clickX, clickY], wait: step.wait ?? 0.4 }], log);
    } else if (step && step.op === 'ocr_click') {
      let hit = uiOcr.findText(step.text, step.region, ocrOptions(step));
      if ((!hit || !hit.ok) && Array.isArray(step.open_xy)) {
        winio.runSteps([{
          op: 'click', xy: step.open_xy, wait: step.open_wait ?? 0.8,
        }], log);
        hit = uiOcr.findText(step.text, step.region, ocrOptions(step));
      }
      if (!hit || !hit.ok) {
        throw new Error(`OCR 动态定位失败（${step.text}）：${hit ? hit.error : '未知错误'}`);
      }
      if (log) console.log(`  OCR 定位「${step.text}」@ [${hit.x}, ${hit.y}]`);
      winio.runSteps([{ op: 'click', xy: [hit.x, hit.y], wait: step.wait }], log);
    } else {
      winio.runSteps([step], log);
    }
  }
}

/**
 * Execute steps up to the action click, try the runtime template cache on the
 * pre-click frame, then click either the matched anchor or the reviewed
 * fallback. The pre-click frame is returned so a later save match can be
 * recorded.
 */
function executeWithTemplate(pb, quiet = false) {
  const log = quiet ? null : console.log;
  const steps = pb.steps;
  const ui = pb.ui_template;
  if (!ui || !ui.observe || !Array.isArray(ui.observe.region)) {
    runStepsDynamic(steps, log);
    return { image: null, region: null, anchor: null };
  }
  const clickIndex = lastClickIndex(steps);
  if (clickIndex < 0) {
    winio.runSteps(steps, log);
    return { image: null, region: null, anchor: null };
  }
  if (clickIndex > 0) winio.runSteps(steps.slice(0, clickIndex), log);
  const fallbackAnchor = steps[clickIndex].xy.slice(0, 2);
  const fallbackRegion = ui.observe.region.slice(0, 4);
  let image = null;
  try { image = winio.printWindow(); } catch (e) { image = null; }
  let anchor = fallbackAnchor.slice();
  let region = fallbackRegion.slice();
  if (image) {
    let found = null;
    try {
      found = uiTemplates.locate(image, ui.skill, ui.action, {
        root: path.join(R.STATE, 'ui_templates'),
        fallback_anchor: fallbackAnchor,
        fallback_region: fallbackRegion,
        search_margin: ui.observe.search_margin,
        min_score: ui.observe.min_score,
      });
    } catch (e) {
      found = null;
    }
    if (found && found.hit) {
      anchor = found.xy.slice(0, 2);
      if (Array.isArray(found.region)) region = found.region.slice(0, 4);
      if (!quiet) {
        console.log(`  UI模板命中 ${ui.skill}/${ui.action}（score=${found.score}，` +
          `偏移=${JSON.stringify(found.offset || [0, 0])}）`);
      }
    } else if (!quiet) {
      console.log(`  UI模板未命中 ${ui.skill}/${ui.action}（${found ? found.reason : 'unknown'}），` +
        '使用校准坐标并在成功后采样');
    }
  }
  const rest = steps.slice(clickIndex).map((step, i) => {
    if (i !== 0) return step;
    return { ...step, xy: anchor.slice() };
  });
  winio.runSteps(rest, log);
  return { image, region, anchor };
}

/**
 * Execute + verify one playbook. Returns [ok, detail, afterState].
 * Verification is save-driven: wait for autosaves newer than the click; a save
 * written in the first ~0.8s after the clicks may still carry the pre-click
 * state, so a failing check on such an early save keeps waiting.
 */
function runPlaybook(name, uiMap, st, quiet = false, dry = false, request = null) {
  let pb;
  try {
    pb = skillPlaybooks.resolve(uiMap, name, request || {}, st);
  } catch (e) {
    return [false, `playbook 解析失败：${e.message || e}`, st];
  }
  if (dry) return [true, `[dry-run] 将执行 ${name}（${pb.label || ''}）：${JSON.stringify(pb.steps)}`, st];
  const before = st;
  let mtime = saveMtime(st.save);
  say(`执行 ${name}（${pb.label || ''}）…`, quiet);
  const observed = executeWithTemplate(pb, quiet);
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
    if (ok) {
      try {
        const recorded = maybeRecordUiTemplate(pb, st2, observed, true);
        if (recorded && !quiet) {
          console.log(`  UI模板已采样 ${pb.ui_template.skill}/${pb.ui_template.action}` +
            `${recorded.added ? '（新样本）' : '（重复样本已合并）'}，共 ${recorded.count} 个样本`);
        }
      } catch (e) {
        console.error('[WARN] UI模板采样失败：%s', e && e.message ? e.message : e);
      }
      return [true, detail, st2];
    }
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
    out.push(prefix + '已完成     : ' + completed.map(c => {
      if (c.kind === 'kill') return `${c.label || `击杀 ${c.monster}`}（已击杀 ${c.kills ?? '?'}）`;
      if (c.kind === 'produce') return `${c.label || `制作 ${c.item}`}（库存 ${c.have ?? '?'}）`;
      return `${c.label || c.target} lv${c.level}/${c.target_level}`;
    }).join('；'));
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
  } else if (stage === 'kill') {
    const title = goal.is_fallback ? '保底目标' : '目标';
    const pct = goal.percent !== null && goal.percent !== undefined
      ? `（${Number(goal.percent).toFixed(2)}%）` : '';
    out.push(`${prefix}${title}   : ${goal.label || `击杀 ${goal.monster}`}（${goal.target}）` +
      `${goal.is_fallback ? ' [保底阶段]' : ''}`);
    out.push(`${prefix}目标进度   : 击杀 ${goal.progress ?? 0}/${goal.count ?? 0}${pct}` +
      `（累计 ${goal.kills ?? '?'}，起点 ${goal.start_count ?? '?'}）`);
    if (goal.fallback) out.push(prefix + goal.fallback);
  } else if (stage === 'produce') {
    const title = goal.is_fallback ? '保底目标' : '目标';
    const pct = goal.percent !== null && goal.percent !== undefined
      ? `（${Number(goal.percent).toFixed(2)}%）` : '';
    out.push(`${prefix}${title}   : ${goal.label || `制作 ${goal.item}`}（${goal.target}）` +
      `${goal.is_fallback ? ' [保底阶段]' : ''}`);
    out.push(`${prefix}目标进度   : 制作 ${goal.progress ?? 0}/${goal.count ?? 0}${pct}` +
      `（库存 ${goal.have ?? '?'}，起点 ${goal.start_count ?? '?'}）`);
    if (goal.fallback) out.push(prefix + goal.fallback);
  } else if (stage === 'done') {
    out.push(`${prefix}目标       : 已全部完成（当前无待执行阶段，值守待命）`);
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

function foodBrief(st, skill = null) {
  const food = core.selectedFood(st, skill);
  if (!food) return '';
  return `${food}（银行 ${(st.bank || {})[food] ?? 0}）`;
}

function ammoBrief(st) {
  const [item, cnt] = ammoOf(st);
  const bank = item ? (st.bank || {})[item] || 0 : 0;
  if (item) return `箭袋 ${item} ×${cnt}（银行同款 ${bank}）`;
  return '箭袋空';
}

/** Human-readable snapshot for .runtime/summary.md (overwritten every tick). */
function buildSummary(st, goals, dec, actions, blocked, lastResult) {
  const act = st.active || {};
  const lines = ['# Melvor Idle guard 模式摘要', ''];
  lines.push(`- 生成时间   : ${now()}`);
  lines.push(...goalSummaryLines(dec.goal));
  const spLine = saveProgressLine(dec);
  if (spLine) lines.push(spLine);
  lines.push(`- 游戏       : ${st.alive ? '在跑' : '离线/暂停'}（存档 ${st.save_time}，${st.age_s}s 前）`);
  lines.push(`- 当前动作   : ${act.entity || '-'} / ${act.action || '空闲'}`);
  const fb = foodBrief(st, dec.target);
  if (fb) lines.push(`- 战斗食物   : ${fb}`);
  lines.push(`- 弹药       : ${ammoBrief(st)}`);
  lines.push(`- 判定       : [${dec.mode}] ${dec.message}`);
  if ((dec.supplies || []).length) {
    lines.push('');
    lines.push('## 补给水位');
    for (const s of dec.supplies) {
      let extra = '';
      if (s.kind === 'food') {
        extra = `（生料 ${s.raw} ${s.raw_have}/${s.raw_min}` +
          `${s.auto_selected ? `，自动选食 ${s.food} +${s.healing}HP` : ''}）`;
      }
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

/** One compact line per tick in .runtime/history.md (keeps the latest ~500). */
function appendHistory(st, dec, actions, blocked) {
  try {
    if (!fs.existsSync(R.HISTORY)) {
      fs.writeFileSync(R.HISTORY,
        '# Melvor Idle guard 模式历史（按需执行，最新在下）\n\n', 'utf8');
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

/** Best monster computed from official game data (.runtime/recommendation.json). */
function preferredMonster(target = null) {
  const rec = readJson(path.join(R.STATE, 'recommendation.json')) || {};
  if (target && rec.target !== target) return null;
  return rec.best ?? null;
}

/** Final read-only decision after the actions so summary/status are current. */
function refreshDecisionView(st, goals) {
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  const inj = planner.activeInjectOptions(st, goals, plans);
  const eff = inj.target || goals.target;
  gameDataDriver.injectDynamicTrain(uiMap, st, eff, R.STATE, { monster_ids: inj.monster_ids });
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
      mode: 'no_goals', message: '未设置目标技能（.runtime/goals.json 缺少 target）',
      supplies: [], action: null, blocked: null, target: '',
    };
    try {
      fs.writeFileSync(R.SUMMARY, buildSummary(st, goals, dec, [], null, null), 'utf8');
      appendHistory(st, dec, [], null);
    } catch (e) {
      // best effort
    }
    say('未设置目标技能，跳过（.runtime/goals.json 缺少 target）', quiet);
    return 0;
  }
  let st = core.readState();
  // Intermediate kill/produce stages store start_count:null until they become
  // active; freeze the baseline on the first tick that reaches the stage.
  if (planner.anchorGoalSnapshots(goals, st, plans)) writeJson(R.GOALS, goals);
  const injected = { target: null };
  const prepare = (state, force = false) => {
    const inj = planner.activeInjectOptions(state, goals, plans);
    const eff = inj.target || goals.target;
    const kill = (inj.monster_ids || []).length > 0;
    const key = eff + '|' + (inj.monster_ids || []).join(',');
    if (force || kill || key !== injected.target) {
      gameDataDriver.injectDynamicTrain(uiMap, state, eff, R.STATE, { monster_ids: inj.monster_ids });
      injected.target = key;
    }
    return eff;
  };

  prepare(st, true);
  const roundsLog = [];
  let lastResult = null;
  let lastError = null;
  let hadActionException = false;
  if (!((st.active || {}).action)) {
    try {
      if (R.recoverDeathModal(dry, quiet)) {
        lastResult = {
          t: now(), playbook: 'revive', why: '检测到阵亡弹窗，恢复当前目标',
          ok: !dry, detail: dry ? '[dry-run] 将点击重生' : '已点击重生，继续当前目标',
        };
        roundsLog.push(lastResult);
      }
    } catch (e) {
      logEvent('revive_error', {
        error_type: e.name || 'Error', error: String(e.message ?? e),
      });
    }
  }
  for (let round = 0; round < 3; round++) { // at most 3 actions per tick, each verified via save refresh
    const eff = prepare(st);
    const dec = planner.decide(st, goals, plans, uiMap, R.preferredMonster(eff));
    const act = dec.action;
    if (dec.mode !== 'idle_action' || !act) break;
    const name = act.playbook;
    let ok;
    let detail;
    let st2;
    try {
      [ok, detail, st2] = R.runPlaybook(name, uiMap, st, quiet, dry, act);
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
    if (same && name !== 'ranged' && name !== 'equip_ammo' && name !== 'food_select' &&
        !String(name).startsWith('loadout:')) {
      break; // action already matched (idempotent ensure), no point looping
    }
  }

  let dec;
  let status;
  [dec, status] = R.refreshDecisionView(st, goals);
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
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then playbook:cutting:NormalLog');
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then supply:Ranged:arrows');
  console.log('  node scripts/runner.js set-goals Ranged --to 60 --then skill:Fletching:40 --then playbook:ranged:Feathers');
  console.log('数量目标示例（可独立设置，也可作为 --then 阶段）：');
  console.log('  node scripts/runner.js set-goals --kill Golbin:100');
  console.log('  node scripts/runner.js set-goals --kill Ranged:Golbin:100 --then playbook:cutting:NormalLog');
  console.log('  node scripts/runner.js set-goals --produce Fletching:ArrowShaft:500');
  console.log('  node scripts/runner.js set-goals --produce Fletching:ArrowShaft:500 --then supply:Ranged:arrows');
}

function printSchedulerState() {
  const nativeSched = require('./scheduler').getStatus();
  console.log(nativeSched.running
    ? `脚本值守：运行中（PID ${nativeSched.pid}，每 ${nativeSched.interval_sec || 60} 秒自动检查一次）。`
    : '脚本值守：未运行；设置目标不会自动开始。启动：打开 TUI（node scripts/tui.js；关闭 TUI 即停止值守）');
}

function previewGoal(goals, plans, uiMap, fallbackTarget) {
  // dry decision preview (live, read-only except persisting a pending baseline)
  const st2 = core.readState();
  if (planner.anchorGoalSnapshots(goals, st2, plans)) writeJson(R.GOALS, goals);
  const inj = planner.activeInjectOptions(st2, goals, plans);
  const eff = inj.target || goals.target || fallbackTarget;
  gameDataDriver.injectDynamicTrain(uiMap, st2, eff, R.STATE, { monster_ids: inj.monster_ids });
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
}

function cmdSetGoals(args) {
  const skills = args.skills || [];
  const wantsKill = Boolean(args.kill);
  const wantsProduce = Boolean(args.produce);
  if (wantsKill && wantsProduce) {
    console.log('一次只能设置一个目标：--kill 与 --produce 只能二选一。');
    return 2;
  }
  if ((wantsKill || wantsProduce) && skills.length) {
    console.log('一次只能设置一个目标：使用 --kill/--produce 时不要再给技能名。');
    return 2;
  }
  if ((wantsKill || wantsProduce) && args.level !== null && args.level !== undefined) {
    console.log('--to 只能用于技能等级目标，不能和 --kill/--produce 一起使用。');
    return 2;
  }
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  const st = core.readState();
  const old = readJson(R.GOALS, {}) || {};

  if (wantsKill || wantsProduce) {
    const kind = wantsKill ? 'kill' : 'produce';
    const spec = kind + ':' + String(wantsKill ? args.kill : args.produce).trim();
    const [rootNode, rootErr] = planner.buildFallback([spec], st, plans, uiMap, { root: true });
    if (rootErr) {
      console.log(`目标不合法：${rootErr}`);
      return 2;
    }
    let fb = null;
    if (args.then && args.then.length) {
      const [built, err] = planner.buildFallback(args.then, st, plans, uiMap);
      if (err) {
        console.log(`保底任务不合法：${err}`);
        return 2;
      }
      fb = built;
    }
    const goals = kind === 'kill' ? {
      target: rootNode.target, goal_type: 'kill',
      label: rootNode.label, monster: rootNode.monster,
      monster_name: rootNode.monster_name,
      target_count: rootNode.count, start_count: rootNode.start_count,
      created: now(), interrupt_unrelated: Boolean(args.interrupt),
      note: args.note || '', fallback: fb,
    } : {
      target: rootNode.target, goal_type: 'produce',
      label: rootNode.label, item: rootNode.item,
      target_count: rootNode.count, start_count: rootNode.start_count,
      created: now(), interrupt_unrelated: Boolean(args.interrupt),
      note: args.note || '', fallback: fb,
    };
    writeJson(R.GOALS, goals);
    if (fs.existsSync(R.FAIL)) fs.unlinkSync(R.FAIL);
    const fbText = fb ? planner.describeFallback(fb, plans, uiMap) : '';
    logEvent('set_goals', {
      goal_type: kind, goal: goals.label, fallback: fbText,
      previous: old.target || old.targets || null,
      interrupt: goals.interrupt_unrelated,
    });
    console.log(kind === 'kill'
      ? `目标已写入：击杀 ${goals.monster_name} ×${goals.target_count}` +
        `（使用 ${goals.target}，起点累计击杀 ${goals.start_count}）`
      : `目标已写入：制作 ${goals.item} ×${goals.target_count}` +
        `（技能 ${goals.target}，起点库存 ${goals.start_count}）`);
    if (fbText) console.log(fbText);
    else console.log('未设置后续保底：数量目标完成后值守会停止当前动作并待命。');
    printSchedulerState();
    previewGoal(goals, plans, uiMap, goals.target);
    return 0;
  }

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
  const [curLevel, curXp] = planner._skillOf(st, s);
  if (curLevel !== null && curLevel !== undefined && curLevel >= args.level) {
    console.log(`目标等级必须高于当前等级：${s} 现在已是 lv${curLevel}，练到 lv${args.level} 不是有效的练级要求。`);
    console.log('请提高目标等级，或与用户确认另一个技能/保底任务。');
    return 2;
  }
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
  printSchedulerState();
  previewGoal(goals, plans, uiMap, s);
  return 0;
}

function decisionNow(st, goals, plans, uiMap) {
  const inj = planner.activeInjectOptions(st, goals, plans);
  const eff = inj.target || goals.target;
  gameDataDriver.injectDynamicTrain(uiMap, st, eff, R.STATE, { monster_ids: inj.monster_ids });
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
  const currentFood = core.selectedFood(st, dec.target || (st.active || {}).entity);
  if (currentFood) {
    const bank = st.bank || {};
    const lo = food.loadouts || {};
    const loText = Object.keys(lo).length
      ? '  各配装指定：' + Object.entries(lo).map(([k, v]) => `${k}→${v}`).join('，')
      : '';
    console.log(`战斗食物   : ${currentFood}（银行 ${bank[currentFood] ?? 0}）${loText}`);
  }
  const foodSupply = (dec.supplies || []).find(s => s.kind === 'food');
  if (foodSupply && foodSupply.auto_selected) {
    const mismatch = foodSupply.slot_food && foodSupply.slot_food !== foodSupply.food
      ? `；当前槽 ${foodSupply.slot_food}，待切换` : '';
    console.log(`选食策略   : ${foodSupply.food}（+${foodSupply.healing} 生命值；` +
      `${foodSupply.selection_reason}${mismatch}）`);
  }
  let ammoLine = `弹药       : ${ammoBrief(st)}` +
    `${dec.ammo ? `  阈值 ${dec.ammo.min}` : ''}`;
  if (dec.ammo && dec.ammo.selected_item) {
    ammoLine += `  贪心选择 ${dec.ammo.selected_item}（${dec.ammo.selected_xp_per_hour ?? '?'} XP/h，` +
      `${dec.ammo.selected_monster || '官方模拟'}，耗弹 ${Number(dec.ammo.selected_ammo_per_hour || 0).toFixed(1)}/h）`;
  }
  console.log(ammoLine);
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
  const nativeSched = require('./scheduler').getStatus();
  if (nativeSched.running) {
    console.log(`脚本值守   : 运行中${nativeSched.host === 'tui' ? '（TUI 托管）' : ''}（PID ${nativeSched.pid}，每 ` +
      `${nativeSched.interval_sec || Math.round((nativeSched.interval_ms || 60000) / 1000)} 秒自动检查一次）`);
    if (nativeSched.last_run) {
      console.log(`上次检查   : ${nativeSched.last_run.finished_at} exit=${nativeSched.last_run.exit_code} ` +
        `(${nativeSched.last_run.duration_ms} ms，${nativeSched.last_run.ok ? 'OK' : 'FAIL'})`);
    }
  } else {
    console.log('脚本值守   : 未运行（打开 TUI 启动：node scripts/tui.js；关闭 TUI 即停止值守）；' +
      '定时Agent汇报只做只读巡检');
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
    const skills = {};
    for (const [k, v] of Object.entries(st.skills || {})) skills[k] = (v || {}).level;
    const out = {
      updated: now(), goals, target: dec.target ?? null,
      target_level: goal.target_level ?? null,
      target_progress: goal.percent ?? null,
      goal, save_progress: dec.save_progress ?? null,
      mode: dec.mode, message: dec.message,
      active: st.active, supplies: dec.supplies,
      ammo: dec.ammo ?? null,
      action: dec.action ?? null, blocked: dec.blocked ?? null,
      skills,
      status_file: readJson(R.STATUS, {}) || {}, fail: readJson(R.FAIL),
      auto_repair: selfRepair.loadState(),
      scheduler: require('./scheduler').getStatus(),
      summary_file: R.SUMMARY_REL, history_file: R.HISTORY_REL,
    };
    console.log(JSON.stringify(out, null, 1));
    return 0;
  }
  printStatus();
  return 0;
}

function cmdClearGoals(args) {
  const nativeSched = require('./scheduler').getStatus();
  for (const p of [R.GOALS, R.STATUS, R.FAIL]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  logEvent('clear_goals');
  console.log('已清除目标与状态（之后 tick 会直接退出，不再操作游戏）');
  if (nativeSched.running) {
    console.log(`脚本值守仍在运行（PID ${nativeSched.pid}），之后只空跑并写“未设置目标”摘要。` +
      '要停止脚本值守：在 TUI 内按 q 退出（关闭 TUI 即停止调度）。');
  } else {
    console.log('脚本值守当前未运行。');
  }
  // refresh summary with the "no goals" snapshot right away
  tick(false, true);
  return 0;
}

function cmdPlay(args) {
  const uiMap = planner.loadUiMap();
  selfRepair.ensureCanonicalEquip(uiMap);
  const st = core.readState();
  gameDataDriver.injectDynamicTrain(uiMap, st, args.playbook === 'ranged' ? 'Ranged' : null);
  const request = {
    intent: args.stop ? 'stop' : (args.equip ? 'equip' : (args.item ? 'produce' : 'train')),
  };
  if (args.item) request.item = args.item;
  const [ok, detail] = R.runPlaybook(args.playbook, uiMap, st, false, Boolean(args.dry_run), request);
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
  console.log('commands: set-goals | tick | repair | status | clear-goals | play | loadout | shot');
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
      let killSpec = null;
      let produceSpec = null;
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
        } else if (a === '--kill') {
          if (i + 1 >= rest.length) {
            console.log('参数错误：--kill 需要 <Monster>:<count> 或 <Skill>:<Monster>:<count>');
            return 2;
          }
          killSpec = rest[++i];
        } else if (a.startsWith('--kill=')) {
          killSpec = a.slice('--kill='.length);
        } else if (a === '--produce') {
          if (i + 1 >= rest.length) {
            console.log('参数错误：--produce 需要 <Skill>:<item>:<count> 或 <item>:<count>');
            return 2;
          }
          produceSpec = rest[++i];
        } else if (a.startsWith('--produce=')) {
          produceSpec = a.slice('--produce='.length);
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
      return cmdSetGoals({
        skills, level, then: thens.length ? thens : null, interrupt, note,
        kill: killSpec, produce: produceSpec,
      });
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
      let item = null;
      let stop = false;
      let equip = false;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--dry-run') dryRun = true;
        else if (a === '--stop') stop = true;
        else if (a === '--equip') equip = true;
        else if (a === '--item') {
          item = rest[++i];
          if (!item) {
            console.log('参数错误：--item 需要物品 ID');
            return 2;
          }
        } else if (a.startsWith('-')) {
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
      return cmdPlay({ playbook, dry_run: dryRun, item, stop, equip });
    }
    if (cmd === 'loadout') {
      let name = null;
      let dryRun = false;
      for (const a of rest) {
        if (a === '--dry-run') dryRun = true;
        else if (a.startsWith('-')) {
          console.log(`未知参数：${a}`);
          return 2;
        } else if (name === null) name = a;
        else {
          console.log(`未知参数：${a}`);
          return 2;
        }
      }
      if (!name) {
        console.log('用法：node scripts/runner.js loadout <射手|战士|法师> [--dry-run]');
        return 2;
      }
      return cmdPlay({
        playbook: `loadout:${name}`, dry_run: dryRun, item: null, stop: false, equip: false,
      });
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
  actionVerified, maybeRecordUiTemplate, executeWithTemplate,
  runStepsDynamic,
  recoverDeathModal, DEATH_OCR_REGION, REVIVE_BUTTON_XY, uiOcr,
  recordFail, hasGoal, goalSummaryLines, saveProgressLine, foodBrief, ammoBrief,
  buildSummary, appendHistory, preferredMonster, refreshDecisionView, acquireLock,
  recordUnexpectedTick, tick, _tick,
  goalRequirementHint, cmdSetGoals, decisionNow, printStatus,
  cmdTick, cmdRepair, cmdStatus, cmdClearGoals, cmdPlay, cmdShot, main,
  readJson, writeJson,
});

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
