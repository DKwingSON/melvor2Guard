'use strict';
/**
 * Official item icons: download/cache + synchronous template matching.
 *
 * Icons come from melvor2.com/media/items/<itemId>.webp (the same ids used by
 * the official game data). The cache lives under .runtime/icon_cache (gitignored)
 * and stores resized RGBA templates for several display sizes. Matching is
 * colour-aware, uses the transparent alpha channel as a mask, ignores the
 * item-count overlays in the icon corners, and never decides by a single
 * colour. A weak match is an error: callers must not guess a bank cell.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const sharp = require('sharp');

const S = module.exports = {};
S.HERE = __dirname;
S.ROOT = path.dirname(S.HERE);
S.DATA_DIR = path.join(S.HERE, 'game_data');
S.CACHE_DIR = path.join(S.ROOT, '.runtime', 'icon_cache');
S.CACHE_VERSION = 1;
S.TTL_MS = 7 * 24 * 60 * 60 * 1000;
S.DEFAULT_MIN_SCORE = 0.75;
S.DEFAULT_MIN_MARGIN = 0.08;
S.OVERLAY = { right: 0.58, top: 0.38, bottom: 0.58 };
// Bank/search cells draw official roughly-48px icons at 100% UI scale. Keep a
// range so another UI scale / icon asset size still has an exact-size template.
S.DEFAULT_SCALES = Array.from({ length: 29 }, (_, i) => 24 + i * 2);
S.ICON_BASE_URL = 'https://melvor2.com/media/items/';

const SAFE_ID = /^[A-Za-z0-9_]+$/;

function iconError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function assertId(id) {
  const value = String(id || '');
  if (!SAFE_ID.test(value)) {
    throw iconError('E_ICON_ID', `非法物品 ID（只允许字母、数字、下划线）：${JSON.stringify(id)}`);
  }
  return value;
}

S.iconUrl = id => S.ICON_BASE_URL + encodeURIComponent(assertId(id)) + '.webp';
S.cacheFile = id => path.join(S.CACHE_DIR, assertId(id) + '.json');
S.sourceFile = id => path.join(S.CACHE_DIR, assertId(id) + '.webp');

function currentBuild() {
  try {
    return JSON.parse(fs.readFileSync(path.join(S.DATA_DIR, 'manifest.json'), 'utf8')).build || null;
  } catch (e) {
    return null;
  }
}

function iconIsFresh(record, now = Date.now()) {
  if (!record || record.cache_version !== S.CACHE_VERSION) return false;
  const built = currentBuild();
  if (built && record.build && record.build !== built) return false;
  const fetched = Date.parse(record.fetched_at || '');
  return Number.isFinite(fetched) && now - fetched < S.TTL_MS && now >= fetched - 60 * 1000;
}
S.iconIsFresh = iconIsFresh;

function overlayMasked(x, y, w, h) {
  // The bank/equipment draw the stack count at a top or bottom corner. Do not
  // let those white digits dominate the template score.
  if (x < Math.floor(w * S.OVERLAY.right)) return false;
  return y <= Math.ceil(h * S.OVERLAY.top) || y >= Math.floor(h * S.OVERLAY.bottom);
}

function hydrateScale(scale) {
  const w = Math.trunc(Number(scale.width));
  const h = Math.trunc(Number(scale.height));
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw iconError('E_ICON_CACHE', '图标模板尺寸无效');
  }
  const rgba = Buffer.from(String(scale.rgba || ''), 'base64');
  if (rgba.length !== w * h * 4) throw iconError('E_ICON_CACHE', '图标模板像素长度无效');
  const positions = [];
  const sums = [0, 0, 0];
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (overlayMasked(x, y, w, h)) continue;
      const o = (y * w + x) * 4;
      if (rgba[o + 3] < 128) continue;
      positions.push(o);
      sums[0] += rgba[o];
      sums[1] += rgba[o + 1];
      sums[2] += rgba[o + 2];
      n += 1;
    }
  }
  if (n < 24) throw iconError('E_ICON_CACHE', '图标模板可见像素过少');
  const mean = sums.map(v => v / n);
  let tvar = 0;
  for (const o of positions) {
    for (let c = 0; c < 3; c++) {
      const d = rgba[o + c] - mean[c];
      tvar += d * d;
    }
  }
  if (tvar < 1) throw iconError('E_ICON_CACHE', '图标模板缺少可匹配的明暗/颜色特征');
  return { width: w, height: h, rgba, positions: Int32Array.from(positions), mean, tvar, n };
}

function parseTemplates(record, expectedId = null) {
  if (!record || record.cache_version !== S.CACHE_VERSION) {
    throw iconError('E_ICON_CACHE', '图标缓存版本不匹配');
  }
  const id = assertId(record.id);
  if (expectedId && id !== expectedId) throw iconError('E_ICON_CACHE', '图标缓存 ID 不匹配');
  if (!Array.isArray(record.scales) || !record.scales.length) {
    throw iconError('E_ICON_CACHE', '图标缓存缺少模板');
  }
  return {
    cache_version: S.CACHE_VERSION,
    id,
    name: record.name || null,
    url: record.url || S.iconUrl(id),
    build: record.build || null,
    fetched_at: record.fetched_at || null,
    sha256: record.sha256 || null,
    width: record.width,
    height: record.height,
    scales: record.scales.map(hydrateScale),
  };
}

/** Load decoded templates synchronously for winio.runSteps(). */
S.loadTemplates = function loadTemplates(id) {
  const file = S.cacheFile(id);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw iconError('E_ICON_CACHE', `读取图标缓存失败 ${file}：${e.message}`);
  }
  return parseTemplates(record, assertId(id));
};

/** Build templates from an official image buffer. Exported for offline tests. */
S.buildTemplatesFromBuffer = async function buildTemplatesFromBuffer(buffer, id, options = {}) {
  const safeId = assertId(id);
  const meta = await sharp(buffer).metadata();
  if (!meta.width || !meta.height) throw iconError('E_ICON_BAD_IMAGE', '图标图片没有有效尺寸');
  if (meta.width > 512 || meta.height > 512) {
    throw iconError('E_ICON_BAD_IMAGE', `图标尺寸异常：${meta.width}x${meta.height}`);
  }
  const requested = Array.isArray(options.scales) && options.scales.length
    ? options.scales : S.DEFAULT_SCALES;
  const widths = [...new Set(requested.map(v => Math.trunc(Number(v)))
    .filter(v => Number.isInteger(v) && v >= 8 && v <= 128))].sort((a, b) => a - b);
  if (!widths.length) throw iconError('E_ICON_BAD_IMAGE', '没有可用的图标模板尺度');
  const scales = [];
  for (const width of widths) {
    const height = Math.max(1, Math.round(width * meta.height / meta.width));
    const raw = await sharp(buffer)
      .resize(width, height, { fit: 'fill', kernel: 'lanczos3' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (raw.info.channels !== 4 || raw.data.length !== width * height * 4) {
      throw iconError('E_ICON_BAD_IMAGE', '图标解码后不是 RGBA 数据');
    }
    scales.push({
      width, height, rgba: raw.data.toString('base64'),
    });
  }
  return {
    cache_version: S.CACHE_VERSION,
    id: safeId,
    name: options.name || null,
    url: S.iconUrl(safeId),
    build: options.build || currentBuild(),
    fetched_at: options.fetched_at || new Date().toISOString(),
    source_width: meta.width,
    source_height: meta.height,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    scale_widths: widths,
    scales,
  };
};

function curlOnce(url, outFile) {
  return new Promise((resolve, reject) => {
    const args = [
      '-sS', '--fail', '--location', '--retry', '1', '--retry-delay', '1',
      '--retry-all-errors', '--connect-timeout', '5', '--max-time', '12',
      '-o', outFile, url,
    ];
    execFile(process.env.MELVOR_CURL || 'curl.exe', args, {
      windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || err).replace(/\s+/g, ' ').trim().slice(0, 300);
        reject(new Error(detail || 'curl failed'));
      } else {
        resolve();
      }
    });
  });
}

async function fetchOfficialIcon(id) {
  const url = S.iconUrl(id);
  await fs.promises.mkdir(S.CACHE_DIR, { recursive: true });
  const tmp = path.join(S.CACHE_DIR,
    `.${assertId(id)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.webp.tmp`);
  try {
    let last = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await curlOnce(url, tmp);
        const buf = await fs.promises.readFile(tmp);
        if (!buf.length) throw new Error('下载结果为 0 字节');
        return buf;
      } catch (e) {
        last = e;
      }
    }
    throw last || new Error('下载失败');
  } finally {
    try { await fs.promises.unlink(tmp); } catch (e) { /* absent */ }
  }
}

async function writeAtomic(file, data) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.promises.writeFile(tmp, data);
  try {
    await fs.promises.rename(tmp, file);
  } catch (e) {
    try { await fs.promises.unlink(file); } catch (e2) { /* absent */ }
    await fs.promises.rename(tmp, file);
  }
}

/**
 * Ensure the official icon templates for one item are cached.
 * Returns {status, record, path}; status is cached|downloaded|refreshed|stale.
 * A stale valid cache is used when a refresh fails. With no cache it throws.
 */
S.prepareIcon = async function prepareIcon(id, options = {}) {
  const safeId = assertId(id);
  const file = S.cacheFile(safeId);
  let cached = null;
  let cachedError = null;
  try { cached = S.loadTemplates(safeId); } catch (e) { cachedError = e; }
  if (cached && !options.force && iconIsFresh(cached, options.now ?? Date.now())) {
    return { status: 'cached', record: cached, path: file };
  }
  try {
    const buffer = await fetchOfficialIcon(safeId);
    const meta = await sharp(buffer).metadata();
    if (meta.format !== 'webp') throw new Error(`官方接口返回的不是 WebP（${meta.format || 'unknown'}）`);
    const record = await S.buildTemplatesFromBuffer(buffer, safeId, {
      build: currentBuild(), fetched_at: new Date().toISOString(),
    });
    await writeAtomic(file, JSON.stringify(record));
    try {
      await writeAtomic(S.sourceFile(safeId), buffer);
    } catch (e) {
      // The decoded template cache is enough for matching; source is diagnostic.
    }
    return {
      status: cached ? 'refreshed' : 'downloaded',
      record: parseTemplates(record, safeId), path: file,
    };
  } catch (e) {
    if (cached) {
      return {
        status: 'stale', record: cached, path: file,
        warning: `刷新官方图标失败，使用上次有效缓存：${e.message || e}`,
      };
    }
    throw iconError('E_ICON_DOWNLOAD',
      `下载官方图标失败 ${safeId}（${S.iconUrl(safeId)}）：` +
      `${e.message || e}${cachedError ? `；缓存也不可用：${cachedError.message}` : ''}`);
  }
};

function screenshotBgra(image) {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
      image.width <= 0 || image.height <= 0) {
    throw iconError('E_ICON_SCREEN', '截图对象尺寸无效');
  }
  if (Buffer.isBuffer(image.bgra) && image.bgra.length === image.width * image.height * 4) {
    return image.bgra;
  }
  const out = Buffer.alloc(image.width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = image.getPixel(x, y);
      const o = (y * image.width + x) * 4;
      out[o] = rgb[2];
      out[o + 1] = rgb[1];
      out[o + 2] = rgb[0];
      out[o + 3] = 255;
    }
  }
  return out;
}

function patchHasSignal(bgra, sw, sx, sy, w, h) {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  const stepX = Math.max(1, Math.floor(w / 24));
  const stepY = Math.max(1, Math.floor(h / 24));
  for (let y = 0; y < h; y += stepY) {
    for (let x = 0; x < w; x += stepX) {
      const o = ((sy + y) * sw + sx + x) * 4;
      const luma = 0.114 * bgra[o] + 0.587 * bgra[o + 1] + 0.299 * bgra[o + 2];
      sum += luma;
      sum2 += luma * luma;
      n += 1;
    }
  }
  if (!n) return false;
  const mean = sum / n;
  const variance = sum2 / n - mean * mean;
  return mean > 8 && variance > 9;
}

function nccAt(bgra, sw, sx, sy, scale, offX, offY) {
  const { positions, rgba, mean, tvar, n, width } = scale;
  const sums = [0, 0, 0];
  let cov = 0;
  let sq = 0;
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    const tIndex = p;
    const py = (p / 4 / width) | 0;
    const px = ((p / 4) | 0) - py * width;
    const o = ((sy + offY + py) * sw + sx + offX + px) * 4;
    // ScreenImage is BGRA; template cache is RGBA.
    const i0 = bgra[o + 2];
    const i1 = bgra[o + 1];
    const i2 = bgra[o];
    sums[0] += i0; sums[1] += i1; sums[2] += i2;
    cov += (rgba[tIndex] - mean[0]) * i0 +
      (rgba[tIndex + 1] - mean[1]) * i1 +
      (rgba[tIndex + 2] - mean[2]) * i2;
    sq += i0 * i0 + i1 * i1 + i2 * i2;
  }
  const ivar = sq - (sums[0] * sums[0] + sums[1] * sums[1] + sums[2] * sums[2]) / n;
  if (tvar <= 0 || ivar <= 1e-6) return 0;
  return cov / Math.sqrt(tvar * ivar);
}

function matchBox(bgra, sw, sh, box, scales, coarseStep) {
  const [x0, y0, x1, y1] = box.map(v => Math.trunc(Number(v)));
  if (![x0, y0, x1, y1].every(Number.isFinite) ||
      x0 < 0 || y0 < 0 || x1 > sw || y1 > sh || x1 - x0 < 8 || y1 - y0 < 8) {
    throw iconError('E_ICON_BOX', `候选格坐标无效：${JSON.stringify(box)}（窗口 ${sw}x${sh}）`);
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (!patchHasSignal(bgra, sw, x0, y0, bw, bh)) {
    return { score: 0, scale_width: null, offset: null, box };
  }
  let coarseBest = null;
  const valid = [];
  for (let si = 0; si < scales.length; si++) {
    const scale = scales[si];
    if (scale.width > bw || scale.height > bh) continue;
    valid.push(si);
    const maxX = bw - scale.width;
    const maxY = bh - scale.height;
    for (let oy = 0; oy <= maxY; oy += coarseStep) {
      for (let ox = 0; ox <= maxX; ox += coarseStep) {
        const score = nccAt(bgra, sw, x0 + ox, y0 + oy, scale, 0, 0);
        if (!coarseBest || score > coarseBest.score) {
          coarseBest = { score, scale_index: si, ox, oy };
        }
      }
    }
  }
  if (!coarseBest) return { score: 0, scale_width: null, offset: null, box };
  // Refine at pixel resolution around the best coarse result, including the
  // neighbouring scale sizes. This removes step artefacts at small UI scales.
  let best = { ...coarseBest };
  const pos = valid.indexOf(coarseBest.scale_index);
  const near = new Set();
  for (let k = -1; k <= 1; k++) {
    const at = pos + k;
    if (at >= 0 && at < valid.length) near.add(valid[at]);
  }
  for (const si of near) {
    const scale = scales[si];
    const maxX = bw - scale.width;
    const maxY = bh - scale.height;
    for (let oy = Math.max(0, coarseBest.oy - coarseStep); oy <= Math.min(maxY, coarseBest.oy + coarseStep); oy++) {
      for (let ox = Math.max(0, coarseBest.ox - coarseStep); ox <= Math.min(maxX, coarseBest.ox + coarseStep); ox++) {
        const score = nccAt(bgra, sw, x0 + ox, y0 + oy, scale, 0, 0);
        if (score > best.score) best = { score, scale_index: si, ox, oy };
      }
    }
  }
  const scale = scales[best.scale_index];
  return {
    score: +best.score.toFixed(4),
    scale_width: scale.width,
    offset: [best.ox, best.oy],
    box,
  };
}

/** Pure synchronous template matching against explicit boxes. */
S.matchTemplates = function matchTemplates(image, boxes, templates, options = {}) {
  if (!templates || !Array.isArray(templates.scales) || !templates.scales.length) {
    throw iconError('E_ICON_TEMPLATE', '没有可用于匹配的官方图标模板');
  }
  if (!Array.isArray(boxes) || !boxes.length) {
    throw iconError('E_ICON_BOX', '没有候选物品格');
  }
  const bgra = screenshotBgra(image);
  // Pixel-resolution search is intentional: icons contain fine periodic
  // details (feathers, tips, stripes), so a step-2 coarse pass can miss the
  // true peak at an odd offset and refine the wrong periodic neighbour.
  const step = Math.max(1, Math.trunc(Number(options.coarse_step) || 1));
  const results = boxes.map(box => matchBox(bgra, image.width, image.height, box, templates.scales, step));
  const ranked = results.map((r, i) => ({ ...r, box_index: i }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const second = ranked[1] || null;
  return {
    item: templates.id || null,
    scores: results.map(r => r.score),
    ranking: ranked,
    best_index: best.box_index,
    best_score: best.score,
    second_score: second ? second.score : null,
    margin: second ? +(best.score - second.score).toFixed(4) : null,
    scale_width: best.scale_width,
    offset: best.offset,
  };
};

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const cmd = args[0] || 'fetch';
    const force = args.includes('--force');
    const ids = args.slice(1).filter(a => !a.startsWith('-'));
    if (!['fetch', 'prepare'].includes(cmd) || !ids.length) {
      console.log('usage: node scripts/item_icons.js fetch <itemId...> [--force]');
      process.exitCode = 2;
      return;
    }
    for (const id of ids) {
      const out = await S.prepareIcon(id, { force });
      const rec = out.record;
      console.log(JSON.stringify({
        id: rec.id, status: out.status, cache: out.path,
        scales: rec.scales.length, sha256: rec.sha256, fetched_at: rec.fetched_at,
        warning: out.warning || null,
      }));
    }
  })().catch(e => {
    console.error(e && e.stack ? e.stack : e);
    process.exitCode = 1;
  });
}
