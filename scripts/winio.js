'use strict';
/**
 * Lock-screen-safe window capture + background input for Melvor Idle 2 (Godot 4).
 * Node.js port of scripts/winio.py using koffi for the Win32 user32/gdi32 calls.
 *
 * Verified behaviour (from the Python implementation, same Win32 calls):
 *   * PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT) captures the Direct3D12 window
 *     even while the session is locked / covered by LogonUI.
 *   * PostMessage WM_MOUSEMOVE/WM_LBUTTONDOWN/WM_LBUTTONUP clicks are processed by
 *     Godot's WndProc while locked; the real cursor is not moved and focus is not
 *     stolen.
 *   * PostMessage WM_MOUSEWHEEL scrolls list panels (lParam = x,y in window coords,
 *     wParam high word = signed delta, -120 per notch down).
 *
 * Coordinates are window-local pixels (window is 0,0 1920x1080 borderless in the
 * reference setup). No clicks are sent from here unless runSteps() is called.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const koffi = require('koffi');
const { sleepSync, nowStr } = require('./util');
const itemIcons = require('./item_icons');

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');

const WM_MOUSEMOVE = 0x0200;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONDOWN = 0x0204;
const WM_RBUTTONUP = 0x0205;
const WM_MOUSEWHEEL = 0x020A;
const WM_CHAR = 0x0102;
const MK_LBUTTON = 0x0001;
const MK_RBUTTON = 0x0002;

const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const BITMAPINFOHEADER = koffi.struct('BITMAPINFOHEADER', {
  biSize: 'uint32', biWidth: 'long', biHeight: 'long',
  biPlanes: 'uint16', biBitCount: 'uint16', biCompression: 'uint32',
  biSizeImage: 'uint32', biXPelsPerMeter: 'long', biYPelsPerMeter: 'long',
  biClrUsed: 'uint32', biClrImportant: 'uint32',
});
const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(uintptr hwnd, intptr lParam)');

const EnumWindows = user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr lParam)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(uintptr hwnd)');
const GetWindowTextLengthW = user32.func('int __stdcall GetWindowTextLengthW(uintptr hwnd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(uintptr hwnd, uint16_t *str, int maxCount)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(uintptr hwnd, _Out_ RECT *rect)');
const GetWindowDC = user32.func('uintptr __stdcall GetWindowDC(uintptr hwnd)');
const ReleaseDC = user32.func('int __stdcall ReleaseDC(uintptr hwnd, uintptr hdc)');
const PrintWindow = user32.func('bool __stdcall PrintWindow(uintptr hwnd, uintptr hdc, uint32 flags)');
const PostMessageW = user32.func('bool __stdcall PostMessageW(uintptr hwnd, uint32 msg, uintptr wParam, intptr lParam)');

const CreateCompatibleDC = gdi32.func('uintptr __stdcall CreateCompatibleDC(uintptr hdc)');
const CreateCompatibleBitmap = gdi32.func('uintptr __stdcall CreateCompatibleBitmap(uintptr hdc, int w, int h)');
const SelectObject = gdi32.func('uintptr __stdcall SelectObject(uintptr hdc, uintptr obj)');
const GetDIBits = gdi32.func('int __stdcall GetDIBits(uintptr hdc, uintptr hbm, uint32 start, ' +
  'uint32 cLines, void *bits, _Inout_ BITMAPINFOHEADER *bmi, uint32 usage)');
const DeleteObject = gdi32.func('bool __stdcall DeleteObject(uintptr obj)');
const DeleteDC = gdi32.func('bool __stdcall DeleteDC(uintptr hdc)');

/** A captured window frame: raw BGRA pixels (top-down) + PNG writer. */
class ScreenImage {
  constructor(width, height, bgra) {
    this.width = width;
    this.height = height;
    this.bgra = bgra;
  }
  get size() { return [this.width, this.height]; }
  getPixel(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      throw new Error(`pick_blue_cell: 像素坐标越界 (${x}, ${y})`);
    }
    const o = (y * this.width + x) * 4;
    return [this.bgra[o + 2], this.bgra[o + 1], this.bgra[o]];
  }
  /** Write a lossless RGB PNG (no image library needed). */
  savePng(file) {
    fs.writeFileSync(file, encodePng(this.width, this.height, this.bgra));
  }
  save(file) { this.savePng(file); }
}

// ---------------------------------------------------------------- PNG encoder
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, bgra) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[o++] = bgra[i + 2];
      raw[o++] = bgra[i + 1];
      raw[o++] = bgra[i];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // colour type: truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- window utils
function findWindow(titleSub = 'Melvor') {
  const wanted = String(titleSub).toLowerCase();
  const cands = [];
  EnumWindows((hwnd) => {
    if (IsWindowVisible(hwnd)) {
      const n = GetWindowTextLengthW(hwnd);
      if (n) {
        const buf = Buffer.alloc((n + 1) * 2);
        GetWindowTextW(hwnd, buf, n + 1);
        const title = buf.toString('utf16le').replace(/\0+$/, '');
        if (title.toLowerCase().includes(wanted)) cands.push({ hwnd, title });
      }
    }
    return true;
  }, 0);
  if (!cands.length) return null;
  const lower = c => c.title.toLowerCase();
  // Prefer the game window ("Melvor2") over e.g. an Explorer window titled
  // "Melvor2Guard - ..." whose title also contains "melvor".
  const exact = cands.find(c => lower(c) === wanted || lower(c) === 'melvor2');
  if (exact) return exact.hwnd;
  const nonGuard = cands.find(c => !lower(c).includes('guard'));
  if (nonGuard) return nonGuard.hwnd;
  return wanted === 'melvor' ? null : cands[0].hwnd;
}

function windowRect(hwnd) {
  const r = {};
  GetWindowRect(hwnd, r);
  return [r.left, r.top, r.right - r.left, r.bottom - r.top];
}

/** Capture the game window into a ScreenImage; returns null if not found. */
function printWindow(hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) return null;
  const [left, top, w, h] = windowRect(hwnd);
  if (w <= 0 || h <= 0) return null;
  const hdc = GetWindowDC(hwnd);
  const mdc = CreateCompatibleDC(hdc);
  const bmp = CreateCompatibleBitmap(hdc, w, h);
  try {
    SelectObject(mdc, bmp);
    PrintWindow(hwnd, mdc, 2);
    const bi = {
      biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32,
      biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0,
      biClrUsed: 0, biClrImportant: 0,
    };
    const buf = Buffer.alloc(w * h * 4);
    GetDIBits(mdc, bmp, 0, h, buf, bi, 0);
    return new ScreenImage(w, h, buf);
  } finally {
    DeleteObject(bmp);
    DeleteDC(mdc);
    ReleaseDC(hwnd, hdc);
  }
}

function mouseLParam(x, y) {
  return (((Number(y) & 0xffff) << 16) | (Number(x) & 0xffff)) >>> 0;
}

/** Background left click at window-local (x, y). */
function click(x, y, hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) throw new Error('Melvor2 window not found');
  const lp = mouseLParam(x, y);
  PostMessageW(hwnd, WM_MOUSEMOVE, 0, lp);
  sleepSync(50);
  PostMessageW(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp);
  sleepSync(80);
  PostMessageW(hwnd, WM_LBUTTONUP, 0, lp);
}

/** Background right click at window-local (x, y). */
function rclick(x, y, hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) throw new Error('Melvor2 window not found');
  const lp = mouseLParam(x, y);
  PostMessageW(hwnd, WM_MOUSEMOVE, 0, lp);
  sleepSync(50);
  PostMessageW(hwnd, WM_RBUTTONDOWN, MK_RBUTTON, lp);
  sleepSync(80);
  PostMessageW(hwnd, WM_RBUTTONUP, 0, lp);
}

/** Background left-button hold at window-local (x, y) (opens item context menu). */
function longpress(x, y, hold = 0.9, hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) throw new Error('Melvor2 window not found');
  const lp = mouseLParam(x, y);
  PostMessageW(hwnd, WM_MOUSEMOVE, 0, lp);
  sleepSync(80);
  PostMessageW(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp);
  sleepSync(Math.round(Number(hold || 0) * 1000));
  PostMessageW(hwnd, WM_LBUTTONUP, 0, lp);
  sleepSync(250);
}

/** Post WM_CHAR for each character (UTF-16 units) into the focused text field. */
function typeText(text, charGap = 0.1, hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) throw new Error('Melvor2 window not found');
  for (let i = 0; i < String(text).length; i++) {
    const code = String(text).charCodeAt(i);
    PostMessageW(hwnd, WM_CHAR, code, 1);
    sleepSync(Math.round(Number(charGap) * 1000));
  }
}

/**
 * Screenshot and click the cell box whose icon has distinct blue pixels.
 * Returns the clicked box index.
 */
function pickBlueCell(boxes, minPixels = 12, ratio = 2.0) {
  const img = printWindow();
  if (!img) throw new Error('pick_blue_cell: 未找到 Melvor2 窗口');
  const scores = [];
  for (const [x0, y0, x1, y1] of boxes) {
    let n = 0;
    for (let y = y0 + 6; y < y1 - 16; y++) {
      for (let x = x0 + 6; x < x1 - 6; x++) {
        const [r, g, b] = img.getPixel(x, y);
        if (b >= r + 22 && b >= 95 && g >= 70) n += 1;
      }
    }
    scores.push(n);
  }
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  const others = scores.filter((_, i) => i !== best);
  if (scores[best] < minPixels || (others.length && Math.max(...others) * ratio > scores[best])) {
    throw new Error(`pick_blue_cell: 未识别到蓝羽箭矢单元格 scores=[${scores.join(', ')}]`);
  }
  const [x0, y0, x1, y1] = boxes[best];
  click(Math.trunc((x0 + x1) / 2), Math.trunc((y0 + y1) / 2));
  return best;
}

function writeIconMatch(record, image, options) {
  if (options.record === false) return;
  const dir = options.record_dir || path.join(__dirname, '..', '.runtime');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'icon_match.json'), JSON.stringify(record, null, 2), 'utf8');
    if (!record.ok && image) image.savePng(path.join(dir, 'icon_match_fail.png'));
  } catch (e) {
    // Diagnostics must never hide the safe "no match" error.
  }
}

/**
 * Match a known item's official icon against candidate bank cells, click the
 * best cell only when the match is strong and unambiguous, and return its box
 * index. Failure leaves the game untouched and saves diagnostic evidence.
 */
function pickIconCell(boxes, item, options = {}) {
  let image = options.image || null;
  if (!image) {
    try {
      image = typeof options.printWindow === 'function' ? options.printWindow() : printWindow();
    } catch (e) {
      image = null;
    }
  }
  const at = nowStr();
  const minScore = Number(options.min_score ?? itemIcons.DEFAULT_MIN_SCORE);
  const minMargin = Number(options.min_margin ?? itemIcons.DEFAULT_MIN_MARGIN);
  const record = {
    at, item, ok: false, boxes, scores: [], best_index: null, best_score: null,
    second_score: null, margin: null, min_score: minScore, min_margin: minMargin,
    scale_width: null, error: null,
  };
  const fail = (message, extra = {}) => {
    Object.assign(record, extra, { error: message });
    writeIconMatch(record, image, options);
    const e = new Error(message);
    e.code = 'E_ICON_PICK';
    throw e;
  };
  if (!image) fail(`pick_icon_cell: 未找到 Melvor2 窗口，无法识别官方图标 ${item}`);
  let templates;
  try {
    templates = itemIcons.loadTemplates(item);
    if (!templates) {
      fail(`pick_icon_cell: 缺少官方图标模板 ${item}（可先运行 node scripts/item_icons.js fetch ${item}）`);
    }
  } catch (e) {
    if (e && e.code === 'E_ICON_PICK') throw e;
    fail(`pick_icon_cell: 读取官方图标模板失败 ${item}：${e.message || e}`);
  }
  let matched;
  try {
    matched = itemIcons.matchTemplates(image, boxes, templates, {
      coarse_step: options.coarse_step,
    });
  } catch (e) {
    fail(`pick_icon_cell: 图标匹配失败 ${item}：${e.message || e}`);
  }
  Object.assign(record, {
    scores: matched.scores, best_index: matched.best_index,
    best_score: matched.best_score, second_score: matched.second_score,
    margin: matched.margin, scale_width: matched.scale_width,
  });
  if (matched.best_score < minScore) {
    fail(`pick_icon_cell: 未识别到官方图标 ${item} scores=[${matched.scores.join(', ')}] ` +
      `best=${matched.best_score} < ${minScore}`);
  }
  if (boxes.length > 1 && matched.margin !== null && matched.margin < minMargin) {
    fail(`pick_icon_cell: 官方图标匹配区分度不足 ${item} scores=[${matched.scores.join(', ')}] ` +
      `margin=${matched.margin} < ${minMargin}`);
  }
  record.ok = true;
  writeIconMatch(record, image, options);
  const [x0, y0, x1, y1] = boxes[matched.best_index];
  const clickFn = typeof options.click === 'function' ? options.click : click;
  clickFn(Math.trunc((x0 + x1) / 2), Math.trunc((y0 + y1) / 2));
  return matched.best_index;
}

/**
 * Locate the "全部" button in the bank's right-hand panel by its bright,
 * neutral-coloured label. The button fill is green only when the quantity is
 * already maxed and grey otherwise, so colour is not a stable identity; the
 * label position moves with item detail height, so fixed y is not safe either.
 */
function findBankAllButton(image, region = {}) {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height)) {
    throw new Error('bank_equip_all: 截图尺寸无效');
  }
  const x0 = Math.max(0, Math.trunc(Number(region.x0 ?? 1835)));
  const y0 = Math.max(0, Math.trunc(Number(region.y0 ?? 300)));
  const x1 = Math.min(image.width, Math.trunc(Number(region.x1 ?? 1890)));
  const y1 = Math.min(image.height, Math.trunc(Number(region.y1 ?? 760)));
  if (x1 - x0 < 8 || y1 - y0 < 8) throw new Error('bank_equip_all: 按钮搜索区域无效');
  const bgra = Buffer.isBuffer(image.bgra) &&
    image.bgra.length === image.width * image.height * 4 ? image.bgra : null;
  const rgbAt = (x, y) => {
    if (bgra) {
      const o = (y * image.width + x) * 4;
      return [bgra[o + 2], bgra[o + 1], bgra[o]];
    }
    return image.getPixel(x, y);
  };
  const isLabel = (x, y) => {
    const [r, g, b] = rgbAt(x, y);
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    return hi > 150 && lo > 100 && hi - lo < 35;
  };
  const groups = [];
  let cur = null;
  for (let y = y0; y < y1; y++) {
    let minX = Infinity; let maxX = -1; let count = 0;
    for (let x = x0; x < x1; x++) {
      if (!isLabel(x, y)) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      count += 1;
    }
    if (!count) {
      if (cur) { groups.push(cur); cur = null; }
      continue;
    }
    if (!cur) {
      cur = { minX, maxX, minY: y, maxY: y, pixels: count };
    } else {
      minX = Math.min(minX, cur.minX);
      maxX = Math.max(maxX, cur.maxX);
      cur.minX = minX; cur.maxX = maxX; cur.maxY = y; cur.pixels += count;
    }
  }
  if (cur) groups.push(cur);
  for (const g of groups) {
    const cw = g.maxX - g.minX + 1;
    const ch = g.maxY - g.minY + 1;
    // The "全部" label is two glyphs (~26x13 at 1920x1080). Wider labels
    // such as "设为面板图标" and tiny glyph fragments are rejected.
    // A group clipped by the region edge belongs to a longer label starting
    // outside the button column (e.g. “设为面板图标”); never use it.
    if (g.minX <= x0 || g.maxX >= x1 - 1) continue;
    if (cw < 20 || cw > 34 || ch < 10 || ch > 18 || g.pixels < 40) continue;
    return {
      x: g.minX, y: g.minY, width: cw, height: ch, pixels: g.pixels,
      cx: Math.round((g.minX + g.maxX) / 2),
      cy: Math.round((g.minY + g.maxY) / 2),
    };
  }
  throw new Error(`bank_equip_all: 未找到银行装备区的“全部”按钮（区域 ${x0},${y0}-${x1},${y1}）`);
}

/**
 * Click the detected "全部" label, then the equip button at its calibrated
 * relative offset. Both clicks derive from the live label position, so item
 * detail height cannot shift them onto the wrong control.
 */
function bankEquipAll(step = {}, options = {}) {
  const capture = typeof options.printWindow === 'function' ? options.printWindow : printWindow;
  const clickFn = typeof options.click === 'function' ? options.click : click;
  const image = capture();
  if (!image) throw new Error('bank_equip_all: 未找到 Melvor2 窗口');
  const r = step.region || {};
  const button = findBankAllButton(image, {
    x0: r.x0 ?? 1835, y0: r.y0 ?? 300, x1: r.x1 ?? 1890, y1: r.y1 ?? 760,
  });
  clickFn(button.cx, button.cy);
  sleepSync(Math.round(Number(step.button_wait ?? 0.4) * 1000));
  const equipX = Math.trunc(button.cx + Number(step.equip_dx ?? -311));
  const equipY = Math.trunc(button.cy + Number(step.equip_dy ?? 58));
  if (equipX < 0 || equipY < 0 || equipX >= image.width || equipY >= image.height) {
    throw new Error(`bank_equip_all: 装备按钮派生坐标越界 (${equipX}, ${equipY})`);
  }
  clickFn(equipX, equipY);
  sleepSync(Math.round(Number(step.wait ?? 0.9) * 1000));
  return { button, equip: [equipX, equipY] };
}

/** Background wheel scroll at (x, y). Positive notches = scroll up, negative = down. */
function wheel(x, y, notches, hwnd = null) {
  hwnd = hwnd || findWindow();
  if (!hwnd) throw new Error('Melvor2 window not found');
  const delta = Math.trunc(Number(notches)) * 120;
  const wp = ((delta & 0xffff) << 16) >>> 0;
  const lp = mouseLParam(x, y);
  PostMessageW(hwnd, WM_MOUSEWHEEL, wp, lp);
}

/** Execute a playbook step list. Each step: {op, ...}. */
function runSteps(steps, logger = console.log, hooks = {}) {
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const op = st.op;
    if (op === 'sleep') {
      sleepSync(Math.round(Number(st.s ?? 0.5) * 1000));
    } else if (op === 'click' || op === 'move' || op === 'longpress' || op === 'rclick') {
      const [x, y] = st.xy;
      if (op === 'move') {
        const hwnd = findWindow();
        PostMessageW(hwnd, WM_MOUSEMOVE, 0, mouseLParam(x, y));
      } else if (op === 'longpress') {
        longpress(x, y, st.hold ?? 0.9);
      } else if (op === 'rclick') {
        rclick(x, y);
      } else {
        click(x, y);
      }
      sleepSync(Math.round(Number(st.wait ?? 0.7) * 1000));
    } else if (op === 'type') {
      typeText(st.text || '', st.gap ?? 0.1);
      sleepSync(Math.round(Number(st.wait ?? 0.5) * 1000));
    } else if (op === 'pick_blue') {
      const idx = pickBlueCell(st.boxes, st.min_pixels ?? 12, st.ratio ?? 2.0);
      if (logger) logger(`  pick_blue chose box ${idx}`);
      sleepSync(Math.round(Number(st.wait ?? 0.8) * 1000));
    } else if (op === 'pick_icon') {
      const pick = typeof hooks.pickIconCell === 'function' ? hooks.pickIconCell : pickIconCell;
      const idx = pick(st.boxes, st.item, {
        min_score: st.min_score, min_margin: st.min_margin,
      });
      if (logger) logger(`  pick_icon chose box ${idx} for ${st.item}`);
      sleepSync(Math.round(Number(st.wait ?? 0.8) * 1000));
    } else if (op === 'bank_equip_all') {
      const run = typeof hooks.bankEquipAll === 'function'
        ? hooks.bankEquipAll : (step => bankEquipAll(step, hooks));
      const info = run(st);
      if (logger) {
        logger(`  bank_equip_all button [${info.button.cx}, ${info.button.cy}]` +
          ` → equip [${info.equip[0]}, ${info.equip[1]}]`);
      }
    } else if (op === 'wheel') {
      const [x, y] = st.xy;
      const n = Math.trunc(Number(st.notches ?? 1));
      const step = n > 0 ? 1 : -1;
      for (let k = 0; k < Math.abs(n); k++) {
        wheel(x, y, step);
        sleepSync(Math.round(Number(st.gap ?? 0.05) * 1000));
      }
      sleepSync(Math.round(Number(st.wait ?? 0.15) * 1000));
    } else {
      throw new Error(`unknown step op: ${JSON.stringify(op)}`);
    }
    if (logger) {
      logger(`  step ${i + 1}/${steps.length}: ${op} ${st.xy ? `[${st.xy.join(', ')}]` : ''} ${st.notches ?? ''}`);
    }
  }
}

module.exports = {
  ScreenImage, findWindow, windowRect, printWindow,
  click, rclick, longpress, typeText, pickBlueCell, pickIconCell, wheel, runSteps,
  findBankAllButton, bankEquipAll,
  encodePng,
};

if (require.main === module) {
  const arg = process.argv[2];
  if (arg === 'shot') {
    const img = printWindow();
    if (!img) {
      console.log('Melvor2 窗口未找到');
      process.exit(1);
    }
    const out = process.argv[3] || 'melvor_shot.png';
    img.savePng(out);
    console.log('saved', out, img.size);
  } else if (arg === 'find') {
    const h = findWindow();
    console.log('hwnd', h, 'rect', h ? windowRect(h) : null);
  } else {
    console.log('usage: node scripts/winio.js shot [out.png] | find');
  }
}
