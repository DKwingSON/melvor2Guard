'use strict';
/**
 * Windows built-in OCR helper for dynamic UI text recognition.
 *
 * Used by loadout dropdowns: the target label is found from screenshot text
 * instead of relying on a fixed row index/coordinate.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const winio = require('./winio');

const ROOT = path.dirname(__dirname);
const PS_SCRIPT = path.join(__dirname, 'ui_ocr.ps1');

function powershellPath() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const full = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(full) ? full : 'powershell.exe';
}

function normalizeText(text) {
  return String(text || '').replace(/\s+/g, '');
}

function parseLines(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    return parsed ? [parsed] : [];
  } catch (e) {
    // PowerShell may emit one JSON object per line even for a single result.
    return raw.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch (e2) { return null; }
    }).filter(Boolean);
  }
}

function findTextInLines(lines, text, options = {}) {
  const wanted = normalizeText(text);
  if (!wanted) return null;
  const candidates = [];
  for (const line of lines || []) {
    const got = normalizeText(line && line.text);
    // Card icons are occasionally OCR'd as leading punctuation (e.g.
    // "，刺痛之巢"). Strip that decoration for prefix matching, while still
    // anchoring at the start so "树人" cannot match "橡树人".
    const prefixText = got.replace(/^[^\p{L}\p{N}]+/u, '');
    const matched = options.prefix ? prefixText.startsWith(wanted)
      : (options.contains ? got.includes(wanted) : got === wanted);
    if (!matched) continue;
    const words = (line.words || []).filter(w => w && Number.isFinite(Number(w.x)) && Number.isFinite(Number(w.y)));
    if (!words.length) continue;
    const minX = Math.min(...words.map(w => Number(w.x)));
    const maxX = Math.max(...words.map(w => Number(w.x) + Number(w.w || 0)));
    const minY = Math.min(...words.map(w => Number(w.y)));
    const maxY = Math.max(...words.map(w => Number(w.y) + Number(w.h || 0)));
    candidates.push({
      text: line.text,
      cx: Math.round((minX + maxX) / 2),
      cy: Math.round((minY + maxY) / 2),
    });
  }
  if (!candidates.length) return null;
  // Header may repeat the current name; rows are lower in the dropdown.
  return candidates.sort((a, b) => b.cy - a.cy)[0];
}

async function main(argv) {
  const text = argv.includes('--query') ? argv[argv.indexOf('--query') + 1] : '';
  const regionRaw = argv.includes('--region') ? argv[argv.indexOf('--region') + 1] : '';
  const scaleRaw = argv.includes('--scale') ? argv[argv.indexOf('--scale') + 1] : '3';
  const region = String(regionRaw).split(',').map(Number);
  const scale = Math.max(1, Math.min(6, Number(scaleRaw) || 3));
  if (!text || region.length !== 4 || region.some(v => !Number.isFinite(v)) ||
      region[2] <= 0 || region[3] <= 0) {
    throw new Error('用法：node scripts/ui_ocr.js --query <文字> --region x,y,w,h [--scale 3]');
  }
  const img = winio.printWindow();
  if (!img) throw new Error('Melvor2 窗口未找到');
  const [x, y, w, h] = region.map(v => Math.round(v));
  if (x < 0 || y < 0 || x + w > img.width || y + h > img.height) {
    throw new Error(`OCR 区域越界：${region.join(',')}`);
  }
  const rgb = Buffer.alloc(w * h * 3);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const src = ((y + yy) * img.width + (x + xx)) * 4;
      const dst = (yy * w + xx) * 3;
      rgb[dst] = img.bgra[src + 2];
      rgb[dst + 1] = img.bgra[src + 1];
      rgb[dst + 2] = img.bgra[src];
    }
  }
  const tmp = path.join(ROOT, '.runtime', `ocr_${process.pid}.png`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  try {
    await sharp(rgb, { raw: { width: w, height: h, channels: 3 } })
      .resize(Math.round(w * scale), Math.round(h * scale))
      .png()
      .toFile(tmp);
    const res = spawnSync(powershellPath(), [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT, tmp,
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (res.error) throw new Error(`OCR 执行失败：${res.error.message}`);
    if (res.status !== 0) {
      throw new Error(`OCR 执行失败：${String(res.stderr || res.stdout || '').trim()}`);
    }
    const lines = parseLines(res.stdout);
      const hit = findTextInLines(lines, text, { prefix: argv.includes('--prefix'),
        contains: argv.includes('--contains') });
    if (!hit) {
      const seen = [...new Set(lines.map(l => normalizeText(l.text)).filter(Boolean))].slice(0, 20);
      process.stdout.write(JSON.stringify({ ok: false, error: `OCR 未找到文字：${text}`, seen }));
      return;
    }
    process.stdout.write(JSON.stringify({
      ok: true,
      text,
      x: Math.round(x + hit.cx / scale),
      y: Math.round(y + hit.cy / scale),
    }));
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* best effort */ }
  }
}

function findText(text, region, options = {}) {
  const args = [
    __filename, '--query', String(text), '--region', (region || []).join(','),
    '--scale', String(options.scale || 3),
  ];
  if (options.prefix) args.push('--prefix');
  if (options.contains) args.push('--contains');
  const res = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 45000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) return { ok: false, error: `OCR 执行失败：${res.error.message}` };
  const out = String(res.stdout || '').trim();
  if (res.status !== 0) {
    return { ok: false, error: String(res.stderr || out || 'OCR 执行失败').trim() };
  }
  try {
    return JSON.parse(out);
  } catch (e) {
    return { ok: false, error: `OCR 返回无法解析：${out.slice(0, 200)}` };
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => {
    process.stderr.write(String(e && e.message ? e.message : e) + '\n');
    process.exit(1);
  });
}

module.exports = { findText, findTextInLines, normalizeText };
