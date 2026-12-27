'use strict';
/**
 * Bounded self-repair for the on-demand guard tick. Node.js port of
 * scripts/self_repair.py.
 *
 * The Node.js script guard invokes `tick` every 60 seconds. Before planning,
 * this module scans newly appended errors in `.runtime/tick.log` and applies only
 * known-safe repairs:
 *
 * * a stale/non-canonical `equip_ammo` override: restore the canonical
 *   official-icon selection flow. Never downgrade to fixed first-cell blind
 *   clicks or legacy colour heuristics.
 * * `pick_icon_cell` / legacy `pick_blue_cell` failures: record for
 *   diagnostics/retry; do not guess at an unsafe fallback.
 * * unknown exceptions: record them for diagnostics; never guess at UI clicks.
 *
 * Never sends input, touches game files, changes goals/plans/tasks, or deletes
 * logs. Corrupt or unrecognised conditions stay recorded for a human.
 */
const fs = require('node:fs');
const path = require('node:path');
const { nowStr, deepCopy } = require('./util');

const S = module.exports = {};
S.HERE = __dirname;
S.ROOT = path.dirname(S.HERE);
S.STATE = path.join(S.ROOT, '.runtime');
S.TICK_LOG = path.join(S.STATE, 'tick.log');
S.REPAIR_STATE = path.join(S.STATE, 'auto_repair.json');
S.FAIL = path.join(S.STATE, 'fail.json');
S.DATA_UI_MAP = path.join(S.ROOT, 'data', 'ui_map.json');

const CAPTURE_MARKERS = [
  'pick_icon_cell',
  '未识别到官方图标',
  '官方图标匹配区分度不足',
  '缺少官方图标模板',
  '读取官方图标模板失败',
  'pick_blue_cell',
  '未识别到蓝羽箭矢单元格',
  '未识别到蓝羽箭矢',
];
const ICON_VISUAL_OPS = ['pick_icon'];
// Node exception lines look like "TypeError: ..." / "Error: ..." / "ValueError: ...".
// Accept plain "Error" as well (the Python regex required a *Error suffix longer than 1 char).
const ERROR_LINE = /^((?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception))\s*:\s*(.+)$/;

function readJson(file, def = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return def;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8');
  fs.renameSync(tmp, file);
}

function emptyState() {
  return {
    updated: null,
    tick_log_offset: 0,
    detected_total: 0,
    repair_total: 0,
    needs_attention_total: 0,
    last_detection: null,
    last_repair: null,
    last_run: null,
  };
}

function loadState() {
  const state = readJson(S.REPAIR_STATE, null);
  if (!state || typeof state !== 'object' || Array.isArray(state)) return emptyState();
  return { ...emptyState(), ...state };
}

/** Extract exception blocks from a bounded log chunk. */
function extractErrors(text) {
  const lines = String(text || '').split(/\r\n|\n|\r/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const m = ERROR_LINE.exec(raw.trim());
    if (!m) continue;
    let start = i;
    const lower = Math.max(0, i - 40);
    while (start > lower) {
      start -= 1;
      if (lines[start].trim().startsWith('Traceback (most recent call last):')) break;
    }
    out.push({
      type: m[1],
      message: m[2].trim(),
      context: lines.slice(start, i + 1).join('\n'),
    });
  }
  return out;
}

function isCaptureError(err) {
  const context = (err || {}).context || '';
  return CAPTURE_MARKERS.some(marker => context.includes(marker));
}

function usesVisualPick(playbook) {
  const steps = (playbook || {}).steps || [];
  return steps.some(step => (step || {}).op && ICON_VISUAL_OPS.includes(step.op) && step.item);
}

function canonicalEquipPlaybook() {
  const base = readJson(S.DATA_UI_MAP, {}) || {};
  const ranged = ((base.playbooks || {}).ranged) || null;
  return ranged && ranged.equip ? ranged : null;
}

/**
 * Restore the canonical blue-pixel equip_ammo when a stale local override
 * points at the unsafe fixed-first-cell flow (in memory only).
 * Returns [changed, detail].
 */
function ensureCanonicalEquip(uiMap) {
  const pbs = (uiMap || {}).playbooks;
  if (!pbs || typeof pbs !== 'object' || Array.isArray(pbs)) return [false, 'missing_playbooks'];
  const current = pbs.ranged && pbs.ranged.equip;
  if (current && usesVisualPick(current)) return [false, 'already_safe'];
  const canonical = canonicalEquipPlaybook();
  if (!canonical || !usesVisualPick(canonical.equip)) return [false, 'canonical_not_safe'];
  if (!pbs.ranged) {
    pbs.ranged = deepCopy(canonical);
  } else {
    pbs.ranged.equip = deepCopy(canonical.equip);
  }
  return [true, current ? 'replaced_unsafe_non_visual' : 'restored_missing'];
}

function canonicalEquipActive(uiMap) {
  const ranged = (((uiMap || {}).playbooks || {}).ranged) || {};
  const pb = ranged.equip;
  return Boolean(pb) && usesVisualPick(pb);
}

function archiveLegacyEquipFailure(now, state) {
  if (state.legacy_equip_failure_archived) return null;
  const fail = readJson(S.FAIL, null);
  if (!fail || typeof fail !== 'object' || Array.isArray(fail)) return null;
  if (!['equip_ammo', 'ranged'].includes(fail.playbook) ||
      !String(fail.reason || '').includes('弹药未增加')) return null;
  const backup = S.FAIL + '.pre-visual-pick-fix.bak';
  try {
    if (fs.existsSync(backup)) fs.unlinkSync(backup);
    fs.renameSync(S.FAIL, backup);
  } catch (e) {
    return null;
  }
  state.legacy_equip_failure_archived = true;
  return {
    t: now,
    kind: 'legacy_bad_equip_failure',
    action: 'archive_fail_marker',
    ok: true,
    detail: '已一次性归档旧固定首格盲选留下的装弹失败计数，允许蓝格识别方案重试',
  };
}

/** Apply safe fixes and scan new error logs. Never raises by design. */
function preflight(uiMap, now = null) {
  const ts = now || nowStr();
  let state = loadState();
  const repairs = [];
  const detected = [];
  try {
    const [changed, why] = ensureCanonicalEquip(uiMap);
    if (changed) {
      repairs.push({
        t: ts,
        kind: 'equip_ammo_visual_pick',
        action: why,
        ok: true,
        detail: '已恢复官方图标识别的装弹方案，移除固定首格盲选和旧蓝格启发式',
      });
    }
    const canonicalActive = canonicalEquipActive(uiMap);

    const size = fs.existsSync(S.TICK_LOG) ? fs.statSync(S.TICK_LOG).size : 0;
    let offset = state.tick_log_offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > size) offset = 0;
    let chunk = '';
    if (size > offset) {
      const buf = Buffer.alloc(size - offset);
      const fd = fs.openSync(S.TICK_LOG, 'r');
      try {
        fs.readSync(fd, buf, 0, buf.length, offset);
      } finally {
        fs.closeSync(fd);
      }
      chunk = buf.toString('utf8');
    }
    state.tick_log_offset = size;

    // One record per distinct exception signature in this chunk.
    const unique = new Map();
    for (const err of extractErrors(chunk)) {
      unique.set(`${err.type}\u0000${err.message}`, err);
    }
    for (const err of unique.values()) {
      const capture = isCaptureError(err);
      const sig = `${err.type}: ${err.message}`;
      let ok;
      let record;
      if (capture) {
        ok = false;
        const legacyBlue = /pick_blue_cell|蓝羽箭矢/.test(err.context || '');
        record = {
          t: ts,
          kind: legacyBlue ? 'pick_blue_capture' : 'pick_icon_capture',
          error: sig,
          action: 'record_only',
          ok: false,
          detail: canonicalActive
            ? (legacyBlue
              ? '旧蓝格识别失败，保留记录等待下一轮重试/人工排查；不会再降级为固定首格盲选'
              : '官方图标抓图/匹配失败，保留记录等待下一轮重试/人工排查；绝不盲点物品格')
            : '装弹方案不是规范的官方图标识别流程，需人工检查',
        };
      } else {
        ok = false;
        record = {
          t: ts,
          kind: 'unhandled_exception',
          error: sig,
          action: 'record_only',
          ok: false,
          detail: '非已知可自愈错误，保留现场；由下一轮重试或人工排查',
        };
      }
      detected.push(record);
      state.last_detection = record;
      if (ok) {
        repairs.push(record);
        state.repair_total = (state.repair_total || 0) + 1;
      } else {
        state.needs_attention_total = (state.needs_attention_total || 0) + 1;
      }
    }
    if (detected.length) {
      state.detected_total = (state.detected_total || 0) + detected.length;
    }

    if (canonicalActive) {
      const archived = archiveLegacyEquipFailure(ts, state);
      if (archived) {
        repairs.push(archived);
        state.repair_total = (state.repair_total || 0) + 1;
      }
    }

    if (repairs.length) state.last_repair = repairs[repairs.length - 1];
    state.updated = ts;
    state.last_run = {
      t: ts,
      new_log_bytes: Math.max(0, size - offset),
      detected: detected.length,
      repairs: repairs.map(r => r.kind),
    };
    writeJson(S.REPAIR_STATE, state);
  } catch (exc) {
    state = loadState();
    state.updated = ts;
    state.last_run = {
      t: ts,
      error: `${exc && exc.name ? exc.name : 'Error'}: ${exc && exc.message ? exc.message : exc}`,
      detected: detected.length,
      repairs: repairs.map(r => r.kind),
    };
    try {
      writeJson(S.REPAIR_STATE, state);
    } catch (e) {
      // self-repair must never take the guard down
    }
  }
  return { detected, repairs, state };
}

Object.assign(S, {
  CAPTURE_MARKERS, VISUAL_OPS: ICON_VISUAL_OPS,
  extractErrors, isCaptureError, usesVisualPick, canonicalEquipPlaybook,
  ensureCanonicalEquip, canonicalEquipActive, loadState, preflight,
});
