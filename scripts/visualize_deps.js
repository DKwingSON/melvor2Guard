'use strict';
/**
 * Read-only supply dependency graph visualizer.
 *
 * The graph structure is built exactly like the planner's:
 *   declared seeds + training-input seeds
 *     -> recipe_data.expandRecipeGraph()   (official recipes only)
 *     -> recipe_data.bindSupplyProducers() (UI calibration overlay, optional)
 *     -> recipe_data.deriveSupplyNeeds()   (edges)
 * UI calibration never changes nodes, recipe choice or edges; it only adds
 * execution-level playbook bindings / ui_uncalibrated flags.
 *
 * Usage:
 *   node scripts/visualize_deps.js
 *   node scripts/visualize_deps.js Ranged
 *   node scripts/visualize_deps.js --html .runtime/deps.html --png .runtime/deps.png
 *   node scripts/visualize_deps.js --png-skill Ranged --no-html
 */
const fs = require('node:fs');
const path = require('node:path');
const planner = require('./planner');
const recipeData = require('./recipe_data');
const core = require('./core');

const ROOT = path.join(__dirname, '..');
const DEFAULT_HTML = path.join(ROOT, '.runtime', 'dependency_graph.html');
const DEFAULT_PNG = path.join(ROOT, '.runtime', 'dependency_graph.png');

const NODE_W = 246;
const NODE_H = 84;
const H_GAP = 36;
const V_GAP = 78;
const PAD = 46;
const HEADER_H = 112;

const TYPE_LABEL = {
  food: '食物规则（动态选食）',
};

function parseArgs(argv) {
  const opts = {
    skill: null,
    html: DEFAULT_HTML,
    png: DEFAULT_PNG,
    pngSkill: null,
    noHtml: false,
    noPng: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--html') {
      opts.html = path.resolve(argv[++i]);
    } else if (arg === '--png') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) opts.png = path.resolve(argv[++i]);
    } else if (arg === '--png-skill') {
      opts.pngSkill = argv[++i];
    } else if (arg === '--no-html') {
      opts.noHtml = true;
    } else if (arg === '--no-png') {
      opts.noPng = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (!arg.startsWith('--')) {
      opts.skill = arg;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log([
    '用法：node scripts/visualize_deps.js [Skill] [options]',
    '',
    '不带参数：生成所有有依赖节点的技能，交互 HTML 写到 .runtime/dependency_graph.html，',
    '          PNG 预览（默认当前目标或 Ranged）写到 .runtime/dependency_graph.png。',
    '',
    '选项：',
    '  --html <path>        HTML 输出路径（默认 .runtime/dependency_graph.html）',
    '  --png [path]         PNG 输出路径（默认 .runtime/dependency_graph.png）',
    '  --png-skill <Skill>  PNG 使用哪个技能的图（默认与 HTML 初始标签一致）',
    '  --no-html / --no-png 跳过对应输出',
  ].join('\n'));
}

function readStateSafe() {
  try {
    return core.readState();
  } catch (error) {
    return {
      alive: false,
      error: error.message,
      skills: {},
      bank: {},
      equipment: {},
      food: { default: null, loadouts: {}, skills: {} },
    };
  }
}

function readGoalsSafe() {
  try {
    return planner.loadGoals();
  } catch (error) {
    return null;
  }
}

function fitText(text, maxPx, fontSize) {
  let out = '';
  let width = 0;
  for (const ch of String(text == null ? '' : text)) {
    const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch);
    const charWidth = wide ? fontSize : fontSize * 0.58;
    if (width + charWidth > maxPx) return `${out}…`;
    out += ch;
    width += charWidth;
  }
  return out;
}

function escXml(text) {
  return String(text == null ? '' : text).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function buildSkillGraph(skill, sk, state, uiMap, recipes) {
  const train = sk.train || null;
  const declared = Array.isArray(sk.supplies) ? sk.supplies : [];
  const declaredItems = new Set(declared.flatMap(rule => recipeData.resolveSupplyItems(rule)));
  const derived = train && train.playbook
    ? planner.trainingInputRules(state, train, uiMap, recipes).filter(rule =>
        !(rule.items || []).some(item => declaredItems.has(item)))
    : [];
  const rules = recipeData.expandRecipeGraph([...declared, ...derived], recipes);
  recipeData.bindSupplyProducers(rules, recipes, uiMap);
  const needs = recipeData.deriveSupplyNeeds(rules, recipes);
  const cookingRecipes = recipeData.indexByOutput(recipes, 'cooking');

  let trainingNote = '';
  if (train && train.manual) {
    trainingNote = '训练：手动';
  } else if (train && train.playbook) {
    const selected = planner.selectedTrainingAction(state, train, uiMap);
    if (selected) {
      const item = selected.entry && selected.entry.item;
      trainingNote = `当前训练动作：${selected.key}${item && item !== selected.key ? `（${item}）` : ''}`;
    } else {
      trainingNote = `训练 playbook：${train.playbook}`;
    }
  }

  const nodes = rules.map(rule => {
    const node = {
      id: rule.id,
      label: rule.label || rule.id,
      items: Array.isArray(rule.items) ? rule.items.slice() : [],
      min: Math.trunc(Number(rule.min || 0)),
      kind: rule.kind || 'item',
      playbook: rule.playbook || null,
      action_match: Array.isArray(rule.action_match) ? rule.action_match.slice() : [],
      stop_playbook: rule.stop_playbook || null,
      combat_min: Math.trunc(Number(rule.combat_min || 0)),
      auto: Boolean(rule.auto),
      derived: Boolean(rule.derived),
      ui_uncalibrated: Boolean(rule.ui_uncalibrated),
      recipe_skill: rule.recipe_skill || null,
      recipe_id: rule.recipe_id || null,
      needs: (needs[rule.id] || []).slice(),
      note: rule.note || '',
    };
    if (node.kind === 'food') {
      const info = planner.evalFoodRule(state, rule, cookingRecipes, skill, uiMap, recipes);
      node.have = Math.trunc(Number(info.have) || 0);
      node.need = Math.trunc(Number(info.need) || 0);
      node.ok = Boolean(info.ok);
      node.food = {
        current: info.current || null,
        raw: info.raw || null,
        raw_have: Math.trunc(Number(info.raw_have) || 0),
        raw_min: Math.trunc(Number(info.raw_min) || 0),
        slot_food: info.slot_food || null,
        auto_selected: Boolean(info.auto_selected),
        healing: info.food_healing == null ? null : Number(info.food_healing),
        selection_reason: info.selection_reason || '',
        food_error: info.food_error || null,
      };
    } else {
      node.have = planner.stockOf(state, rule.items || [], rule.include_equipment ?? false);
      node.need = Math.trunc(Number(rule.min || 0));
      node.ok = node.have >= node.need;
    }
    return node;
  });

  const nodeIds = new Set(nodes.map(node => node.id));
  const edges = [];
  for (const node of nodes) {
    for (const dep of node.needs) {
      if (nodeIds.has(dep)) edges.push({ from: node.id, to: dep });
    }
  }

  for (const node of nodes) {
    node.type_label = node.kind === 'food'
      ? TYPE_LABEL.food
      : node.derived
        ? '训练耗材种子（自动推导）'
        : node.auto
          ? '自动依赖（官网配方展开）'
          : '显式补给种子';
    let stockText;
    if (node.kind === 'food') {
      const f = node.food;
      stockText = `熟食 ${node.have}/${node.need}`;
      if (f.raw) stockText += ` · 生料 ${f.raw_have}/${f.raw_min}`;
    } else {
      stockText = `库存 ${node.have}/${node.need}`;
      if (node.combat_min) stockText += ` · 安全线 ${node.combat_min}`;
    }
    let actionText;
    if (node.kind === 'food') {
      actionText = `自动选食 · ${node.food.current || '未选'}`;
    } else if (node.playbook) {
      actionText = `动作 → ${node.playbook}`;
    } else if (node.ui_uncalibrated && node.recipe_id) {
      actionText = 'UI 未校准（可后补）';
    } else if (node.ui_uncalibrated) {
      actionText = '原料叶子 · UI 未校准';
    } else {
      actionText = '—';
    }
    node.lines = {
      idLine: fitText(node.id, NODE_W - 34, 11),
      labelLine: fitText(node.label, NODE_W - 26, 13),
      stockLine: fitText(stockText, NODE_W - 26, 11),
      actionLine: fitText(actionText, NODE_W - 26, 10),
    };
  }

  return {
    skill,
    label: (sk && sk.label) || skill,
    title: `${(sk && sk.label) || skill}（${skill}）`,
    training_note: trainingNote,
    nodes,
    edges,
  };
}

/**
 * Layered top-down DAG layout. Layer 0 holds root consumers (nodes nobody
 * depends on); edges always point from a consumer to the thing it needs.
 */
function layoutGraph(graph) {
  const { nodes, edges } = graph;
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const children = new Map(nodes.map(node => [node.id, []]));
  const parents = new Map(nodes.map(node => [node.id, []]));
  const indeg = new Map(nodes.map(node => [node.id, 0]));
  for (const edge of edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    children.get(edge.from).push(edge.to);
    parents.get(edge.to).push(edge.from);
    indeg.set(edge.to, indeg.get(edge.to) + 1);
  }

  const depth = new Map();
  const queue = [];
  for (const node of nodes) {
    if (indeg.get(node.id) === 0) {
      depth.set(node.id, 0);
      queue.push(node.id);
    }
  }
  const remaining = new Map(indeg);
  while (queue.length) {
    const id = queue.shift();
    for (const to of children.get(id)) {
      depth.set(to, Math.max(depth.get(to) ?? 0, depth.get(id) + 1));
      remaining.set(to, remaining.get(to) - 1);
      if (remaining.get(to) === 0) queue.push(to);
    }
  }
  const fallbackDepth = nodes.length ? Math.max(0, ...depth.values()) + 1 : 0;
  for (const node of nodes) {
    if (!depth.has(node.id)) depth.set(node.id, fallbackDepth);
  }

  const layerCount = Math.max(0, ...depth.values()) + 1;
  const layers = Array.from({ length: layerCount }, () => []);
  for (const node of nodes) layers[depth.get(node.id)].push(node.id);

  const maxCount = Math.max(1, ...layers.map(layer => layer.length));
  const contentW = maxCount * NODE_W + Math.max(0, maxCount - 1) * H_GAP;
  const width = contentW + PAD * 2;
  const height = layerCount * NODE_H + Math.max(0, layerCount - 1) * V_GAP + PAD * 2;

  const pos = new Map();
  layers.forEach((layer, d) => {
    if (d > 0) {
      const centerOf = id => {
        const p = pos.get(id);
        return p ? p.cx : null;
      };
      const keyOf = id => {
        const centers = parents.get(id).map(centerOf).filter(value => value != null);
        return centers.length
          ? centers.reduce((a, b) => a + b, 0) / centers.length
          : Number.MAX_SAFE_INTEGER;
      };
      layer.sort((a, b) => (keyOf(a) - keyOf(b)) || String(a).localeCompare(String(b)));
    }
    const rowW = layer.length * NODE_W + Math.max(0, layer.length - 1) * H_GAP;
    const x0 = PAD + (contentW - rowW) / 2;
    layer.forEach((id, i) => {
      const x = x0 + i * (NODE_W + H_GAP);
      const y = PAD + d * (NODE_H + V_GAP);
      pos.set(id, { x, y, cx: x + NODE_W / 2, cy: y + NODE_H / 2 });
    });
  });

  for (const node of nodes) {
    const p = pos.get(node.id);
    if (!p) continue;
    node.x = Math.round(p.x * 100) / 100;
    node.y = Math.round(p.y * 100) / 100;
  }
  graph.layout = { width, height };
}

function edgePath(from, to, dx, dy) {
  const x1 = from.x + dx + NODE_W / 2;
  const y1 = from.y + dy + NODE_H;
  const x2 = to.x + dx + NODE_W / 2;
  const y2 = to.y + dy;
  if (y2 >= y1 + 6) {
    const midY = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
  }
  // Back edge / same-layer edge (cycle fallback): route around the side.
  const side = x2 >= x1 ? 1 : -1;
  const bend = 70 * side;
  return `M ${x1} ${y1} C ${x1 + bend} ${y1 + 55}, ${x2 + bend} ${y2 - 55}, ${x2} ${y2}`;
}

function nodeStyle(node) {
  if (node.kind === 'food') return { fill: '#2a2113', stroke: '#f59e0b' };
  if (node.derived) return { fill: '#102a2a', stroke: '#2dd4bf' };
  if (node.auto) return { fill: '#151f31', stroke: '#94a3b8' };
  return { fill: '#16233b', stroke: '#60a5fa' };
}

function renderGraphSvg(graph, options = {}) {
  const header = Boolean(options.header);
  const meta = options.meta || {};
  const layout = graph.layout;
  const width = header ? Math.max(layout.width, 880) : layout.width;
  const height = header ? layout.height + HEADER_H : layout.height;
  const dx = header ? Math.max(0, (width - layout.width) / 2) : 0;
  const dy = header ? HEADER_H : 0;
  const parts = [];

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Microsoft YaHei','PingFang SC','Noto Sans SC',sans-serif">`);
  parts.push(`<rect width="${width}" height="${height}" fill="#0b1220"/>`);
  parts.push('<defs><marker id="dep-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#7c8aa0"/></marker></defs>');
  if (header) {
    parts.push(`<text x="32" y="32" fill="#f1f5f9" font-size="20" font-weight="700">${escXml(graph.title)} 依赖图</text>`);
    parts.push(`<text x="32" y="55" fill="#94a3b8" font-size="12">${escXml(graph.training_note || '训练：—')}${meta.generated_at ? ` · 生成于 ${escXml(meta.generated_at)}` : ''}</text>`);
    parts.push('<text x="32" y="76" fill="#64748b" font-size="11">依赖结构只来自官网配方与 plans 种子；UI 校准是展开后的执行层叠加，缺校准不会改变节点、配方或边</text>');
    parts.push('<text x="32" y="96" fill="#64748b" font-size="10">蓝=显式种子 · 青=训练种子 · 灰=自动依赖 · 琥珀=食物 · 虚线=UI未校准(可后补) · 箭头：需求方 → 依赖 · 绿点=满足 红点=不足</text>');
  }

  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  for (const edge of graph.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    parts.push(`<path class="dep-edge" data-from="${escXml(edge.from)}" data-to="${escXml(edge.to)}" d="${edgePath(from, to, dx, dy)}" fill="none" stroke="#64748b" stroke-width="1.5" stroke-opacity="0.85" marker-end="url(#dep-arrow)"/>`);
  }

  for (const node of graph.nodes) {
    const style = nodeStyle(node);
    const classes = ['dep-node'];
    classes.push(node.kind === 'food' ? 'n-food' : node.derived ? 'n-derived' : node.auto ? 'n-auto' : 'n-explicit');
    if (node.ui_uncalibrated) classes.push('uncal');
    if (!node.ok) classes.push('low');
    const x = node.x + dx;
    const y = node.y + dy;
    const dash = node.ui_uncalibrated ? ' stroke-dasharray="6 4"' : '';
    const actionColor = node.kind === 'food'
      ? '#fbbf24'
      : node.ui_uncalibrated
        ? '#fbbf24'
        : '#93a4bd';
    parts.push(`<g class="${classes.join(' ')}" data-id="${escXml(node.id)}">`);
    parts.push(`<title>${escXml(node.label)}</title>`);
    parts.push(`<rect x="${x}" y="${y}" width="${NODE_W}" height="${NODE_H}" rx="10" fill="${style.fill}" stroke="${style.stroke}" stroke-width="1.8"${dash}/>`);
    parts.push(`<circle cx="${x + NODE_W - 16}" cy="${y + 16}" r="4.5" fill="${node.ok ? '#22c55e' : '#ef4444'}"/>`);
    parts.push(`<text x="${x + 14}" y="${y + 21}" fill="#93a4bd" font-size="11" font-family="Consolas, 'Cascadia Mono', monospace">${escXml(node.lines.idLine)}</text>`);
    parts.push(`<text x="${x + 14}" y="${y + 40}" fill="#f1f5f9" font-size="13" font-weight="600">${escXml(node.lines.labelLine)}</text>`);
    parts.push(`<text x="${x + 14}" y="${y + 59}" fill="${node.ok ? '#86efac' : '#fca5a5'}" font-size="11">${escXml(node.lines.stockLine)}</text>`);
    parts.push(`<text x="${x + 14}" y="${y + 75}" fill="${actionColor}" font-size="10">${escXml(node.lines.actionLine)}</text>`);
    parts.push('</g>');
  }

  parts.push('</svg>');
  return parts.join('');
}

function renderHtml(graphs, meta, initialIndex) {
  const payload = JSON.stringify({ meta, graphs, initial: initialIndex })
    .replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Melvor 依赖关系图</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b1220; color: #e2e8f0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
  header { padding: 18px 24px 8px; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  .sub { color: #94a3b8; font-size: 12px; line-height: 1.7; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; padding: 8px 24px 12px; color: #94a3b8; font-size: 12px; border-bottom: 1px solid #1e293b; }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .dot { width: 11px; height: 11px; border-radius: 3px; display: inline-block; border: 2px solid #60a5fa; background: #16233b; }
  .dot.derived { border-color: #2dd4bf; background: #102a2a; }
  .dot.auto { border-color: #94a3b8; background: #151f31; }
  .dot.food { border-color: #f59e0b; background: #2a2113; }
  .dot.uncal { border: 1.5px dashed #fbbf24; background: transparent; }
  .dot.ok { border-color: #22c55e; background: transparent; }
  .dot.low { border-color: #ef4444; background: transparent; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 24px; border-bottom: 1px solid #1e293b; }
  .tab { background: #111c31; color: #cbd5e1; border: 1px solid #334155; border-radius: 7px; padding: 6px 12px; cursor: pointer; font-size: 13px; }
  .tab:hover { border-color: #60a5fa; }
  .tab.active { background: #1d4ed8; border-color: #3b82f6; color: #fff; }
  .tab .goal { color: #fbbf24; font-size: 11px; margin-left: 5px; }
  main { display: flex; height: calc(100vh - 218px); min-height: 420px; }
  #canvasWrap { flex: 1; overflow: auto; padding: 16px; }
  #canvasWrap svg { display: block; }
  aside { width: 340px; flex: none; border-left: 1px solid #1e293b; padding: 14px 18px; overflow: auto; font-size: 13px; }
  aside h2 { font-size: 15px; margin: 0 0 8px; }
  aside .empty { color: #64748b; margin: 0; }
  .kv { display: grid; grid-template-columns: 108px 1fr; gap: 7px 10px; margin: 10px 0; }
  .kv dt { color: #94a3b8; }
  .kv dd { margin: 0; word-break: break-word; }
  .dep-node { cursor: pointer; transition: opacity .15s; }
  .dep-node.dim, .dep-edge.dim { opacity: .12; }
  .dep-node.hl rect { stroke-width: 3; }
  .dep-node:hover rect { filter: drop-shadow(0 0 5px rgba(96,165,250,.55)); }
  .dep-edge.hl { stroke: #93c5fd; stroke-opacity: 1; }
</style>
</head>
<body>
<header>
  <h1>Melvor 依赖关系图</h1>
  <div class="sub">生成于 ${escXml(meta.generated_at)} · 当前目标：${escXml(meta.goal_text)} · 存档：${escXml(meta.state_text)}</div>
  <div class="sub">${escXml(meta.rule_text)}</div>
</header>
<div class="legend">
  <span><i class="dot"></i>显式种子</span>
  <span><i class="dot derived"></i>训练耗材种子</span>
  <span><i class="dot auto"></i>自动依赖</span>
  <span><i class="dot food"></i>食物</span>
  <span><i class="dot uncal"></i>UI 未校准（可后补）</span>
  <span><i class="dot ok"></i>库存满足</span>
  <span><i class="dot low"></i>库存不足</span>
  <span>箭头：需求方 → 依赖的生产/原料</span>
</div>
<nav class="tabs" id="tabs"></nav>
<main>
  <div id="canvasWrap"></div>
  <aside id="details"><p class="empty">点击任意节点查看详情；悬停高亮关联路径</p></aside>
</main>
<script id="graph-data" type="application/json">${payload}</script>
<script>
(function () {
  var data = JSON.parse(document.getElementById('graph-data').textContent);
  var graphs = data.graphs;
  var current = data.initial || 0;
  var tabs = document.getElementById('tabs');
  var wrap = document.getElementById('canvasWrap');
  var details = document.getElementById('details');

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderTabs() {
    tabs.innerHTML = '';
    graphs.forEach(function (g, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab' + (i === current ? ' active' : '');
      b.appendChild(document.createTextNode(g.skill + ' · ' + g.label));
      if (g.is_goal) {
        var tag = document.createElement('span');
        tag.className = 'goal';
        tag.textContent = '当前目标';
        b.appendChild(tag);
      }
      b.addEventListener('click', function () {
        current = i;
        renderTabs();
        renderGraph();
      });
      tabs.appendChild(b);
    });
  }

  function clearHighlight() {
    var nodes = wrap.querySelectorAll('.dep-node');
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove('dim', 'hl');
    var edges = wrap.querySelectorAll('.dep-edge');
    for (var j = 0; j < edges.length; j++) edges[j].classList.remove('dim', 'hl');
  }

  function relatedSet(g, id) {
    var children = {};
    var parents = {};
    g.nodes.forEach(function (n) { children[n.id] = []; parents[n.id] = []; });
    g.edges.forEach(function (e) {
      if (!children[e.from] || !parents[e.to]) return;
      children[e.from].push(e.to);
      parents[e.to].push(e.from);
    });
    var set = {};
    var stack = [id];
    while (stack.length) {
      var cur = stack.pop();
      if (set[cur]) continue;
      set[cur] = true;
      (children[cur] || []).forEach(function (x) { stack.push(x); });
      (parents[cur] || []).forEach(function (x) { stack.push(x); });
    }
    return set;
  }

  function highlight(g, id) {
    var set = relatedSet(g, id);
    var nodes = wrap.querySelectorAll('.dep-node');
    for (var i = 0; i < nodes.length; i++) {
      var nid = nodes[i].getAttribute('data-id');
      nodes[i].classList.toggle('dim', !set[nid]);
      nodes[i].classList.toggle('hl', nid === id);
    }
    var edges = wrap.querySelectorAll('.dep-edge');
    for (var j = 0; j < edges.length; j++) {
      var a = edges[j].getAttribute('data-from');
      var b = edges[j].getAttribute('data-to');
      var onEdge = !!(set[a] && set[b]);
      edges[j].classList.toggle('dim', !onEdge);
      edges[j].classList.toggle('hl', onEdge && (a === id || b === id));
    }
  }

  function kv(rows) {
    var html = '<dl class="kv">';
    rows.forEach(function (row) {
      if (row[1] == null || row[1] === '') return;
      html += '<dt>' + escHtml(row[0]) + '</dt><dd>' + escHtml(row[1]) + '</dd>';
    });
    return html + '</dl>';
  }

  function showDetails(g, id) {
    var n = null;
    g.nodes.forEach(function (x) { if (x.id === id) n = x; });
    if (!n) return;
    var rows = [];
    rows.push(['节点', n.id]);
    rows.push(['标签', n.label]);
    rows.push(['类型', n.type_label]);
    rows.push(['物品', (n.items || []).join(', ')]);
    if (n.kind === 'food') {
      rows.push(['熟食', n.food.current || '未知']);
      rows.push(['库存 / 阈值', n.have + ' / ' + n.need]);
      rows.push(['生料', (n.food.raw || '未知') + ' · ' + n.food.raw_have + ' / ' + n.food.raw_min]);
      rows.push(['食物槽', n.food.slot_food || '空']);
      rows.push(['疗效', n.food.healing == null ? '' : '+' + n.food.healing]);
      rows.push(['选食原因', n.food.selection_reason || '']);
      rows.push(['食物错误', n.food.food_error || '']);
    } else {
      rows.push(['库存 / 阈值', n.have + ' / ' + n.need]);
      rows.push(['战斗安全线', n.combat_min ? String(n.combat_min) : '']);
    }
    rows.push(['状态', n.ok ? '满足' : '不足']);
    rows.push(['生产 playbook', n.playbook || '']);
    rows.push(['action_match', (n.action_match || []).join(', ')]);
    rows.push(['stop_playbook', n.stop_playbook || '']);
    rows.push(['官方配方', [n.recipe_skill, n.recipe_id].filter(Boolean).join(' / ')]);
    rows.push(['UI 校准', n.ui_uncalibrated ? '未校准（执行层可后补，不影响依赖结构）'
      : (n.kind === 'food' ? '动态选食' : '已绑定')]);
    rows.push(['依赖 needs', (n.needs || []).join(', ') || '无']);
    rows.push(['说明', n.note || '']);
    details.innerHTML = '<h2>' + escHtml(n.id) + '</h2>' + kv(rows);
  }

  function renderGraph() {
    var g = graphs[current];
    wrap.innerHTML = g.svg;
    details.innerHTML = '<p class="empty">点击任意节点查看详情；悬停高亮关联路径</p>';
    var nodes = wrap.querySelectorAll('.dep-node');
    for (var i = 0; i < nodes.length; i++) {
      (function (el) {
        el.addEventListener('mouseenter', function () {
          highlight(g, el.getAttribute('data-id'));
        });
        el.addEventListener('mouseleave', clearHighlight);
        el.addEventListener('click', function () {
          showDetails(g, el.getAttribute('data-id'));
          highlight(g, el.getAttribute('data-id'));
        });
      })(nodes[i]);
    }
  }

  renderTabs();
  renderGraph();
})();
</script>
</body>
</html>`;
}

function findSkillName(skills, wanted) {
  const target = String(wanted || '').toLowerCase();
  for (const [name, sk] of Object.entries(skills || {})) {
    if (name.toLowerCase() === target || String(sk.label || '').toLowerCase() === target) {
      return name;
    }
  }
  return null;
}

function chooseInitialIndex(graphs, goalTarget) {
  const indexOf = skill => graphs.findIndex(g => g.skill === skill);
  const goalIdx = goalTarget ? indexOf(goalTarget) : -1;
  if (goalIdx >= 0 && graphs[goalIdx].edges.length > 0) return goalIdx;
  const rangedIdx = indexOf('Ranged');
  if (rangedIdx >= 0) return rangedIdx;
  if (goalIdx >= 0) return goalIdx;
  return graphs.reduce((best, g, i) =>
    (g.edges.length > graphs[best].edges.length ? i : best), 0);
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const plans = planner.loadPlans();
  const uiMap = planner.loadUiMap();
  const recipes = recipeData.loadRecipes();
  const state = readStateSafe();
  const goals = readGoalsSafe();
  const goalTarget = goals && goals.target ? goals.target : null;

  let skills = Object.keys((plans && plans.skills) || {});
  if (opts.skill) {
    const found = findSkillName(plans.skills, opts.skill);
    if (!found) throw new Error(`plans.json 里没有技能：${opts.skill}`);
    skills = [found];
  }

  const graphs = [];
  for (const skill of skills) {
    const graph = buildSkillGraph(skill, plans.skills[skill], state, uiMap, recipes);
    if (!graph.nodes.length) continue;
    layoutGraph(graph);
    graph.is_goal = skill === goalTarget;
    graphs.push(graph);
  }
  if (!graphs.length) {
    throw new Error('没有可展示的依赖节点（当前 plans/存档没有生成任何补给规则）');
  }

  // Put the current goal first, keep the rest in plans order.
  graphs.sort((a, b) => Number(b.is_goal) - Number(a.is_goal));

  const meta = {
    generated_at: new Date().toLocaleString('zh-CN', { hour12: false }),
    goal_text: goalTarget
      ? `${goalTarget}${goals.target_level ? ` → Lv${goals.target_level}` : ''}`
      : '未设置',
    state_text: state.alive
      ? `在线，存档 ${state.save_time || '—'}`
      : `未在线/未读到存档${state.error ? `（${state.error}）` : ''}`,
    rule_text: '依赖结构只由官网配方与 plans 声明的种子决定；UI 校准由 bindSupplyProducers() 在展开后叠加，' +
      '缺校准不会改变节点、配方或边（采样可后补）。训练耗材种子跟随当前已选训练动作。',
    title: 'Melvor 依赖关系图',
  };

  let initialIndex = chooseInitialIndex(graphs, goalTarget);
  if (opts.skill) {
    const found = findSkillName(plans.skills, opts.skill);
    const idx = graphs.findIndex(g => g.skill === found);
    if (idx >= 0) initialIndex = idx;
  }
  for (const graph of graphs) {
    graph.svg = renderGraphSvg(graph, { header: false });
  }

  if (!opts.noHtml) {
    const html = renderHtml(graphs, meta, initialIndex);
    fs.mkdirSync(path.dirname(opts.html), { recursive: true });
    fs.writeFileSync(opts.html, html, 'utf8');
    console.log(`HTML: ${path.relative(ROOT, opts.html)}（${graphs.length} 个技能，初始：${graphs[initialIndex].skill}）`);
  }

  if (!opts.noPng) {
    let pngGraph = graphs[initialIndex];
    if (opts.pngSkill) {
      const wanted = findSkillName(plans.skills, opts.pngSkill);
      const found = graphs.find(g => g.skill === wanted);
      if (!found) throw new Error(`PNG 技能不在图中：${opts.pngSkill}`);
      pngGraph = found;
    }
    try {
      // Lazy require so HTML generation still works without sharp installed.
      // eslint-disable-next-line global-require
      const sharp = require('sharp');
      const svg = renderGraphSvg(pngGraph, { header: true, meta });
      fs.mkdirSync(path.dirname(opts.png), { recursive: true });
      await sharp(Buffer.from(svg)).png().toFile(opts.png);
      console.log(`PNG: ${path.relative(ROOT, opts.png)}（${pngGraph.skill}）`);
    } catch (error) {
      console.error(`PNG 生成失败（HTML 仍可用）：${error.message}`);
    }
  }
}

run().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
});
