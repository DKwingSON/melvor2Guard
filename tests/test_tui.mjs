import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createTestRenderer } from '@opentui/core/testing';
import {
  buildSchedulerView,
  createStatusService,
  fetchLiveSnapshot,
  parseHistoryLine,
  parseClock,
  readHistoryTail,
} from '../scripts/tui_data.mjs';
import {
  ZONES,
  buildDetailLines,
  buildFooterLine,
  buildGoalChain,
  buildOverview,
  buildStatusModel,
  clipText,
  displayWidth,
  formatCountdown,
  formatDateTime,
  summarizeChain,
} from '../scripts/tui_format.mjs';
import { createDashboard, MIN_OVERVIEW_HEIGHT, MIN_OVERVIEW_WIDTH } from '../scripts/tui_app.mjs';
import { createTuiHost, preflightHostedScheduler } from '../scripts/tui_host.mjs';

const NOW = new Date(2026, 11, 31, 2, 0, 0).getTime();
const NOW_TEXT = '2026-12-31 02:00:00';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function goalsChain() {
  return {
    target: 'Fletching',
    label: '弓匠',
    target_level: 25,
    start_level: 23,
    start_xp: 6981.06,
    fallback: {
      type: 'skill',
      target: 'Thieving',
      label: '扒窃',
      target_level: 60,
      start_level: 59,
      start_xp: 252389.9,
      fallback: {
        type: 'skill',
        target: 'Ranged',
        label: '远程',
        target_level: 50,
        start_level: 36,
        start_xp: 25375.08,
        fallback: {
          type: 'playbook',
          playbook: 'fishing',
          item: 'PebbleBank',
          label: '钓鱼（技能级 playbook）·卵石滩（RawTrout）',
        },
      },
    },
  };
}

function snapshot(overrides = {}) {
  return {
    updated: NOW_TEXT,
    goals: goalsChain(),
    target: 'Thieving',
    target_level: 60,
    target_progress: 12.5,
    goal: {
      completed: [{ kind: 'skill', target: 'Fletching', target_level: 25, label: '弓匠', level: 25 }],
      stage: 'skill',
      kind: 'train',
      target: 'Thieving',
      label: '扒窃',
      target_level: 60,
      level: 59,
      xp: 252389.9,
      start_level: 59,
      start_xp: 252389.9,
      target_xp: 302286,
      percent: 12.5,
      done: false,
      is_fallback: true,
      fallback: '保底目标：远程（Ranged）lv50 → 保底任务：钓鱼（fishing）',
    },
    save_progress: { total_level: 985, max_total_level: 2475, percent: 39.8 },
    mode: 'busy_ok',
    message: '正在训练目标技能 Thieving：Thieving / Farmer（lv59/60，进度 12.5%）',
    active: { entity: 'Thieving', action: 'Farmer' },
    supplies: [
      { id: 'food', label: '扒窃食物（自动选食）', have: 380, need: 494, ok: false, kind: 'food' },
      { id: 'arrows', label: '箭矢（自动选食）', have: 1200, need: 200, ok: true, kind: 'item' },
    ],
    ammo: null,
    pending: {
      type: 'playbook',
      playbook: 'thieving',
      item: 'Farmer',
      intent: 'train',
      why: '训练目标 Thieving 尚未完成',
    },
    blocked: null,
    save_time: '2026-12-31 01:59:55',
    save_age_s: 5,
    game_alive: true,
    skills: { Fletching: 25, Thieving: 59, Ranged: 40 },
    last_result: { t: NOW_TEXT, playbook: 'thieving', ok: true },
    ...overrides,
  };
}

function schedulerState(overrides = {}) {
  return {
    type: 'nodejs-native',
    status: 'running',
    pid: 4321,
    interval_ms: 60000,
    interval_sec: 60,
    started_at: '2026-12-31 01:00:00',
    heartbeat: NOW_TEXT,
    next_run_at: '2026-12-31 02:00:30',
    last_run: { started_at: '2026-12-31 01:59:59', finished_at: NOW_TEXT, duration_ms: 120, ok: true, exit_code: 0 },
    ...overrides,
  };
}

function autoRepairFixture() {
  return {
    updated: '2026-12-31 02:00:00',
    detected_total: 3,
    repair_total: 3,
    needs_attention_total: 1,
    last_detection: { t: '2026-12-29 08:59:28', kind: 'unhandled_exception', error: 'Error: OCR 滚动定位失败（刺痛之巢）', action: 'record_only', ok: false },
    last_repair: { t: '2026-12-28 00:42:53', kind: 'legacy_bad_equip_failure', action: 'archive_fail_marker', ok: true },
    last_run: { t: '2026-12-31 02:00:00', detected: 0, repairs: [] },
  };
}

function historyFixture(count = 5) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const sec = String(i % 60).padStart(2, '0');
    out.push(`- 2026-12-31 01:${sec}:00 | [busy_ok] 正在训练目标技能 Thieving（第 ${i + 1} 条） | 当前 Thieving/Farmer | 操作 无`);
  }
  return out;
}

function rawFixture({ chain = goalsChain(), tick = snapshot(), historyCount = 5 } = {}) {
  return {
    scheduler: { exists: true, value: schedulerState(), error: null },
    status: { exists: true, value: tick ? { ...tick, goals: chain } : null, error: null },
    history: { exists: true, lines: historyFixture(historyCount), error: null },
    autoRepair: { exists: true, value: autoRepairFixture(), error: null },
    fail: { exists: false, text: null, error: null },
    lock: { exists: false, ageMs: null, active: false, stale: false, error: null },
  };
}

function fixtureModel({
  raw = rawFixture(),
  live = snapshot({ pending: undefined, action: { type: 'playbook', playbook: 'thieving', item: 'Farmer', why: '训练目标 Thieving 尚未完成' } }),
  liveMeta = { status: 'ok', refreshing: false, lastAttemptAt: NOW, lastSuccessAt: NOW, error: null },
  pidAlive = () => true,
} = {}) {
  return buildStatusModel({ raw, live, liveMeta, nowMs: NOW, pidAliveFn: pidAlive });
}

test('clock parsing round-trips the repository timestamp format', () => {
  const parsed = parseClock('2026-12-31 02:00:00');
  assert.equal(parsed, NOW);
  assert.equal(formatDateTime(parsed), NOW_TEXT);
  assert.equal(parseClock('not-a-date'), null);
  assert.equal(formatCountdown(65000), '1 分 05 秒');
});

test('scheduler view only reports running for a live PID with a fresh heartbeat', () => {
  const running = buildSchedulerView(schedulerState(), { pidAliveFn: () => true, nowMs: NOW });
  assert.equal(running.code, 'running');
  assert.equal(running.running, true);
  assert.equal(running.severity, 'ok');
  assert.equal(running.nextRunInMs, 30000);

  const dead = buildSchedulerView(schedulerState(), { pidAliveFn: () => false, nowMs: NOW });
  assert.equal(dead.code, 'stale');
  assert.equal(dead.running, false);
  assert.equal(dead.severity, 'error');

  const stale = buildSchedulerView(schedulerState({ heartbeat: '2026-12-30 23:00:00' }), { pidAliveFn: () => true, nowMs: NOW });
  assert.equal(stale.code, 'stale');
  assert.equal(stale.label, '异常：心跳超时');

  const stopped = buildSchedulerView(schedulerState({ status: 'stopped', stopped_at: NOW_TEXT, next_run_at: null }), { pidAliveFn: () => false, nowMs: NOW });
  assert.equal(stopped.code, 'stopped');
  assert.equal(stopped.severity, 'warn');
  assert.equal(stopped.nextRunInMs, null);

  const inconsistent = buildSchedulerView(schedulerState({ status: 'stopped', stopped_at: NOW_TEXT }), { pidAliveFn: () => true, nowMs: NOW });
  assert.equal(inconsistent.code, 'stale');

  const missing = buildSchedulerView(null, { pidAliveFn: () => false, nowMs: NOW });
  assert.equal(missing.code, 'missing');
  assert.equal(missing.severity, 'warn');
});

test('goal chain marks completed, current and pending stages from the snapshot', () => {
  const chain = buildGoalChain(snapshot());
  assert.deepEqual(chain.map(s => s.kind), ['skill', 'skill', 'skill', 'playbook']);
  assert.deepEqual(chain.map(s => s.state), ['done', 'current', 'pending', 'pending']);
  assert.match(chain[0].detail, /弓匠 \(Fletching\) → Lv25/u);
  assert.match(chain[1].detail, /扒窃 \(Thieving\) → Lv60/u);
  assert.match(chain[3].detail, /playbook:fishing:PebbleBank/u);

  const killSnapshot = snapshot({
    goals: { type: 'kill', target: 'Ranged', monster: 'Golbin', count: 10, label: '击杀 Golbin ×10' },
    goal: { completed: [], stage: 'kill', kind: 'kill', target: 'Ranged', monster: 'Golbin', monster_name: 'Golbin', count: 10, progress: 4, percent: 40, done: false },
  });
  const killChain = buildGoalChain(killSnapshot);
  assert.equal(killChain.length, 1);
  assert.equal(killChain[0].kind, 'kill');
  assert.equal(killChain[0].state, 'current');
});

test('chain summary keeps the current stage visible and stays within the line budget', () => {
  const stages = Array.from({ length: 12 }, (_, i) => ({
    kind: 'skill',
    label: `阶段${i + 1}`,
    detail: `阶段${i + 1} · Lv${i + 1}`,
    state: i < 6 ? 'done' : i === 6 ? 'current' : 'pending',
  }));
  const lines = summarizeChain(stages, 5);
  assert.ok(lines.length <= 5);
  assert.ok(lines.some(entry => entry.text.includes('▶ 阶段7')));
  assert.ok(lines.some(entry => entry.text.includes('上方还有')));
  assert.ok(lines.some(entry => entry.text.includes('下方还有')));
});

test('history lines are parsed into time, mode, message, active and operation', () => {
  const parsed = parseHistoryLine('- 2026-12-31 02:05:07 | [idle_action] 空闲 → 补料 | 当前 -/空闲 | 操作 OK cooking');
  assert.equal(parsed.time, '2026-12-31 02:05:07');
  assert.equal(parsed.mode, 'idle_action');
  assert.equal(parsed.message, '空闲 → 补料');
  assert.equal(parsed.active, '-/空闲');
  assert.equal(parsed.operation, 'OK cooking');
});

test('display width and clipping respect CJK wide characters', () => {
  assert.equal(displayWidth('实时存档'), 8);
  assert.equal(displayWidth('ok'), 2);
  const clipped = clipText('实时存档实时存档', 9);
  assert.ok(displayWidth(clipped) <= 9);
  assert.ok(clipped.endsWith('…'));
  assert.equal(clipText('short', 10), 'short');
});

test('an old unresolved error is not a current top alert, but is listed in history detail', () => {
  const view = fixtureModel();
  assert.equal(view.alerts.some(a => a.severity !== 'ok'), false);
  assert.ok(view.alerts.some(a => a.text.includes('当前无异常')));
  assert.ok(buildDetailLines(view, 'history').some(entry => entry.text.includes('OCR 滚动定位失败')));
  const overview = buildOverview(view, { selectedZone: 'tick', leftWidth: 60, rightWidth: 60, contentWidth: 120, contentHeight: 29 });
  const historyText = overview.history.map(entry => entry.text).join('\n');
  assert.ok(historyText.includes('历史待处理旧错 1 条'));
  assert.ok(!overview.header.map(entry => entry.text).join('\n').includes('OCR 滚动定位失败'));
});

test('overview contains all six zones and both timestamped sources', () => {
  const view = fixtureModel();
  const overview = buildOverview(view, { selectedZone: 'tick', leftWidth: 60, rightWidth: 60, contentWidth: 120, contentHeight: 29 });
  assert.equal(overview.header.length, 3);
  assert.equal(overview.left.action.length, 4);
  assert.equal(overview.left.progress.length, 4);
  assert.ok(overview.left.chain.length >= 1 && overview.left.chain.length <= 6);
  assert.ok(overview.left.chain.length >= 5, 'all four stages plus the title fit at 120x30');
  assert.equal(overview.left.supplies.length, 3);
  assert.equal(overview.history.length, 6);
  assert.ok(overview.left.header.text.includes('实时存档'));
  assert.ok(overview.right.header.text.includes('上次 tick'));
  assert.ok(overview.left.progress.map(e => e.text).join('\n').includes('技能总等级 985/2475'));
  assert.ok(overview.left.progress.map(e => e.text).join('\n').includes('阶段: 训练 扒窃'));
  assert.ok(overview.left.supplies.map(e => e.text).join('\n').includes('缺 1 项'));
  assert.ok(overview.history.map(e => e.text).join('\n').includes('最近 3 条 tick'));
  const detail = buildDetailLines(view, 'progress').map(e => e.text).join('\n');
  assert.ok(detail.includes('技能等级表'));
  assert.ok(detail.includes('Fletching: 25'));
  assert.ok(buildDetailLines(view, 'chain').map(e => e.text).join('\n').includes('共 4 阶段'));
  assert.ok(buildDetailLines(view, 'supplies').map(e => e.text).join('\n').includes('扒窃食物（自动选食）'));
  assert.ok(buildDetailLines(view, 'action').map(e => e.text).join('\n').includes('下一步行动'));
});

test('live failure keeps the last good snapshot and raises a current alert', () => {
  const snap = snapshot({ action: null });
  const failed = buildStatusModel({
    raw: rawFixture(),
    live: snap,
    liveMeta: { status: 'error', refreshing: false, lastAttemptAt: NOW, lastSuccessAt: NOW - 10000, error: '解析炸了' },
    nowMs: NOW,
    pidAliveFn: () => true,
  });
  assert.equal(failed.live.state, 'stale');
  assert.equal(failed.live.snapshot, snap);
  assert.ok(failed.live.timestampText.includes('已过期'));
  assert.ok(failed.alerts.some(a => a.severity === 'error' && a.text.includes('实时快照读取失败')));
  assert.ok(failed.alerts.some(a => a.text.includes('解析炸了')));

  const neverLoaded = buildStatusModel({
    raw: rawFixture(),
    live: null,
    liveMeta: { status: 'error', refreshing: false, lastAttemptAt: NOW, lastSuccessAt: null, error: '首次失败' },
    nowMs: NOW,
    pidAliveFn: () => true,
  });
  assert.equal(neverLoaded.live.state, 'error');
  assert.equal(neverLoaded.live.snapshot, null);
});

test('goal-chain changes between live and last tick are surfaced as a warning', () => {
  const changed = goalsChain();
  changed.target = 'Ranged';
  const view = fixtureModel({ live: snapshot({ goals: changed }) });
  assert.equal(view.chainChanged, true);
  assert.ok(view.alerts.some(a => a.severity === 'warn' && a.text.includes('目标链自上次 tick 后已变化')));
});

test('readHistoryTail keeps only the latest requested lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-tui-history-'));
  try {
    const file = path.join(dir, 'history.md');
    fs.writeFileSync(file, historyFixture(70).join('\n') + '\n', 'utf8');
    const tail = readHistoryTail(file, 50);
    assert.equal(tail.lines.length, 50);
    assert.ok(tail.lines[0].includes('第 21 条'));
    assert.ok(tail.lines[49].includes('第 70 条'));
    assert.deepEqual(readHistoryTail(path.join(dir, 'missing.md'), 50), { exists: false, lines: [], error: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchLiveSnapshot parses stdout and reports nonzero exits and timeouts', async () => {
  function fakeChild() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr.setEncoding = () => {};
    child.killed = false;
    child.kill = () => { child.killed = true; };
    return child;
  }

  const okChild = fakeChild();
  const okPromise = fetchLiveSnapshot({ root: process.cwd(), spawnImpl: () => okChild, timeoutMs: 1000 });
  okChild.stdout.emit('data', JSON.stringify({ mode: 'busy_ok', goal: { stage: 'skill' } }));
  okChild.emit('close', 0, null);
  const ok = await okPromise;
  assert.equal(ok.mode, 'busy_ok');

  const badChild = fakeChild();
  const badPromise = fetchLiveSnapshot({ root: process.cwd(), spawnImpl: () => badChild, timeoutMs: 1000 });
  badChild.stderr.emit('data', 'runner exploded');
  badChild.emit('close', 2, null);
  await assert.rejects(badPromise, /退出码 2.*runner exploded/su);

  const slowChild = fakeChild();
  const timeoutPromise = fetchLiveSnapshot({ root: process.cwd(), spawnImpl: () => slowChild, timeoutMs: 20 });
  await assert.rejects(timeoutPromise, /超时/u);
  assert.equal(slowChild.killed, true);
});

test('status service retains the last good live snapshot on failure and recovers on retry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-tui-service-'));
  try {
    const stateDir = path.join(dir, '.runtime');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'scheduler.json'), JSON.stringify(schedulerState({ status: 'stopped', stopped_at: NOW_TEXT, next_run_at: null })), 'utf8');
    fs.writeFileSync(path.join(stateDir, 'status.json'), JSON.stringify(snapshot()), 'utf8');
    fs.writeFileSync(path.join(stateDir, 'history.md'), historyFixture(60).join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(stateDir, 'auto_repair.json'), JSON.stringify(autoRepairFixture()), 'utf8');
    let mode = 'ok';
    const calls = [];
    const svc = createStatusService({
      root: dir,
      now: () => NOW,
      liveFetcher: async () => {
        calls.push(mode);
        if (mode === 'fail') throw new Error('模拟读取失败');
        return snapshot();
      },
      refreshIntervalMs: 0,
      clockIntervalMs: 0,
      pidAliveFn: () => false,
    });
    svc.readFiles();
    const initial = svc.getRaw();
    assert.equal(initial.liveMeta.status, 'loading');
    assert.equal(initial.raw.history.lines.length, 50);
    await svc.refreshLive();
    let raw = svc.getRaw();
    assert.equal(raw.liveMeta.status, 'ok');
    assert.equal(raw.live.goal.target, 'Thieving');
    let model = buildStatusModel({ ...svc.getModel(), pidAliveFn: () => false });
    assert.equal(model.scheduler.code, 'stopped');
    assert.ok(model.alerts.some(a => a.text.includes('值守已停止')));
    mode = 'fail';
    await svc.refreshLive();
    raw = svc.getRaw();
    assert.equal(raw.liveMeta.status, 'error');
    assert.equal(raw.live.goal.target, 'Thieving');
    model = buildStatusModel({ ...svc.getModel(), pidAliveFn: () => false });
    assert.equal(model.live.state, 'stale');
    assert.ok(model.alerts.some(a => a.text.includes('模拟读取失败')));
    mode = 'ok';
    await svc.refreshLive();
    raw = svc.getRaw();
    assert.equal(raw.liveMeta.status, 'ok');
    assert.equal(raw.liveMeta.error, null);
    assert.deepEqual(calls, ['ok', 'fail', 'ok']);
    svc.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dashboard renders, navigates six zones, opens detail, scrolls, and handles mouse', async () => {
  const view = fixtureModel();
  const setup = await createTestRenderer({ width: 120, height: 30 });
  let quit = 0;
  let refreshed = 0;
  try {
    const dashboard = createDashboard(setup.renderer, {
      view,
      onQuit: () => { quit += 1; },
      onRefresh: () => { refreshed += 1; },
    });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    assert.ok(frame.includes('MELVOR2GUARD'));
    for (const zone of ZONES) {
      assert.ok(frame.includes(zone.label), `overview must include ${zone.label}`);
    }
    assert.ok(frame.includes('实时存档'));
    assert.ok(frame.includes('上次 tick'));
    assert.ok(frame.includes('技能总等级 985/2475'));
    assert.ok(frame.includes('Tab/Shift+Tab/1-6'));
    assert.equal(setup.captureCharFrame().replace(/\n$/, '').split('\n').length, 30);

    setup.mockInput.pressTab();
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'action');
    setup.mockInput.pressTab({ shift: true });
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'tick');
    setup.mockInput.pressKey('4');
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'chain');
    setup.mockInput.pressEnter();
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().detailOpen, true);
    let detailFrame = setup.captureCharFrame();
    assert.ok(detailFrame.includes('[4] 完整目标链 · 完整详情'));
    assert.ok(detailFrame.includes('实时存档'));
    assert.ok(detailFrame.includes('共 4 阶段'));
    // Switch the detail page to progress: its skill table is long enough to scroll at 120x30.
    setup.mockInput.pressKey('3');
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().detailOpen, true);
    assert.equal(dashboard.state().selectedZone, 'progress');
    const detailScroll = setup.renderer.root.findDescendantById('detail-scroll');
    assert.ok(detailScroll.scrollHeight > detailScroll.scrollTop);
    setup.mockInput.pressArrow('down');
    await sleep(30);
    await setup.renderOnce();
    assert.ok(detailScroll.scrollTop > 0);
    await setup.mockMouse.scroll(60, 12, 'down');
    await setup.renderOnce();
    assert.ok(detailScroll.scrollTop > 1);

    setup.mockInput.pressEscape();
    await sleep(60);
    await setup.renderOnce();
    assert.equal(dashboard.state().detailOpen, false);
    setup.mockInput.pressKey('1');
    await sleep(30);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'tick');
    const progressBox = setup.renderer.root.findDescendantById('zone-progress-live');
    assert.ok(progressBox.x >= 0 && progressBox.y >= 0);
    await setup.mockMouse.click(progressBox.x + 2, progressBox.y + 1);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'progress');
    await setup.mockMouse.click(progressBox.x + 2, progressBox.y + 1);
    await setup.renderOnce();
    assert.equal(dashboard.state().detailOpen, true);
    detailFrame = setup.captureCharFrame();
    assert.ok(detailFrame.includes('技能等级表'));
    setup.mockInput.pressEscape();
    await sleep(60);
    await setup.renderOnce();
    assert.equal(dashboard.state().detailOpen, false);

    const tickBox = setup.renderer.root.findDescendantById('zone-tick');
    await setup.mockMouse.click(tickBox.x + 2, tickBox.y + 1);
    await setup.renderOnce();
    assert.equal(dashboard.state().selectedZone, 'tick');
    setup.mockInput.pressKey('r');
    await sleep(20);
    assert.equal(refreshed, 1);
    dashboard.setNotice('正在停止值守，等待本轮 tick 收尾…');
    await setup.renderOnce();
    assert.ok(setup.captureCharFrame().includes('正在停止值守'));
    setup.mockInput.pressKey('q');
    await sleep(20);
    assert.equal(quit, 1);
    dashboard.destroy();
  } finally {
    await setup.dispose();
  }
});

test('small overviews scroll with keyboard and mouse and show the size hint', async () => {
  const view = fixtureModel();
  const setup = await createTestRenderer({ width: 100, height: 24 });
  try {
    const dashboard = createDashboard(setup.renderer, { view });
    await setup.renderOnce();
    assert.ok(setup.captureCharFrame().includes('窗口过小'));
    const overview = setup.renderer.root.findDescendantById('overview-scroll');
    const content = setup.renderer.root.findDescendantById('overview-content');
    assert.equal(content.height, MIN_OVERVIEW_HEIGHT);
    assert.equal(content.width, MIN_OVERVIEW_WIDTH);
    assert.ok(overview.scrollHeight > overview.scrollTop);
    await setup.mockMouse.scroll(40, 10, 'down');
    await setup.renderOnce();
    const afterWheel = overview.scrollTop;
    assert.ok(afterWheel > 0);
    setup.mockInput.pressKey('j');
    await sleep(30);
    await setup.renderOnce();
    assert.ok(overview.scrollTop > afterWheel);
    dashboard.destroy();
  } finally {
    await setup.dispose();
  }
});

test('TUI-only preflight rejects legacy headless and duplicate TUI schedulers', () => {
  const legacy = {
    running: true, pid: 111,
    type: 'nodejs-native', status: 'running', host: undefined, pid_alive: true,
  };
  const legacyResult = preflightHostedScheduler({ status: legacy, pid: 222 });
  assert.equal(legacyResult.ok, false);
  assert.ok(legacyResult.error.includes('scheduler.js stop'));
  assert.ok(legacyResult.error.includes('PID 111'));

  const duplicate = {
    running: true, pid: 333,
    type: 'nodejs-native', status: 'running', host: 'tui', pid_alive: true,
  };
  const duplicateResult = preflightHostedScheduler({ status: duplicate, pid: 222 });
  assert.equal(duplicateResult.ok, false);
  assert.ok(duplicateResult.error.includes('已有 TUI'));
  const stopping = {
    running: false, pid: 333,
    type: 'nodejs-native', status: 'stopped', host: 'tui', pid_alive: true,
  };
  assert.equal(preflightHostedScheduler({ status: stopping, pid: 222 }).ok, false,
    'a TUI still draining its in-flight tick keeps ownership');

  assert.equal(preflightHostedScheduler({ status: null, pid: 222 }).ok, true);
  assert.equal(preflightHostedScheduler({
    status: { running: false, pid: 111 }, pid: 222,
  }).ok, true);
});

test('TUI host records itself as the scheduler owner and waits for an in-flight tick on exit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-tui-host-'));
  const statePath = path.join(dir, 'scheduler.json');
  let release = null;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const host = createTuiHost({
    intervalMs: 60000,
    statePath,
    logPath: path.join(dir, 'tick.log'),
    status: null,
    tickRunner: () => {
      markStarted();
      return new Promise(resolve => {
        release = () => resolve({ ok: true, exit_code: 0 });
      });
    },
  });
  assert.equal(host.ok, true);
  try {
    const startPromise = host.start();
    await started;
    let stopped = false;
    const stopPromise = host.stopAndWait().then(() => { stopped = true; });
    await sleep(30);
    assert.equal(stopped, false, 'TUI shutdown must wait for the in-flight tick');
    release();
    await stopPromise;
    await startPromise;
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(state.pid, process.pid);
    assert.equal(state.host, 'tui');
    assert.equal(state.launcher, 'tui:opentui');
    assert.equal(state.status, 'stopped');
    assert.equal(state.last_run.ok, true);
    assert.equal(state.next_run_at, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('footer shows shutdown notice and the q-stops-guard hint', () => {
  const footer = buildFooterLine({
    width: 140, height: 30, notice: '正在停止值守，等待本轮 tick 收尾…',
  });
  assert.equal(footer.tone, 'warn');
  assert.ok(footer.text.includes('正在停止值守'));
  assert.ok(footer.text.includes('q 退出（停止值守）'));
});
