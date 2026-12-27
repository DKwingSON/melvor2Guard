'use strict';
/**
 * Deterministic startup checks for the stdio MCP server.
 *
 * The MCP server must run as an interactive Windows user process on the same
 * machine (and, when the game is running, the same desktop session) as the
 * local Melvor save/window. A host that runs in a service session, a different
 * Windows session, or without access to this user's save must fail fast.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const core = require('../core');

let apis = null;

function loadApis() {
  if (apis) return apis;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  apis = {
    ProcessIdToSessionId: kernel32.func(
      'bool __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *sid)',
    ),
    GetWindowThreadProcessId: user32.func(
      'uint32 __stdcall GetWindowThreadProcessId(uintptr hwnd, _Out_ uint32 *pid)',
    ),
    GetProcessWindowStation: user32.func(
      'uintptr __stdcall GetProcessWindowStation()',
    ),
    GetUserObjectInformationW: user32.func(
      'bool __stdcall GetUserObjectInformationW(uintptr hObj, int nIndex, ' +
      '_Out_ uint16_t *pvInfo, uint32 nLength, _Out_ uint32 *lpnLengthNeeded)',
    ),
  };
  return apis;
}

function sessionIdOf(pid) {
  const api = loadApis();
  const sid = [0];
  if (!api.ProcessIdToSessionId(pid, sid)) {
    throw new Error(`ProcessIdToSessionId 失败（pid ${pid}）`);
  }
  return Number(sid[0]);
}

function processIdOfWindow(hwnd) {
  const api = loadApis();
  const pid = [0];
  api.GetWindowThreadProcessId(hwnd, pid);
  if (!pid[0]) throw new Error('GetWindowThreadProcessId 未返回进程 ID');
  return Number(pid[0]);
}

function windowStationName() {
  const api = loadApis();
  const buf = Buffer.alloc(512);
  const needed = [0];
  const ok = api.GetUserObjectInformationW(
    api.GetProcessWindowStation(), 2, buf, buf.length, needed,
  );
  if (!ok) throw new Error('GetUserObjectInformationW 失败');
  return buf.toString('utf16le').replace(/\0.*$/, '');
}

function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/** Enumerate Melvor processes across all Windows sessions (needs tasklist.exe). */
function listMelvorProcesses() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const tasklist = path.join(systemRoot, 'System32', 'tasklist.exe');
  const output = execFileSync(tasklist, ['/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const processes = [];
  for (const line of String(output).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (!cols[0] || !/^melvor/i.test(cols[0])) continue;
    const pid = Number(cols[1]);
    const sessionId = Number(cols[3]);
    if (Number.isFinite(pid) && Number.isFinite(sessionId)) {
      processes.push({ name: cols[0], pid, session_id: sessionId });
    }
  }
  return processes;
}

function classifyMelvorProcesses(processes, ownSession) {
  const same = [];
  const other = [];
  for (const proc of processes || []) {
    if (proc.session_id === ownSession) same.push(proc);
    else other.push(proc);
  }
  return { same_session: same, other_sessions: other };
}

function evaluateWindowlessProcesses(processes, ownSession) {
  const errors = [];
  const warnings = [];
  const { same_session: same, other_sessions: other } = classifyMelvorProcesses(processes, ownSession);
  if (other.length) {
    const detail = other.map(p => `${p.name} PID ${p.pid} Session ${p.session_id}`).join('、');
    errors.push(`发现 Melvor 进程运行在其他 Windows 会话（${detail}），当前会话没有对应的 Melvor 窗口`);
  } else if (same.length) {
    warnings.push('当前会话有 Melvor 进程但未发现可见窗口；按同会话处理');
  } else {
    warnings.push('当前会话未发现 Melvor 窗口或进程；按游戏未运行处理，仅完成交互会话校验');
  }
  return { errors, warnings };
}

function verifyStartup() {
  const checks = { platform: process.platform, node: process.versions.node };
  const errors = [];
  const warnings = [];

  if (process.platform !== 'win32') {
    errors.push(`仅支持 Windows，当前平台为 ${process.platform}`);
  }
  const nodeMajor = Number(String(process.versions.node).split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 20) {
    errors.push(`需要 Node.js >= 20，当前为 ${process.versions.node}`);
  }

  if (process.platform === 'win32') {
    let ownSession = null;
    try {
      ownSession = sessionIdOf(process.pid);
      checks.session_id = ownSession;
      if (!(ownSession > 0)) {
        errors.push(`MCP 服务运行在非交互会话（Session ${ownSession}）`);
      }
    } catch (e) {
      errors.push(`无法获取服务会话 ID：${e && e.message ? e.message : e}`);
    }

    try {
      const ws = windowStationName();
      checks.window_station = ws;
      if (ws !== 'WinSta0') {
        errors.push(`MCP 服务不在交互式窗口站 WinSta0（当前 ${ws}）`);
      }
    } catch (e) {
      errors.push(`无法核验窗口站：${e && e.message ? e.message : e}`);
    }

    try {
      const winio = require('../winio');
      const hwnd = winio.findWindow();
      checks.game_window_found = Boolean(hwnd);
      if (hwnd) {
        const gamePid = processIdOfWindow(hwnd);
        const gameSession = sessionIdOf(gamePid);
        checks.game_pid = gamePid;
        checks.game_session_id = gameSession;
        if (ownSession !== null && gameSession !== ownSession) {
          errors.push(`Melvor 窗口在 Session ${gameSession}，MCP 服务在 Session ${ownSession}，不在同一桌面会话`);
        }
      } else {
        if (ownSession !== null) {
          const processes = listMelvorProcesses();
          checks.melvor_processes = processes;
          const evaluated = evaluateWindowlessProcesses(processes, ownSession);
          errors.push(...evaluated.errors);
          warnings.push(...evaluated.warnings);
        } else {
          warnings.push('当前会话未发现 Melvor 窗口，且无法获取服务会话 ID，无法核验跨会话进程');
        }
      }
    } catch (e) {
      errors.push(`无法核验 Melvor 窗口会话：${e && e.message ? e.message : e}`);
    }

    try {
      const save = core.findSave();
      checks.save = save || null;
      if (!save) {
        errors.push('当前用户环境找不到 Melvor 存档（%APPDATA%\\Games By Malcs\\Melvor Idle 2）');
      } else {
        fs.accessSync(save, fs.constants.R_OK);
      }
    } catch (e) {
      checks.save_error = String(e && e.message ? e.message : e);
      errors.push(`Melvor 存档不可读：${e && e.message ? e.message : e}`);
    }
  }

  return { ok: errors.length === 0, checks, errors, warnings };
}

function requireStartup() {
  const result = verifyStartup();
  if (!result.ok) {
    const err = new Error(`MCP 启动前置校验失败：\n- ${result.errors.join('\n- ')}`);
    err.code = 'MCP_PREFLIGHT_FAILED';
    err.result = result;
    throw err;
  }
  return result;
}

module.exports = {
  loadApis,
  sessionIdOf,
  processIdOfWindow,
  windowStationName,
  parseCsvLine,
  listMelvorProcesses,
  classifyMelvorProcesses,
  evaluateWindowlessProcesses,
  verifyStartup,
  requireStartup,
};
