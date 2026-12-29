'use strict';
/**
 * Runtime UI-template observation cache.
 *
 * The cache is deliberately separate from target selection. Each sample is a
 * small, save-validated crop of a stable control region plus its position and
 * a compact grayscale fingerprint. Execution can match a cached fingerprint
 * on the current frame and reuse the recorded anchor; missing or low-score
 * samples fall back to the reviewed data/ui_map.json coordinates.
 *
 * Only successful actions whose post-click save matches the expected
 * entity/action are recorded by the caller (scripts/runner.js). All files live
 * under .runtime/ui_templates/<skill>/<action>/ and are gitignored.
 *
 * Combat stance buttons are intentionally outside this pixel-template cache:
 * their positions change with the equipped weapon type. The stance itself is
 * computed per target skill and weapon by choose_monster.mjs; the resolver
 * maps that official stance id through data/combat_ui_zh.json.stances to its
 * current UI label and OCR-clicks it inside data/ui_map.json -> combat_stance.
 * Never replace that lookup with a cached/fixed stance coordinate or a
 * preferred label list. See references/ui-playbook.md.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const winio = require('./winio');
const { nowStr } = require('./util');

const VERSION = 1;
const DEFAULT_ROOT = path.join(__dirname, '..', '.runtime', 'ui_templates');
const SAMPLE_LIMIT = 8;
const DEFAULT_MIN_SCORE = 0.88;
const MAX_PATTERN_SIDE = 64;

function safeName(value, label) {
  const s = String(value ?? '');
  if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') ||
      s.includes('\0') || s.includes('..')) {
    throw new Error(`ui_templates: 非法${label} ${JSON.stringify(value)}`);
  }
  return s;
}

function dirFor(skill, action, root = DEFAULT_ROOT) {
  return path.join(root, safeName(skill, 'skill'), safeName(action, 'action'));
}

function indexPath(skill, action, root = DEFAULT_ROOT) {
  return path.join(dirFor(skill, action, root), 'index.json');
}

function validRegion(image, region) {
  if (!Array.isArray(region) || region.length !== 4) return false;
  const [x, y, w, h] = region.map(Number);
  return [x, y, w, h].every(Number.isInteger) &&
    x >= 0 && y >= 0 && w >= 8 && h >= 8 &&
    x + w <= image.width && y + h <= image.height;
}

function bgraOf(image) {
  if (Buffer.isBuffer(image.bgra) && image.bgra.length === image.width * image.height * 4) {
    return image.bgra;
  }
  const out = Buffer.alloc(image.width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = image.getPixel(x, y);
      const o = (y * image.width + x) * 4;
      out[o] = rgb[2]; out[o + 1] = rgb[1]; out[o + 2] = rgb[0]; out[o + 3] = 255;
    }
  }
  return out;
}

function crop(image, region) {
  if (!validRegion(image, region)) {
    throw new Error(`ui_templates: 区域无效 ${JSON.stringify(region)}`);
  }
  const [rx, ry, rw, rh] = region.map(Number);
  const src = bgraOf(image);
  const out = Buffer.alloc(rw * rh * 4);
  for (let y = 0; y < rh; y++) {
    const s = ((ry + y) * image.width + rx) * 4;
    src.copy(out, y * rw * 4, s, s + rw * 4);
  }
  return { width: rw, height: rh, bgra: out };
}

function cellBoxes(width, height, pw, ph) {
  const boxes = [];
  for (let py = 0; py < ph; py++) {
    const y0 = Math.floor(py * height / ph);
    const y1 = Math.max(y0 + 1, Math.floor((py + 1) * height / ph));
    for (let px = 0; px < pw; px++) {
      const x0 = Math.floor(px * width / pw);
      const x1 = Math.max(x0 + 1, Math.floor((px + 1) * width / pw));
      boxes.push([x0, y0, x1, y1]);
    }
  }
  return boxes;
}

function meanLuma(bgra, stride, bx, by, bw, bh) {
  let sum = 0;
  for (let y = by; y < by + bh; y++) {
    for (let x = bx; x < bx + bw; x++) {
      const o = (y * stride + x) * 4;
      sum += 0.299 * bgra[o + 2] + 0.587 * bgra[o + 1] + 0.114 * bgra[o];
    }
  }
  return sum / (bw * bh);
}

/** Downsample a cropped region to a compact grayscale fingerprint. */
function patternFromImage(image, region) {
  if (!validRegion(image, region)) {
    throw new Error(`ui_templates: 区域无效 ${JSON.stringify(region)}`);
  }
  const [rx, ry, rw, rh] = region.map(Number);
  const src = bgraOf(image);
  const scale = Math.min(1, MAX_PATTERN_SIDE / rw, MAX_PATTERN_SIDE / rh);
  const pw = Math.max(8, Math.round(rw * scale));
  const ph = Math.max(8, Math.round(rh * scale));
  const boxes = cellBoxes(rw, rh, pw, ph);
  const data = Buffer.alloc(pw * ph);
  for (let i = 0; i < boxes.length; i++) {
    const [x0, y0, x1, y1] = boxes[i];
    const b = meanLuma(src, image.width, rx + x0, ry + y0, x1 - x0, y1 - y0);
    data[i] = Math.max(0, Math.min(255, Math.round(b)));
  }
  return { width: pw, height: ph, data };
}

function patternStats(pattern) {
  const data = Buffer.from(pattern.data);
  let sum = 0;
  for (const v of data) sum += v;
  const mean = sum / data.length;
  let variance = 0;
  for (const v of data) variance += (v - mean) * (v - mean);
  return { mean, variance, data };
}

/**
 * Match one stored sample in a small window around its recorded region.
 * Region size is fixed; only translation is searched. This keeps matching
 * fast and avoids accepting a different NPC card elsewhere on the page.
 */
function matchPattern(image, sample, options = {}) {
  if (!sample || !sample.region || !sample.pattern) return { score: 0 };
  if (Array.isArray(sample.screen_size) &&
      (sample.screen_size[0] !== image.width || sample.screen_size[1] !== image.height)) {
    return { score: 0, reason: 'screen_size_changed' };
  }
  const region = sample.region.map(Number);
  if (!validRegion(image, region)) return { score: 0, reason: 'bad_region' };
  const p = patternStats({
    data: Buffer.from(sample.pattern.data || '', 'base64'),
  });
  if (!p.data.length || p.variance <= 1e-6) return { score: 0, reason: 'empty_pattern' };
  const [rx, ry, rw, rh] = region;
  const pw = Math.trunc(Number(sample.pattern.width) || 0);
  const ph = Math.trunc(Number(sample.pattern.height) || 0);
  if (pw <= 0 || ph <= 0 || p.data.length !== pw * ph) {
    return { score: 0, reason: 'bad_pattern' };
  }
  const src = bgraOf(image);
  const boxes = cellBoxes(rw, rh, pw, ph);
  const margin = Math.max(0, Math.min(64, Math.trunc(Number(options.search_margin) || 16)));
  const maxDx = Math.min(margin, image.width - rx - rw);
  const maxDy = Math.min(margin, image.height - ry - rh);
  const minDx = Math.max(-margin, -rx);
  const minDy = Math.max(-margin, -ry);
  const scoreAt = (dx, dy) => {
    let sum = 0, sumSq = 0, cov = 0;
    for (let i = 0; i < boxes.length; i++) {
      const [x0, y0, x1, y1] = boxes[i];
      const b = meanLuma(src, image.width, rx + dx + x0, ry + dy + y0, x1 - x0, y1 - y0);
      sum += b;
      sumSq += b * b;
      cov += (p.data[i] - p.mean) * b;
    }
    const n = boxes.length;
    const v = sumSq - sum * sum / n;
    if (v <= 1e-6) return 0;
    // cov is sum((p-mean)*(b-mean)); sum(b-mean)=0, so the b mean term drops.
    return cov / Math.sqrt(p.variance * v);
  };
  const step = margin >= 12 ? 3 : 2;
  let best = { score: 0, dx: 0, dy: 0 };
  for (let dy = minDy; dy <= maxDy; dy += step) {
    for (let dx = minDx; dx <= maxDx; dx += step) {
      const score = scoreAt(dx, dy);
      if (score > best.score) best = { score, dx, dy };
    }
  }
  if (best.score > 0) {
    const cx = best.dx, cy = best.dy;
    for (let dy = Math.max(minDy, cy - step + 1); dy <= Math.min(maxDy, cy + step - 1); dy++) {
      for (let dx = Math.max(minDx, cx - step + 1); dx <= Math.min(maxDx, cx + step - 1); dx++) {
        const score = scoreAt(dx, dy);
        if (score > best.score) best = { score, dx, dy };
      }
    }
  }
  return {
    score: +best.score.toFixed(4),
    offset: [best.dx, best.dy],
    region: [rx + best.dx, ry + best.dy, rw, rh],
  };
}

function readIndex(skill, action, root = DEFAULT_ROOT) {
  const empty = { version: VERSION, skill, action, updated_at: null, samples: [] };
  try {
    const doc = JSON.parse(fs.readFileSync(indexPath(skill, action, root), 'utf8'));
    if (!doc || doc.version !== VERSION || doc.skill !== skill || doc.action !== action ||
        !Array.isArray(doc.samples)) return empty;
    return doc;
  } catch (e) {
    return empty;
  }
}

function sampleSummary(s) {
  if (!s) return null;
  return {
    id: s.id, file: s.file, hash: s.hash, size: s.size,
    region: s.region, anchor: s.anchor, captured_at: s.captured_at,
    confidence: s.confidence, seen_count: s.seen_count || 1,
  };
}

function writeIndex(skill, action, index, root = DEFAULT_ROOT) {
  const dir = dirFor(skill, action, root);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'index.json');
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function pruneSamples(samples) {
  return samples.slice().sort((a, b) =>
    (Number(b.confidence) - Number(a.confidence)) ||
    String(b.last_seen_at || b.captured_at || '').localeCompare(String(a.last_seen_at || a.captured_at || '')) ||
    String(a.id).localeCompare(String(b.id))).slice(0, SAMPLE_LIMIT);
}

/**
 * Persist a successful, pre-click observation. Caller must only invoke this
 * after save verification matched the expected action.
 */
function record(input) {
  const {
    skill, action, image, region, anchor, source = null,
    root = DEFAULT_ROOT, confidence = 1,
  } = input || {};
  safeName(skill, 'skill'); safeName(action, 'action');
  if (!image || !validRegion(image, region)) {
    throw new Error(`ui_templates: 无效的模板截图/区域 ${JSON.stringify(region)}`);
  }
  if (!Array.isArray(anchor) || anchor.length !== 2 ||
      !anchor.every(v => Number.isFinite(Number(v)))) {
    throw new Error('ui_templates: 缺少有效的点击锚点');
  }
  const dir = dirFor(skill, action, root);
  fs.mkdirSync(dir, { recursive: true });
  const cropImage = crop(image, region);
  const png = winio.encodePng(cropImage.width, cropImage.height, cropImage.bgra);
  const hash = crypto.createHash('sha256').update(png).digest('hex');
  const id = hash.slice(0, 16);
  const file = `${id}.png`;
  const pattern = patternFromImage(image, region);
  const index = readIndex(skill, action, root);
  const ts = nowStr();
  let sample = index.samples.find(s => s && s.hash === hash);
  let added = false;
  if (sample) {
    sample.last_seen_at = ts;
    sample.seen_count = (Number(sample.seen_count) || 0) + 1;
    sample.confidence = Math.max(Number(sample.confidence) || 0, Number(confidence) || 0);
    sample.region = region.map(Number);
    sample.anchor = [Number(anchor[0]), Number(anchor[1])];
    sample.source = source;
    sample.screen_size = [image.width, image.height];
    sample.pattern = { width: pattern.width, height: pattern.height, encoding: 'base64',
      data: pattern.data.toString('base64') };
  } else {
    added = true;
    sample = {
      id, file, hash, size: [cropImage.width, cropImage.height],
      region: region.map(Number), anchor: [Number(anchor[0]), Number(anchor[1])],
      screen_size: [image.width, image.height],
      captured_at: ts, last_seen_at: ts, seen_count: 1,
      confidence: Number(confidence) || 0, validation: 'save-matched',
      source, pattern: { width: pattern.width, height: pattern.height, encoding: 'base64',
        data: pattern.data.toString('base64') },
    };
    index.samples.push(sample);
  }
  fs.writeFileSync(path.join(dir, file), png);
  const kept = pruneSamples(index.samples);
  index.samples = kept;
  index.updated_at = ts;
  const keepFiles = new Set(kept.map(s => s.file));
  for (const old of fs.readdirSync(dir)) {
    if (old.endsWith('.png') && !keepFiles.has(old)) {
      try { fs.unlinkSync(path.join(dir, old)); } catch (e) { /* best effort */ }
    }
  }
  writeIndex(skill, action, index, root);
  return { added, count: kept.length, sample: sampleSummary(sample) };
}

/**
 * Locate the action control from cached samples. A miss or a low score returns
 * the reviewed fallback coordinates (from ui_map.json); it never throws for a
 * missing/corrupt cache.
 */
function locate(image, skill, action, options = {}) {
  const root = options.root || DEFAULT_ROOT;
  const fallback = {
    xy: Array.isArray(options.fallback_anchor) ? options.fallback_anchor.slice(0, 2) : null,
    region: Array.isArray(options.fallback_region) ? options.fallback_region.slice(0, 4) : null,
  };
  let index;
  try {
    index = readIndex(skill, action, root);
  } catch (e) {
    return { hit: false, reason: 'cache_error', score: 0, xy: fallback.xy, region: fallback.region };
  }
  if (!index.samples.length) {
    return { hit: false, reason: 'no_template', score: 0, xy: fallback.xy, region: fallback.region };
  }
  const minScore = Number.isFinite(Number(options.min_score))
    ? Number(options.min_score) : DEFAULT_MIN_SCORE;
  const margin = Number.isFinite(Number(options.search_margin))
    ? Number(options.search_margin) : 16;
  let best = null;
  for (const sample of index.samples) {
    let matched;
    try {
      matched = matchPattern(image, sample, { search_margin: margin });
    } catch (e) {
      continue;
    }
    if (matched && matched.score > (best ? best.score : -1)) {
      best = { ...matched, sample };
    }
  }
  if (!best || best.score < minScore) {
    return {
      hit: false, reason: best ? 'low_score' : 'no_usable_template',
      score: best ? best.score : 0,
      xy: fallback.xy, region: fallback.region,
      sample_id: best && best.sample ? best.sample.id : null,
    };
  }
  const offset = best.offset || [0, 0];
  const anchor = best.sample && Array.isArray(best.sample.anchor)
    ? [Number(best.sample.anchor[0]) + offset[0], Number(best.sample.anchor[1]) + offset[1]]
    : fallback.xy;
  return {
    hit: true, reason: 'cache_hit', score: best.score,
    xy: anchor, region: best.region || fallback.region,
    sample_id: best.sample ? best.sample.id : null,
    offset,
  };
}

module.exports = {
  VERSION, DEFAULT_ROOT, SAMPLE_LIMIT, DEFAULT_MIN_SCORE, MAX_PATTERN_SIDE,
  dirFor, indexPath, readIndex, patternFromImage, matchPattern,
  record, locate, crop, bgraOf,
};
