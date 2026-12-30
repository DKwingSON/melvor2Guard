import {
  buildSchedulerView,
  parseClock,
  parseHistoryLine,
  HISTORY_PREVIEW_LINES,
} from './tui_data.mjs';

export const ZONES = [
  { id: 'tick', key: '1', label: '值守 / tick' },
  { id: 'action', key: '2', label: '当前动作与阻塞' },
  { id: 'progress', key: '3', label: '当前目标进度' },
  { id: 'chain', key: '4', label: '完整目标链' },
  { id: 'supplies', key: '5', label: '补给水位' },
  { id: 'history', key: '6', label: '历史与错误日志' },
];

export const ZONE_IDS = ZONES.map(z => z.id);

const TONE_RANK = { muted: 0, ok: 1, default: 2, accent: 3, warn: 4, error: 5 };

export function line(text, tone = 'default') {
  return { text: String(text ?? ''), tone };
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function formatNumber(value) {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${formatClock(ms)}`;
}

export function formatAge(ms) {
  if (!Number.isFinite(ms)) return '—';
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  if (min < 60) return `${min} 分 ${rest} 秒`;
  return `${Math.floor(min / 60)} 小时 ${min % 60} 分`;
}

export function formatCountdown(ms) {
  if (!Number.isFinite(ms)) return '—';
  const sec = Math.max(0, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  return `${Math.floor(sec / 60)} 分 ${pad2(sec % 60)} 秒`;
}

function isWideCodePoint(cp) {
  return cp >= 0x1100 && (
    cp <= 0x115f
    || cp === 0x2329 || cp === 0x232a
    || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe19)
    || (cp >= 0xfe30 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x1f300 && cp <= 0x1f64f)
    || (cp >= 0x1f900 && cp <= 0x1f9ff)
    || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

export function charDisplayWidth(char) {
  const cp = char.codePointAt(0);
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (cp >= 0x300 && cp <= 0x36f) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function displayWidth(text) {
  let width = 0;
  for (const char of String(text ?? '')) width += charDisplayWidth(char);
  return width;
}

export function clipText(text, maxWidth, ellipsis = '…') {
  const clean = String(text ?? '').replace(/[\r\n\t]+/g, ' ');
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) return '';
  if (displayWidth(clean) <= maxWidth) return clean;
  const ellipsisWidth = displayWidth(ellipsis);
  if (ellipsisWidth > maxWidth) return '';
  const budget = maxWidth - ellipsisWidth;
  let out = '';
  let used = 0;
  for (const char of clean) {
    const w = charDisplayWidth(char);
    if (used + w > budget) break;
    out += char;
    used += w;
  }
  return out + ellipsis;
}

export function clipLine(entry, maxWidth) {
  return { ...entry, text: clipText(entry.text, maxWidth) };
}

export function toneOfSeverity(severity) {
  if (severity === 'error') return 'error';
  if (severity === 'warn') return 'warn';
  if (severity === 'ok') return 'ok';
  return 'muted';
}

export function worstTone(tones, fallback = 'muted') {
  let best = fallback;
  let rank = Number.isFinite(TONE_RANK[best]) ? TONE_RANK[best] : 0;
  for (const tone of tones) {
    const r = Number.isFinite(TONE_RANK[tone]) ? TONE_RANK[tone] : 0;
    if (r > rank) {
      best = tone;
      rank = r;
    }
  }
  return best;
}

export function describeScheduler(scheduler) {
  const parts = [];
  if (scheduler.code === 'running') {
    parts.push(`● ${scheduler.label}`);
    if (scheduler.pid !== null) parts.push(`PID ${scheduler.pid}`);
    if (scheduler.state && scheduler.state.host === 'tui') parts.push('TUI 托管');
    if (scheduler.heartbeatAgeMs !== null) parts.push(`心跳 ${formatAge(scheduler.heartbeatAgeMs)}前`);
    if (scheduler.nextRunInMs !== null) parts.push(`下次 ${formatCountdown(scheduler.nextRunInMs)}后`);
    else parts.push('下次 —');
    if (scheduler.lock && scheduler.lock.active) parts.push('tick 执行中');
    if (scheduler.lastRunOk === false) {
      parts.push(`上次 tick 失败${scheduler.lastRun && scheduler.lastRun.exit_code !== undefined && scheduler.lastRun.exit_code !== null ? `（退出码 ${scheduler.lastRun.exit_code}）` : ''}`);
    } else if (scheduler.lastRunOk === true) {
      parts.push(`上次 tick OK${scheduler.lastRunDurationMs !== null ? ` · ${scheduler.lastRunDurationMs} ms` : ''}`);
    } else {
      parts.push('尚未发生 tick');
    }
  } else if (scheduler.code === 'stopped') {
    parts.push(`■ ${scheduler.label}`);
    if (scheduler.stoppedAt) parts.push(`停止于 ${scheduler.stoppedAt}`);
    if (scheduler.heartbeatAgeMs !== null) parts.push(`最后心跳 ${formatAge(scheduler.heartbeatAgeMs)}前`);
    if (scheduler.lastRunOk === true) parts.push(`上次 tick OK${scheduler.lastRunDurationMs !== null ? ` · ${scheduler.lastRunDurationMs} ms` : ''}`);
    else if (scheduler.lastRunOk === false) parts.push('上次 tick 失败');
  } else if (scheduler.code === 'missing') {
    parts.push(`○ ${scheduler.label}`);
  } else {
    parts.push(`✗ ${scheduler.label}`);
    if (scheduler.pid !== null) parts.push(`PID ${scheduler.pid}`);
    if (scheduler.heartbeatAgeMs !== null) parts.push(`心跳 ${formatAge(scheduler.heartbeatAgeMs)}前`);
  }
  if (scheduler.reason && scheduler.code !== 'running') parts.push(scheduler.reason);
  return parts.join(' · ');
}

function buildAlerts({ scheduler, liveView, liveMeta }) {
  const alerts = [];
  if (scheduler.code === 'stale') {
    alerts.push({ severity: 'error', text: `值守${scheduler.label}：${scheduler.reason}` });
  } else if (scheduler.code === 'missing') {
    alerts.push({ severity: 'warn', text: `未发现值守状态：${scheduler.reason}` });
  } else if (scheduler.code === 'stopped') {
    alerts.push({ severity: 'warn', text: `值守已停止${scheduler.reason ? `：${scheduler.reason}` : ''}` });
  }
  if (scheduler.lastRunOk === false) {
    const code = scheduler.lastRun && scheduler.lastRun.exit_code;
    alerts.push({
      severity: 'error',
      text: `最近一次 tick 失败${code !== undefined && code !== null ? `（退出码 ${code}）` : ''}`,
    });
  }
  if (liveMeta.status === 'error') {
    alerts.push({
      severity: 'error',
      text: `实时快照读取失败：${liveMeta.error || '未知错误'}`,
    });
  }
  const liveSnapshot = liveView && liveView.snapshot;
  if (liveSnapshot && liveSnapshot.blocked) {
    const b = liveSnapshot.blocked;
    alerts.push({ severity: 'error', text: `当前判定阻塞：${b.message || b.kind || 'blocked'}` });
  } else if (liveSnapshot && liveSnapshot.mode === 'error') {
    alerts.push({ severity: 'error', text: `当前判定异常：${liveSnapshot.message || 'mode=error'}` });
  }
  return alerts;
}

export function buildSourceView(source, snapshot, { nowMs, liveMeta, tickError = null, tickExists = false }) {
  if (source === 'live') {
    const meta = liveMeta || { status: 'loading', refreshing: true, error: null };
    if (snapshot) {
      const updatedMs = meta.lastSuccessAt ?? nowMs;
      const stale = meta.status === 'error';
      return {
        source,
        state: stale ? 'stale' : 'ok',
        snapshot,
        updatedMs,
        timestampText: stale
          ? `上次成功 ${formatClock(updatedMs)} · 已过期 ${formatAge(nowMs - updatedMs)}`
          : `读取于 ${formatClock(updatedMs)}`,
        stale,
        ageMs: Math.max(0, nowMs - updatedMs),
        refreshing: Boolean(meta.refreshing),
        error: meta.error || null,
      };
    }
    if (meta.status === 'error') {
      return {
        source,
        state: 'error',
        snapshot: null,
        updatedMs: null,
        timestampText: `读取失败 ${formatClock(meta.lastAttemptAt)}`,
        stale: true,
        ageMs: null,
        refreshing: false,
        error: meta.error || '未知错误',
      };
    }
    return {
      source,
      state: 'loading',
      snapshot: null,
      updatedMs: null,
      timestampText: '正在读取…',
      stale: false,
      ageMs: null,
      refreshing: true,
      error: null,
    };
  }

  if (snapshot) {
    const updatedMs = parseClock(snapshot.updated);
    return {
      source,
      state: 'ok',
      snapshot,
      updatedMs,
      timestampText: `tick 快照 ${snapshot.updated || '时间未知'}`,
      stale: false,
      ageMs: updatedMs === null ? null : Math.max(0, nowMs - updatedMs),
      refreshing: false,
      error: null,
    };
  }
  if (tickError) {
    return {
      source,
      state: 'error',
      snapshot: null,
      updatedMs: null,
      timestampText: 'tick 快照损坏',
      stale: true,
      ageMs: null,
      refreshing: false,
      error: tickError,
    };
  }
  return {
    source,
    state: 'missing',
    snapshot: null,
    updatedMs: null,
    timestampText: tickExists ? 'tick 快照不可用' : '尚无 tick 快照',
    stale: true,
    ageMs: null,
    refreshing: false,
    error: null,
  };
}

function goalNodeKind(node) {
  if (!node || typeof node !== 'object') return 'skill';
  if (node.type) return node.type;
  if (node.playbook) return 'playbook';
  if (node.rule) return 'supply';
  if (node.monster) return 'kill';
  if (node.item || node.target_count !== undefined) return 'produce';
  return 'skill';
}

export function goalNodeView(node) {
  const kind = goalNodeKind(node);
  if (kind === 'skill') {
    const target = node.target || '—';
    const label = node.label || target;
    return {
      kind,
      target,
      label,
      detail: `${label} (${target}) → Lv${node.target_level ?? '?'}`,
      raw: node,
    };
  }
  if (kind === 'kill') {
    const label = node.label || `击杀 ${node.monster_name || node.monster || '?'} ×${node.count ?? '?'}`;
    return {
      kind,
      target: node.target || '',
      label,
      detail: `${label}${node.target ? ` · ${node.target}` : ''}`,
      raw: node,
    };
  }
  if (kind === 'produce') {
    const label = node.label || `制作 ${node.item || '?'} ×${node.count ?? node.target_count ?? '?'}`;
    return {
      kind,
      target: node.target || '',
      label,
      detail: `${label}${node.target ? ` · ${node.target}` : ''}`,
      raw: node,
    };
  }
  if (kind === 'playbook') {
    const name = node.playbook || '?';
    const suffix = node.item ? `:${node.item}` : '';
    return {
      kind,
      target: '',
      label: node.label || name,
      detail: `${node.label || name} · playbook:${name}${suffix}`,
      raw: node,
    };
  }
  if (kind === 'supply') {
    const label = node.label || node.rule || 'supply';
    return {
      kind,
      target: node.skill || '',
      label,
      detail: `${label} · supply:${node.skill || '?'}:${node.rule || '?'}`,
      raw: node,
    };
  }
  return {
    kind,
    target: node.target || '',
    label: node.label || node.target || kind,
    detail: `${node.label || node.target || kind} · ${kind}`,
    raw: node,
  };
}

export function buildGoalChain(snapshot) {
  const goals = snapshot && snapshot.goals;
  if (!goals || typeof goals !== 'object' || Array.isArray(goals)) return [];
  const chain = [];
  let node = goals;
  let guard = 0;
  while (node && typeof node === 'object' && !Array.isArray(node) && guard < 32) {
    chain.push(goalNodeView(node));
    node = node.fallback;
    guard += 1;
  }
  const goal = (snapshot && snapshot.goal) || {};
  const completed = Array.isArray(goal.completed) ? goal.completed.length : 0;
  const doneAll = goal.done === true || goal.stage === 'done';
  const errored = goal.stage === 'error';
  return chain.map((stage, index) => {
    let state = 'pending';
    if (doneAll || index < completed) state = 'done';
    else if (!errored && index === completed) state = 'current';
    return { ...stage, state };
  });
}

export function stageMarker(state) {
  if (state === 'done') return '✓';
  if (state === 'current') return '▶';
  return '○';
}

export function stageTone(state) {
  if (state === 'done') return 'ok';
  if (state === 'current') return 'accent';
  return 'muted';
}

export function summarizeChain(chain, maxLines) {
  if (!Array.isArray(chain) || chain.length === 0) return [line('未设置目标', 'muted')];
  if (maxLines <= 0) return [];
  const renderStage = stage => line(`${stageMarker(stage.state)} ${stage.detail}`, stageTone(stage.state));
  if (chain.length <= maxLines) return chain.map(renderStage);

  const currentIndex = chain.findIndex(stage => stage.state === 'current');
  let best = null;
  for (let start = 0; start < chain.length; start += 1) {
    for (let end = start + 1; end <= chain.length; end += 1) {
      const overhead = (start > 0 ? 1 : 0) + (end < chain.length ? 1 : 0);
      const total = (end - start) + overhead;
      if (total > maxLines) continue;
      const anchor = currentIndex >= 0 ? currentIndex : 0;
      const contains = currentIndex < 0 || (start <= currentIndex && currentIndex < end);
      const score = (contains ? 1000 : 0) + (end - start) * 10 - Math.abs(start - Math.max(0, anchor - 1));
      if (!best || score > best.score) best = { start, end, score };
    }
  }
  if (!best) return [renderStage(chain[currentIndex >= 0 ? currentIndex : 0])];
  const out = [];
  if (best.start > 0) out.push(line(`… 上方还有 ${best.start} 阶段`, 'muted'));
  for (let i = best.start; i < best.end; i += 1) out.push(renderStage(chain[i]));
  if (best.end < chain.length) out.push(line(`… 下方还有 ${chain.length - best.end} 阶段（Enter 查看全部）`, 'muted'));
  return out;
}

export function totalLevelLine(snapshot) {
  const sp = snapshot && snapshot.save_progress;
  if (!sp || sp.total_level === undefined || sp.max_total_level === undefined) {
    return line('技能总等级 —（仅 25 项技能总等级）', 'muted');
  }
  const pct = sp.percent !== undefined && sp.percent !== null ? `${Number(sp.percent).toFixed(2)}%` : '—';
  return line(`技能总等级 ${sp.total_level}/${sp.max_total_level} · ${pct}（仅 Skills 项）`, 'default');
}

export function percentText(value) {
  const num = Number(value);
  return Number.isFinite(num) ? `${num.toFixed(2)}%` : '—';
}

export function buildProgressLines(sourceView) {
  const snapshot = sourceView && sourceView.snapshot;
  if (!snapshot) {
    if (sourceView && (sourceView.state === 'loading')) {
      return [line('等待实时快照…', 'muted'), line('—', 'muted'), totalLevelLine(null)];
    }
    if (sourceView && sourceView.state === 'error') {
      return [line('✗ 快照不可用', 'error'), line(sourceView.error || '读取失败', 'error'), totalLevelLine(null)];
    }
    if (sourceView && sourceView.state === 'missing') {
      return [line('尚无 tick 快照', 'muted'), line('—', 'muted'), totalLevelLine(null)];
    }
    return [line('—', 'muted'), line('—', 'muted'), totalLevelLine(null)];
  }
  const goal = snapshot.goal || {};
  const goals = snapshot.goals || {};
  if (!goals || Object.keys(goals).length === 0 || !goal.stage) {
    return [line('未设置目标', 'muted'), line('—', 'muted'), totalLevelLine(snapshot)];
  }
  const fallbackTag = goal.is_fallback ? ' · 保底阶段' : '';
  let first;
  let second;
  if (goal.stage === 'done' || goal.done) {
    first = line('✓ 目标已完成', 'ok');
    second = line('—', 'muted');
  } else if (goal.stage === 'error') {
    first = line('✗ 目标解析异常', 'error');
    second = line(goal.error || '—', 'muted');
  } else if (goal.stage === 'skill' || goal.kind === 'train') {
    first = line(`阶段: 训练 ${goal.label || goal.target || '—'} (${goal.target || '—'}) · ${percentText(goal.percent)}${fallbackTag}`, 'accent');
    second = line(`Lv ${goal.level ?? '—'}/${goal.target_level ?? '—'} · XP ${formatNumber(goal.xp)}/${formatNumber(goal.target_xp)}`, 'default');
  } else if (goal.stage === 'kill' || goal.kind === 'kill') {
    first = line(`阶段: 击杀 ${goal.monster_name || goal.monster || '—'} · ${percentText(goal.percent)}${fallbackTag}`, 'accent');
    second = line(`进度 ${goal.progress ?? 0}/${goal.count ?? 0}`, 'default');
  } else if (goal.stage === 'produce' || goal.kind === 'produce') {
    first = line(`阶段: 制作 ${goal.item || '—'} · ${percentText(goal.percent)}${fallbackTag}`, 'accent');
    second = line(`进度 ${goal.progress ?? 0}/${goal.count ?? 0}${goal.have !== undefined ? ` · 库存 ${goal.have}` : ''}`, 'default');
  } else if (goal.stage === 'playbook') {
    first = line(`阶段: 保底任务 ${goal.label || goal.playbook || '—'}${fallbackTag}`, 'accent');
    second = line(`playbook:${goal.playbook || '—'}`, 'default');
  } else if (goal.stage === 'supply') {
    first = line(`阶段: 保底补给 ${goal.label || goal.rule || '—'}${fallbackTag}`, 'accent');
    second = line(`supply:${goal.target || '—'}:${goal.rule || '—'}`, 'default');
  } else {
    first = line(`阶段: ${goal.label || goal.stage || '—'}${fallbackTag}`, 'accent');
    second = line(`kind: ${goal.kind || '—'}`, 'default');
  }
  return [first, second, totalLevelLine(snapshot)];
}

export function formatAction(action) {
  if (!action || typeof action !== 'object') return '—';
  if (action.why) return action.why;
  const parts = [];
  if (action.type) parts.push(action.type);
  if (action.playbook) parts.push(`playbook:${action.playbook}`);
  if (action.item) parts.push(action.item);
  if (action.intent) parts.push(`(${action.intent})`);
  return parts.length ? parts.join(' ') : stableStringify(action);
}

export function buildActionLines(sourceView) {
  const snapshot = sourceView && sourceView.snapshot;
  if (!snapshot) {
    if (sourceView && sourceView.state === 'loading') {
      return [line('正在读取实时快照…', 'muted'), line('正在: —', 'muted'), line('下一步: —', 'muted')];
    }
    if (sourceView && sourceView.state === 'error') {
      return [line('✗ 实时快照读取失败（保留上次成功快照）', 'error'), line(sourceView.error || '未知错误', 'error'), line('下一步: —', 'muted')];
    }
    if (sourceView && sourceView.state === 'missing') {
      return [line('尚无上次 tick 快照', 'muted'), line('正在: —', 'muted'), line('下一步: —', 'muted')];
    }
    return [line('—', 'muted'), line('正在: —', 'muted'), line('下一步: —', 'muted')];
  }
  const mode = snapshot.mode || '';
  const blocked = snapshot.blocked;
  const messageTone = blocked || mode === 'error' ? 'error' : mode === 'busy_ok' ? 'default' : mode === 'goal_done' ? 'ok' : 'accent';
  const out = [line(snapshot.message || '—', messageTone)];
  const active = snapshot.active && (snapshot.active.entity || snapshot.active.action)
    ? `${snapshot.active.entity || ''}${snapshot.active.action ? ` / ${snapshot.active.action}` : ''}`
    : '—（空闲）';
  out.push(line(`正在: ${active}`, 'default'));
  if (blocked) {
    out.push(line(`⚠ 阻塞: ${blocked.message || blocked.kind || 'blocked'}`, 'error'));
  } else {
    const next = snapshot.pending ?? snapshot.action ?? null;
    out.push(line(`下一步: ${formatAction(next)}`, 'default'));
  }
  return out;
}

function supplyOk(item) {
  if (item && item.ok === true) return true;
  if (item && item.ok === false) return false;
  return Number(item && item.have) >= Number(item && item.need);
}

export function buildSupplyLines(sourceView) {
  const snapshot = sourceView && sourceView.snapshot;
  if (!snapshot) {
    return [line('—', 'muted'), line('—', 'muted')];
  }
  const supplies = Array.isArray(snapshot.supplies) ? snapshot.supplies : [];
  if (supplies.length === 0) {
    return [line('无补给规则', 'muted'), line('—', 'muted')];
  }
  const failing = supplies.filter(item => !supplyOk(item));
  const okCount = supplies.length - failing.length;
  const firstLine = line(
    `达标 ${okCount}/${supplies.length}${failing.length ? ` · 缺 ${failing.length} 项` : ' · 全部达标'}`,
    failing.length ? 'warn' : 'ok',
  );
  let secondLine;
  if (failing.length > 0) {
    const item = failing[0];
    secondLine = line(`✗ ${item.label || item.id || '—'} ${formatNumber(item.have)}/${formatNumber(item.need)}${failing.length > 1 ? ` · 另 ${failing.length - 1} 项` : ''}`, 'warn');
  } else {
    const item = supplies[0];
    secondLine = line(`✓ ${item.label || item.id || '—'} ${formatNumber(item.have)}/${formatNumber(item.need)}`, 'ok');
  }
  return [firstLine, secondLine];
}

export function schedulerLine(view) {
  return describeScheduler(view.scheduler);
}

export function buildStatusModel({ raw, live, liveMeta, nowMs, pidAliveFn }) {
  const scheduler = buildSchedulerView(raw.scheduler.value, {
    pidAliveFn,
    nowMs,
    lock: raw.lock,
    fileError: raw.scheduler.error,
  });
  const liveView = buildSourceView('live', live, { nowMs, liveMeta });
  const tickView = buildSourceView('tick', raw.status.value, {
    nowMs,
    liveMeta,
    tickError: raw.status.error,
    tickExists: raw.status.exists,
  });
  const alerts = buildAlerts({ scheduler, liveView, liveMeta });
  const liveGoals = liveView.snapshot && liveView.snapshot.goals;
  const tickGoals = tickView.snapshot && tickView.snapshot.goals;
  const chainChanged = Boolean(
    liveGoals && tickGoals && Object.keys(liveGoals).length > 0 && Object.keys(tickGoals).length > 0
    && stableStringify(liveGoals) !== stableStringify(tickGoals),
  );
  if (chainChanged) {
    alerts.push({ severity: 'warn', text: '目标链自上次 tick 后已变化；右栏仍是旧目标' });
  }
  if (alerts.length === 0) alerts.push({ severity: 'ok', text: '当前无异常' });

  const parsedHistory = (raw.history.lines || []).map(parseHistoryLine);
  return {
    nowMs,
    scheduler,
    live: liveView,
    tick: tickView,
    alerts,
    chainChanged,
    history: {
      parsed: parsedHistory,
      preview: parsedHistory.slice(-HISTORY_PREVIEW_LINES),
      error: raw.history.error,
    },
    autoRepair: raw.autoRepair.value,
    autoRepairError: raw.autoRepair.error,
    failText: raw.fail.text,
    failError: raw.fail.error,
    liveMeta,
  };
}

function zoneTitle(zoneId, selected, suffix = '') {
  const zone = ZONES.find(z => z.id === zoneId);
  const marker = selected ? '▶' : ' ';
  return line(`${marker} [${zone ? zone.key : '?'}] ${zone ? zone.label : zoneId}${suffix}`, selected ? 'accent' : 'title');
}

function headerTitle(text, sourceView, isLive) {
  let tone = 'title';
  if (!sourceView) tone = 'muted';
  else if (sourceView.state === 'error' || sourceView.state === 'stale') tone = 'error';
  else if (sourceView.state === 'loading' || sourceView.state === 'missing') tone = 'muted';
  else if (isLive) tone = 'accent';
  return line(text, tone);
}

export function buildHistoryPreviewLines(view) {
  const out = [];
  let errorLine = line('最近错误: 无', 'muted');
  const tickSnapshot = view.tick && view.tick.snapshot;
  if (view.liveMeta && view.liveMeta.status === 'error') {
    errorLine = line(`✗ 实时读取失败: ${view.liveMeta.error || '未知错误'}`, 'error');
  } else if (tickSnapshot && tickSnapshot.last_error) {
    const e = tickSnapshot.last_error;
    errorLine = line(`✗ 上次 tick 异常: ${e.type || 'Error'}: ${e.message || String(e)}`, 'error');
  }
  const oldCount = Number(view.autoRepair && view.autoRepair.needs_attention_total) || 0;
  const oldLine = line(
    oldCount > 0 ? `历史待处理旧错 ${oldCount} 条 · 详情 [6]` : '历史待处理旧错 0 条',
    oldCount > 0 ? 'warn' : 'muted',
  );
  if (view.history.error) {
    out.push(line(`✗ 历史读取失败: ${view.history.error}`, 'error'));
  } else if (view.history.preview.length === 0) {
    out.push(line('暂无 tick 历史记录', 'muted'));
  } else {
    for (const entry of view.history.preview) {
      const timeText = entry.time ? entry.time.slice(5, 19) : '—';
      out.push(line(`${timeText} [${entry.mode || '—'}] ${entry.message || entry.raw}`, 'default'));
    }
  }
  out.push(errorLine);
  out.push(oldLine);
  return out;
}

function ensureCount(lines, count, fallbackTone = 'muted') {
  const out = lines.slice(0, count);
  while (out.length < count) out.push(line('—', fallbackTone));
  return out;
}

export function buildOverview(view, {
  selectedZone = 'tick',
  leftWidth = 60,
  rightWidth = 60,
  contentWidth = 120,
  contentHeight = 29,
} = {}) {
  const leftBudget = Math.max(10, leftWidth - 3);
  const rightBudget = Math.max(10, rightWidth - 3);
  const fullBudget = Math.max(20, contentWidth - 2);
  const columnsHeight = Math.max(12, contentHeight - 11);
  const chainHeight = Math.max(2, columnsHeight - 12);
  const chainLines = Math.max(1, chainHeight - 1);

  const selected = id => selectedZone === id;
  const columnTitle = (sourceView, isLive) => {
    const text = isLive ? `实时存档 · ${sourceView.timestampText}` : `上次 tick · ${sourceView.timestampText}`;
    return headerTitle(text, sourceView, isLive);
  };
  const section = (zoneId, lines) => [
    zoneTitle(zoneId, selected(zoneId)),
    ...lines,
  ];
  const chainFor = sourceView => {
    const snapshot = sourceView && sourceView.snapshot;
    const chain = snapshot ? buildGoalChain(snapshot) : [];
    return summarizeChain(chain, chainLines);
  };
  const completed = sourceView => {
    const chain = sourceView && sourceView.snapshot ? buildGoalChain(sourceView.snapshot) : [];
    return `${chain.filter(s => s.state === 'done').length}/${chain.length}`;
  };

  const leftSections = {
    action: ensureCount(section('action', buildActionLines(view.live)), 4),
    progress: ensureCount(section('progress', buildProgressLines(view.live)), 4),
    chain: [zoneTitle('chain', selected('chain'), ` · ${completed(view.live)}`), ...chainFor(view.live)],
    supplies: ensureCount(section('supplies', buildSupplyLines(view.live)), 3),
  };
  const rightSections = {
    action: ensureCount(section('action', buildActionLines(view.tick)), 4),
    progress: ensureCount(section('progress', buildProgressLines(view.tick)), 4),
    chain: [zoneTitle('chain', selected('chain'), ` · ${completed(view.tick)}`), ...chainFor(view.tick)],
    supplies: ensureCount(section('supplies', buildSupplyLines(view.tick)), 3),
  };
  for (const key of Object.keys(leftSections)) {
    leftSections[key] = leftSections[key].map(entry => clipLine(entry, leftBudget));
    rightSections[key] = rightSections[key].map(entry => clipLine(entry, rightBudget));
  }

  const alertTone = worstTone(view.alerts.map(a => toneOfSeverity(a.severity)), 'ok');
  const alertText = view.alerts.map(a => a.text).join('  ·  ');
  const schedulerTone = worstTone([
    toneOfSeverity(view.scheduler.severity),
    ...(view.scheduler.lastRunOk === false ? ['error'] : []),
  ], view.scheduler.severity === 'ok' ? 'ok' : 'muted');
  const header = [
    clipLine(line('MELVOR2GUARD · 值守观察台 · TUI 托管', 'title'), fullBudget),
    clipLine(line(`${selected('tick') ? '▶' : ' '} [1] 值守 / tick · ${schedulerLine(view)}`, schedulerTone), fullBudget),
    clipLine(line(`${alertTone === 'ok' ? '✓' : '⚠'} ${alertText}`, alertTone), fullBudget),
  ];
  const left = {
    header: clipLine(columnTitle(view.live, true), leftBudget),
    ...leftSections,
  };
  const right = {
    header: clipLine(columnTitle(view.tick, false), rightBudget),
    ...rightSections,
  };
  const historyBody = buildHistoryPreviewLines(view).map(entry => clipLine(entry, fullBudget));
  const history = [clipLine(zoneTitle('history', selected('history'), ' · 最近 3 条 tick'), fullBudget), ...historyBody];
  return { header, left, right, history, budgets: { left: leftBudget, right: rightBudget, full: fullBudget }, heights: { columnsHeight, chainHeight, chainLines } };
}

function pushSection(lines, title) {
  if (lines.length > 0) lines.push(line(''));
  lines.push(line(`━━ ${title} ━━`, 'title'));
}

function pretty(value, emptyText = '无') {
  if (value === null || value === undefined) return [emptyText];
  if (typeof value === 'string') return value.split(/\r?\n/);
  try {
    return JSON.stringify(value, null, 2).split(/\r?\n/);
  } catch (_) {
    return [String(value)];
  }
}

function pushPretty(lines, label, value, tone = 'default', emptyText = '无') {
  lines.push(line(`${label}:`, tone));
  for (const text of pretty(value, emptyText)) lines.push(line(`  ${text}`, tone));
}

function sourceHeading(sourceView) {
  return sourceView.source === 'live'
    ? `实时存档（${sourceView.timestampText}）`
    : `上次 tick（${sourceView.timestampText}）`;
}

function pushSourceUnavailable(lines, sourceView) {
  if (sourceView.state === 'loading') {
    lines.push(line('正在读取实时快照…', 'muted'));
  } else if (sourceView.state === 'error') {
    lines.push(line(`读取/解析失败：${sourceView.error || '未知错误'}`, 'error'));
  } else if (sourceView.state === 'missing') {
    lines.push(line('尚无 tick 快照（.runtime/status.json 不存在）', 'muted'));
  } else {
    lines.push(line('—', 'muted'));
  }
}

function pushActionDetail(lines, sourceView) {
  pushSection(lines, sourceHeading(sourceView));
  const snapshot = sourceView.snapshot;
  if (!snapshot) {
    pushSourceUnavailable(lines, sourceView);
    return;
  }
  lines.push(line(`阶段判定: ${snapshot.mode || '—'}`, 'default'));
  lines.push(line(`说明: ${snapshot.message || '—'}`, snapshot.blocked ? 'error' : 'default'));
  const active = snapshot.active || {};
  lines.push(line(`当前动作: ${active.entity || ''}${active.action ? `${active.entity ? ' / ' : ''}${active.action}` : ''}${!active.entity && !active.action ? '—（空闲）' : ''}`, 'default'));
  pushPretty(lines, '下一步行动（pending / action）', snapshot.pending ?? snapshot.action ?? null);
  pushPretty(lines, '阻塞（blocked）', snapshot.blocked ?? null, snapshot.blocked ? 'error' : 'default');
  pushPretty(lines, '弹药（ammo）', snapshot.ammo ?? null);
  lines.push(line(`存档: 时间 ${snapshot.save_time || '—'} · 年龄 ${snapshot.save_age_s ?? '—'} 秒 · 游戏窗口 ${snapshot.game_alive === true ? '在线' : snapshot.game_alive === false ? '不在' : '未知'}`, 'muted'));
  if (sourceView.source === 'tick' && snapshot.last_result) {
    pushPretty(lines, '上次 tick 执行结果（last_result）', snapshot.last_result);
  }
}

function pushProgressDetail(lines, sourceView) {
  pushSection(lines, sourceHeading(sourceView));
  const snapshot = sourceView.snapshot;
  if (!snapshot) {
    pushSourceUnavailable(lines, sourceView);
    return;
  }
  for (const entry of buildProgressLines({ ...sourceView, state: 'ok' })) lines.push(entry);
  const goal = snapshot.goal || {};
  if (goal.stage === 'error' || snapshot.mode === 'error') {
    lines.push(line(`异常: ${goal.error || snapshot.message || '—'}`, 'error'));
  }
  lines.push(line('— 完整目标链 —', 'title'));
  const chain = buildGoalChain(snapshot);
  if (chain.length === 0) {
    lines.push(line('未设置目标', 'muted'));
  } else {
    for (const stage of chain) {
      lines.push(line(`${stageMarker(stage.state)} ${stage.detail}`, stageTone(stage.state)));
    }
  }
  if (goal.completed && goal.completed.length > 0) {
    lines.push(line(`已完成阶段数: ${goal.completed.length}`, 'muted'));
  }
  const skills = snapshot.skills && typeof snapshot.skills === 'object' ? Object.entries(snapshot.skills) : [];
  if (skills.length > 0) {
    lines.push(line('— 技能等级表（存档原始顺序）—', 'title'));
    for (const [name, level] of skills) lines.push(line(`  ${name}: ${level}`, 'default'));
  } else {
    lines.push(line('技能等级表: 无数据', 'muted'));
  }
}

function pushChainDetail(lines, sourceView) {
  pushSection(lines, sourceHeading(sourceView));
  const snapshot = sourceView.snapshot;
  if (!snapshot) {
    pushSourceUnavailable(lines, sourceView);
    return;
  }
  const chain = buildGoalChain(snapshot);
  if (chain.length === 0) {
    lines.push(line('未设置目标', 'muted'));
    return;
  }
  lines.push(line(`共 ${chain.length} 阶段 · 已完成 ${chain.filter(s => s.state === 'done').length} 阶段`, 'muted'));
  chain.forEach((stage, index) => {
    lines.push(line(`${index + 1}. ${stageMarker(stage.state)} ${stage.detail}`, stageTone(stage.state)));
    if (stage.raw && stage.raw.fallback) {
      // The next stage is listed separately; no need to duplicate the fallback text.
    }
  });
  const goal = snapshot.goal || {};
  if (goal.fallback && typeof goal.fallback === 'string') lines.push(line(`保底摘要: ${goal.fallback}`, 'muted'));
  if (goal.is_fallback) lines.push(line('当前处于保底阶段（is_fallback=true）', 'warn'));
}

function formatSupplyDetailItem(item, index) {
  const ok = supplyOk(item);
  const status = ok ? '✓ 达标' : '✗ 不足';
  const parts = [`${index + 1}. ${status} · ${item.label || item.id || '—'}`];
  parts.push(`现有 ${formatNumber(item.have)} / 需求 ${formatNumber(item.need)}`);
  if (item.kind) parts.push(`kind=${item.kind}`);
  if (item.auto) parts.push('auto');
  if (item.derived) parts.push('derived');
  if (item.target) parts.push(`target=${item.target}`);
  const head = line(parts.join(' · '), ok ? 'ok' : 'warn');
  const out = [head];
  if (Array.isArray(item.needs) && item.needs.length > 0) out.push(line(`   依赖: ${item.needs.join(', ')}`, 'muted'));
  return out;
}

function pushSuppliesDetail(lines, sourceView) {
  pushSection(lines, sourceHeading(sourceView));
  const snapshot = sourceView.snapshot;
  if (!snapshot) {
    pushSourceUnavailable(lines, sourceView);
    return;
  }
  const supplies = Array.isArray(snapshot.supplies) ? snapshot.supplies : [];
  if (supplies.length === 0) {
    lines.push(line('无补给规则', 'muted'));
  } else {
    for (let i = 0; i < supplies.length; i += 1) {
      for (const entry of formatSupplyDetailItem(supplies[i], i)) lines.push(entry);
      lines.push(line(''));
    }
    if (lines[lines.length - 1] && lines[lines.length - 1].text === '') lines.pop();
  }
  pushPretty(lines, '弹药（ammo）', snapshot.ammo ?? null);
}

function pushHistoryDetail(lines, view) {
  pushSection(lines, '最近 50 条 tick 历史（.runtime/history.md）');
  if (view.history.error) {
    lines.push(line(`历史读取失败：${view.history.error}`, 'error'));
  } else if (view.history.parsed.length === 0) {
    lines.push(line('暂无 tick 历史记录', 'muted'));
  } else {
    for (const entry of view.history.parsed) {
      const tone = /FAIL|异常|blocked|error/i.test(entry.raw) ? 'warn' : 'default';
      lines.push(line(entry.raw || '—', tone));
    }
  }
  pushSection(lines, '当前实时读取错误');
  if (view.liveMeta && view.liveMeta.status === 'error') {
    lines.push(line(`实时快照读取失败：${view.liveMeta.error || '未知错误'}`, 'error'));
    if (view.liveMeta.lastSuccessAt) lines.push(line(`仍在显示上次成功的实时快照（${formatClock(view.liveMeta.lastSuccessAt)}）`, 'muted'));
    lines.push(line(`最近尝试: ${formatClock(view.liveMeta.lastAttemptAt)} · 每 5 秒自动重试`, 'muted'));
  } else {
    lines.push(line('当前没有实时读取错误', 'muted'));
  }
  pushSection(lines, '最近 tick 错误（status.last_error）');
  const tickSnapshot = view.tick && view.tick.snapshot;
  pushPretty(lines, 'last_error', tickSnapshot && tickSnapshot.last_error ? tickSnapshot.last_error : null, 'error');
  pushSection(lines, '失败标记（.runtime/fail.json）');
  if (view.failError) lines.push(line(`读取失败：${view.failError}`, 'error'));
  else if (view.failText) for (const text of view.failText.split(/\r?\n/)) lines.push(line(text, 'warn'));
  else lines.push(line('无（fail.json 不存在或为空）', 'muted'));
  pushSection(lines, '自动修复记录（.runtime/auto_repair.json）');
  if (view.autoRepairError) lines.push(line(`读取失败：${view.autoRepairError}`, 'error'));
  else pushPretty(lines, 'auto_repair', view.autoRepair ?? null);
  lines.push(line('说明：历史旧错不会作为首屏当前告警；这里完整列出。', 'muted'));
}

function pushTickDetail(lines, view) {
  pushSection(lines, '当前告警');
  for (const alert of view.alerts) {
    lines.push(line(`${alert.severity === 'ok' ? '✓' : alert.severity === 'warn' ? '⚠' : '✗'} ${alert.text}`, toneOfSeverity(alert.severity)));
  }
  pushSection(lines, '值守 / tick 状态');
  lines.push(line(describeScheduler(view.scheduler), toneOfSeverity(view.scheduler.severity)));
  if (view.scheduler.reason) lines.push(line(`原因: ${view.scheduler.reason}`, view.scheduler.severity === 'error' ? 'error' : 'warn'));
  lines.push(line(`状态判定: ${view.scheduler.code} · 心跳超时阈值 ${Math.round(view.scheduler.timeoutMs / 1000)} 秒 · 轮询间隔 ${view.scheduler.intervalSec} 秒`, 'muted'));
  if (view.scheduler.heartbeatMs !== null) {
    lines.push(line(`最近心跳: ${formatDateTime(view.scheduler.heartbeatMs)}（${formatAge(view.scheduler.heartbeatAgeMs)}前）`, 'muted'));
  }
  if (view.scheduler.lock) {
    const lock = view.scheduler.lock;
    lines.push(line(`tick 锁: ${lock.active ? `执行中（${Math.round(lock.ageMs / 1000)} 秒）` : lock.stale ? `已过期（${Math.round(lock.ageMs / 1000)} 秒）` : '无'}`, lock.stale ? 'warn' : 'muted'));
  }
  pushSection(lines, '调度器原始状态（.runtime/scheduler.json）');
  pushPretty(lines, 'scheduler', view.scheduler.state ?? null);
  pushSection(lines, '实时存档快照状态');
  pushPretty(lines, 'live_meta', view.liveMeta ?? null);
  pushSection(lines, '上次 tick 快照时间');
  lines.push(line(`status.json 更新: ${view.tick.snapshot ? (view.tick.snapshot.updated || '—') : '不可用'}`, 'muted'));
}

export function buildDetailLines(view, zoneId) {
  const lines = [];
  if (zoneId === 'tick') {
    pushTickDetail(lines, view);
  } else if (zoneId === 'history') {
    pushHistoryDetail(lines, view);
  } else if (zoneId === 'action') {
    pushActionDetail(lines, view.live);
    pushActionDetail(lines, view.tick);
  } else if (zoneId === 'progress') {
    pushProgressDetail(lines, view.live);
    pushProgressDetail(lines, view.tick);
  } else if (zoneId === 'chain') {
    pushChainDetail(lines, view.live);
    pushChainDetail(lines, view.tick);
  } else if (zoneId === 'supplies') {
    pushSuppliesDetail(lines, view.live);
    pushSuppliesDetail(lines, view.tick);
  }
  return lines;
}

export function buildFooterLine({ width = 120, height = 30, refreshing = false, notice = '' } = {}) {
  const parts = [];
  if (width < 100 || height < 30) parts.push('窗口过小：方向键/滚轮滚动总览，Enter 看详情');
  if (notice) parts.push(String(notice));
  parts.push('Tab/Shift+Tab/1-6 选择 · Enter/点击 详情 · ↑↓/jk 滚动 · r 刷新 · q 退出（停止值守）');
  if (refreshing) parts.push('⟳ 刷新中…');
  return line(clipText(parts.join(' · '), Math.max(10, width)), notice ? 'warn' : 'muted');
}

export function schedulerStatusView(schedulerState, options = {}) {
  return buildSchedulerView(schedulerState, options);
}

export function parseHistoryTimestamp(entry) {
  return parseClock(entry && entry.time);
}
