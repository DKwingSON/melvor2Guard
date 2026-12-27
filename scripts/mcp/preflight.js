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
        warnings.push('当前会话未发现 Melvor 窗口；已通过交互会话校验，游戏启动后再按同会话窗口校验');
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
  verifyStartup,
  requireStartup,
};
