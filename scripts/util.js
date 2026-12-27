'use strict';
/** Small shared helpers used by every Node module. */
const fs = require('node:fs');

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Local timestamp formatted as YYYY-MM-DD HH:MM:SS (matches the old Python output). */
function nowStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatTimestamp(ms) {
  return nowStr(new Date(ms));
}

function readJson(file, def = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return def;
  }
}

function writeJson(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8');
  fs.renameSync(tmp, file);
}

/** Synchronous sleep (the guard is a straight-line synchronous script like the old Python one). */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Number(ms) || 0));
}

function deepCopy(obj) {
  return structuredClone(obj);
}

function round(x, digits = 0) {
  const f = 10 ** digits;
  return Math.round(Number(x) * f) / f;
}

module.exports = { nowStr, formatTimestamp, readJson, writeJson, sleepSync, deepCopy, round };
