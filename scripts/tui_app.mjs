import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BoxRenderable,
  RGBA,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  createCliRenderer,
  fg,
} from '@opentui/core';
import { createStatusService } from './tui_data.mjs';
import { createTuiHost } from './tui_host.mjs';
import {
  ZONES,
  ZONE_IDS,
  buildDetailLines,
  buildFooterLine,
  buildOverview,
  buildStatusModel,
  line,
} from './tui_format.mjs';

export const MIN_OVERVIEW_WIDTH = 100;
export const MIN_OVERVIEW_HEIGHT = 29;

const DEFAULT_FG = RGBA.defaultForeground();
const BORDER_COLOR = RGBA.fromIndex(8);

const TONE_STYLE = {
  default: { color: DEFAULT_FG, bold: false },
  title: { color: RGBA.fromIndex(6), bold: true },
  accent: { color: RGBA.fromIndex(6), bold: true },
  ok: { color: RGBA.fromIndex(2), bold: false },
  warn: { color: RGBA.fromIndex(3), bold: false },
  error: { color: RGBA.fromIndex(1), bold: true },
  muted: { color: RGBA.fromIndex(8), bold: false },
};

function chunkFor(entry) {
  const style = TONE_STYLE[entry.tone] || TONE_STYLE.default;
  const text = String(entry.text ?? '');
  return style.bold
    ? fg(style.color)(bold(text))
    : fg(style.color)(text);
}

export function styledLines(lines) {
  const chunks = [];
  lines.forEach((entry, index) => {
    if (index > 0) chunks.push(fg(DEFAULT_FG)('\n'));
    chunks.push(chunkFor(entry));
  });
  return new StyledText(chunks);
}

function sectionBox(renderer, id, height, onMouseDown) {
  return new BoxRenderable(renderer, {
    id,
    width: '100%',
    height,
    flexShrink: 0,
    flexDirection: 'column',
    onMouseDown,
  });
}

function makeZoneText(renderer, id, height = '100%', wrapMode = 'none') {
  return new TextRenderable(renderer, {
    id,
    content: '',
    width: '100%',
    height,
    wrapMode,
    truncate: false,
    selectable: false,
    focusable: false,
  });
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function createDashboard(renderer, {
  view = null,
  onRefresh = null,
  onQuit = null,
  notice = '',
} = {}) {
  let currentView = view;
  let currentNotice = String(notice ?? '');
  let selectedZone = 'tick';
  let detailOpen = false;
  let destroyed = false;
  let layout = null;

  const contentHost = new BoxRenderable(renderer, {
    id: 'content-host',
    width: '100%',
    flexGrow: 1,
    minHeight: 0,
    flexDirection: 'column',
  });
  const footer = new TextRenderable(renderer, {
    id: 'tui-footer',
    content: '',
    width: '100%',
    height: 1,
    flexShrink: 0,
    wrapMode: 'none',
    truncate: false,
    selectable: false,
    focusable: false,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const appRoot = new BoxRenderable(renderer, {
    id: 'tui-root',
    width: '100%',
    height: '100%',
    flexDirection: 'column',
  });
  renderer.root.add(appRoot);
  appRoot.add(contentHost);
  appRoot.add(footer);

  function selectZone(zoneId, { fromDetail = false } = {}) {
    if (!ZONE_IDS.includes(zoneId)) return;
    const changed = selectedZone !== zoneId;
    selectedZone = zoneId;
    if (detailOpen) {
      renderDetail({ resetScroll: changed || !fromDetail });
    } else {
      renderOverview();
    }
    renderFooter();
    renderer.requestRender();
  }

  function handleZoneMouseDown(zoneId, event) {
    if (!event || event.button !== 0) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    if (detailOpen) return;
    if (selectedZone === zoneId) openDetail();
    else selectZone(zoneId);
  }

  function zoneHandler(zoneId) {
    return event => handleZoneMouseDown(zoneId, event);
  }

  // Overview
  const overviewScroll = new ScrollBoxRenderable(renderer, {
    id: 'overview-scroll',
    width: '100%',
    flexGrow: 1,
    minHeight: 0,
    scrollY: true,
    scrollX: true,
    focusable: false,
    viewportCulling: false,
  });
  overviewScroll.verticalScrollBar.visible = false;
  overviewScroll.horizontalScrollBar.visible = false;

  const overviewContent = new BoxRenderable(renderer, {
    id: 'overview-content',
    width: MIN_OVERVIEW_WIDTH,
    height: MIN_OVERVIEW_HEIGHT,
    flexShrink: 0,
    flexDirection: 'column',
  });
  overviewScroll.add(overviewContent);

  const headerBox = new BoxRenderable(renderer, {
    id: 'zone-tick',
    width: '100%',
    height: 4,
    flexShrink: 0,
    border: ['bottom'],
    borderColor: BORDER_COLOR,
    paddingX: 1,
    onMouseDown: zoneHandler('tick'),
  });
  const headerText = makeZoneText(renderer, 'zone-tick-text', 3);
  headerBox.add(headerText);
  overviewContent.add(headerBox);

  const columnsBox = new BoxRenderable(renderer, {
    id: 'columns',
    width: '100%',
    height: MIN_OVERVIEW_HEIGHT - 11,
    flexShrink: 0,
    flexDirection: 'row',
  });
  overviewContent.add(columnsBox);

  function makeColumn(id, source) {
    const column = new BoxRenderable(renderer, {
      id,
      width: '50%',
      height: '100%',
      border: ['left'],
      borderColor: BORDER_COLOR,
      paddingX: 1,
      flexDirection: 'column',
    });
    const header = makeZoneText(renderer, `${id}-header`, 1);
    column.add(header);
    const sections = {};
    for (const [zoneId, height] of [['action', 4], ['progress', 4], ['chain', 6], ['supplies', 3]]) {
      const box = sectionBox(renderer, `zone-${zoneId}-${source}`, height, zoneHandler(zoneId));
      const text = makeZoneText(renderer, `zone-${zoneId}-${source}-text`, height);
      box.add(text);
      column.add(box);
      sections[zoneId] = { box, text };
    }
    return { column, header, sections };
  }

  const left = makeColumn('column-live', 'live');
  const right = makeColumn('column-tick', 'tick');
  columnsBox.add(left.column);
  columnsBox.add(right.column);

  const historyBox = new BoxRenderable(renderer, {
    id: 'zone-history',
    width: '100%',
    height: 7,
    flexShrink: 0,
    border: ['top'],
    borderColor: BORDER_COLOR,
    paddingX: 1,
    onMouseDown: zoneHandler('history'),
  });
  const historyText = makeZoneText(renderer, 'zone-history-text', 6);
  historyBox.add(historyText);
  overviewContent.add(historyBox);

  // Detail page
  const detailRoot = new BoxRenderable(renderer, {
    id: 'detail-root',
    width: '100%',
    height: '100%',
    flexDirection: 'column',
    paddingX: 1,
  });
  const detailHeaderBox = new BoxRenderable(renderer, {
    id: 'detail-header',
    width: '100%',
    height: 2,
    flexShrink: 0,
    border: ['bottom'],
    borderColor: BORDER_COLOR,
  });
  const detailHeaderText = makeZoneText(renderer, 'detail-header-text', 1);
  detailHeaderBox.add(detailHeaderText);
  const detailScroll = new ScrollBoxRenderable(renderer, {
    id: 'detail-scroll',
    width: '100%',
    flexGrow: 1,
    minHeight: 0,
    scrollY: true,
    scrollX: false,
    focusable: false,
  });
  detailScroll.verticalScrollBar.visible = false;
  const detailBody = new TextRenderable(renderer, {
    id: 'detail-body',
    content: '',
    width: '100%',
    wrapMode: 'char',
    selectable: false,
    focusable: false,
  });
  detailScroll.add(detailBody);
  detailRoot.add(detailHeaderBox);
  detailRoot.add(detailScroll);

  contentHost.add(overviewScroll);

  function applyLayout() {
    const width = Math.max(1, Number(renderer.width) || MIN_OVERVIEW_WIDTH);
    const height = Math.max(1, Number(renderer.height) || 30);
    const contentWidth = Math.max(width, MIN_OVERVIEW_WIDTH);
    const viewportHeight = Math.max(1, height - 1); // footer
    const contentHeight = Math.max(viewportHeight, MIN_OVERVIEW_HEIGHT);
    const columnsHeight = contentHeight - 11;
    const chainHeight = columnsHeight - 12;
    const leftWidth = Math.floor(contentWidth / 2);
    const rightWidth = contentWidth - leftWidth;
    layout = { width, height, contentWidth, contentHeight, columnsHeight, chainHeight, leftWidth, rightWidth };

    overviewContent.width = contentWidth;
    overviewContent.height = contentHeight;
    headerBox.width = contentWidth;
    headerText.height = 3;
    columnsBox.width = contentWidth;
    columnsBox.height = columnsHeight;
    left.column.width = leftWidth;
    left.column.height = columnsHeight;
    right.column.width = rightWidth;
    right.column.height = columnsHeight;
    for (const side of [left, right]) {
      side.sections.chain.box.height = chainHeight;
      side.sections.chain.text.height = chainHeight;
    }
    historyBox.width = contentWidth;
    historyText.height = 6;
  }

  function renderOverview() {
    if (!currentView || !layout) return;
    const overview = buildOverview(currentView, {
      selectedZone,
      leftWidth: layout.leftWidth,
      rightWidth: layout.rightWidth,
      contentWidth: layout.contentWidth,
      contentHeight: layout.contentHeight,
    });
    const savedTop = overviewScroll.scrollTop;
    const savedLeft = overviewScroll.scrollLeft;
    headerText.content = styledLines(overview.header);
    left.header.content = styledLines([overview.left.header]);
    right.header.content = styledLines([overview.right.header]);
    for (const zoneId of ['action', 'progress', 'chain', 'supplies']) {
      left.sections[zoneId].text.content = styledLines(overview.left[zoneId]);
      right.sections[zoneId].text.content = styledLines(overview.right[zoneId]);
    }
    historyText.content = styledLines(overview.history);
    overviewScroll.scrollTo({ x: savedLeft, y: savedTop });
  }

  function renderFooter() {
    const footerLine = buildFooterLine({
      width: Math.max(1, (Number(renderer.width) || 120) - 2),
      height: Math.max(1, Number(renderer.height) || 30),
      refreshing: Boolean(currentView && currentView.liveMeta && currentView.liveMeta.refreshing),
      notice: currentNotice,
    });
    footer.content = styledLines([footerLine]);
  }

  function renderDetail({ resetScroll = false } = {}) {
    if (!currentView) return;
    const zone = ZONES.find(z => z.id === selectedZone) || ZONES[0];
    const savedTop = detailScroll.scrollTop;
    detailHeaderText.content = styledLines([
      line(`[${zone.key}] ${zone.label} · 完整详情 · Esc 返回总览 · r 刷新`, 'title'),
    ]);
    detailBody.content = styledLines(buildDetailLines(currentView, selectedZone));
    detailScroll.scrollTo(resetScroll ? 0 : savedTop);
  }

  function openDetail() {
    if (detailOpen || !currentView) return;
    detailOpen = true;
    contentHost.remove(overviewScroll);
    contentHost.add(detailRoot);
    renderDetail({ resetScroll: true });
    renderFooter();
    renderer.requestRender();
  }

  function closeDetail() {
    if (!detailOpen) return;
    detailOpen = false;
    contentHost.remove(detailRoot);
    contentHost.add(overviewScroll);
    renderOverview();
    renderFooter();
    renderer.requestRender();
  }

  function scrollActive(delta, unit) {
    const target = detailOpen ? detailScroll : overviewScroll;
    if (!target) return;
    if (unit) target.scrollBy(delta, unit);
    else target.scrollBy(delta);
  }

  function handleKey(key) {
    if (!key) return;
    const name = String(key.name || '');
    const sequence = String(key.sequence || '');
    const ctrl = Boolean(key.ctrl);
    if (ctrl && (name === 'c' || sequence === '\x03')) {
      if (typeof onQuit === 'function') onQuit();
      return;
    }
    if (ctrl || key.meta) return;
    if (name === 'q') {
      if (typeof onQuit === 'function') onQuit();
      return;
    }
    if (name === 'r') {
      if (typeof onRefresh === 'function') onRefresh();
      return;
    }
    if (name === 'tab') {
      const index = ZONE_IDS.indexOf(selectedZone);
      const next = (index + (key.shift ? -1 : 1) + ZONE_IDS.length) % ZONE_IDS.length;
      selectZone(ZONE_IDS[next]);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name.length === 1 && name >= '1' && name <= '6') {
      selectZone(ZONE_IDS[Number(name) - 1]);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if ((name === 'return' || name === 'enter') && !detailOpen) {
      openDetail();
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'escape') {
      if (detailOpen) closeDetail();
      return;
    }
    if (name === 'up' || name === 'k') {
      scrollActive(-1);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'down' || name === 'j') {
      scrollActive(1);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'pageup' || name === 'b') {
      scrollActive(-1, 'viewport');
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'pagedown' || name === ' ') {
      scrollActive(1, 'viewport');
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'home' || (name === 'g' && !key.shift)) {
      const target = detailOpen ? detailScroll : overviewScroll;
      target.scrollTo(0);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (name === 'end' || (name === 'g' && key.shift)) {
      const target = detailOpen ? detailScroll : overviewScroll;
      target.scrollTo(Infinity);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }
    if (!detailOpen && (name === 'left' || name === 'h' || name === 'right' || name === 'l')) {
      const step = depth => {
        const max = Math.max(0, overviewContent.width - (Number(renderer.width) || overviewContent.width));
        overviewScroll.scrollTo({ x: clamp(overviewScroll.scrollLeft + depth, 0, max), y: overviewScroll.scrollTop });
      };
      if (name === 'left' || name === 'h') step(-4);
      else step(4);
      if (typeof key.preventDefault === 'function') key.preventDefault();
    }
  }

  function update(nextView) {
    if (destroyed || !nextView) return;
    currentView = nextView;
    applyLayout();
    if (detailOpen) renderDetail();
    else renderOverview();
    renderFooter();
    renderer.requestRender();
  }

  function setNotice(text) {
    if (destroyed) return;
    currentNotice = String(text ?? '');
    renderFooter();
    renderer.requestRender();
  }

  const onResize = () => {
    if (destroyed || !currentView) return;
    update(currentView);
  };
  const onKeypress = key => handleKey(key);
  renderer.keyInput.on('keypress', onKeypress);
  if (typeof renderer.on === 'function') renderer.on('resize', onResize);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    renderer.keyInput.off('keypress', onKeypress);
    if (typeof renderer.off === 'function') renderer.off('resize', onResize);
  }

  applyLayout();
  if (currentView) {
    renderOverview();
    renderFooter();
  }

  return {
    update,
    destroy,
    handleKey,
    state: () => ({ selectedZone, detailOpen, width: layout && layout.width, height: layout && layout.height }),
    openDetail,
    closeDetail,
    selectZone,
    setNotice,
  };
}

export async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('TUI 需要在交互式终端中运行（Windows Terminal 等）。');
    return 1;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const host = createTuiHost();
  if (!host.ok) {
    console.error(host.error);
    return 1;
  }
  const service = createStatusService({ root });
  service.readFiles();
  let currentView = buildStatusModel(service.getModel());
  let shutdownPromise = null;
  let dashboard = null;
  let renderer = null;
  let unsubscribe = null;

  function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      if (unsubscribe) { unsubscribe(); unsubscribe = null; }
      if (dashboard) dashboard.setNotice('正在停止值守，等待本轮 tick 收尾…');
      service.stop();
      try {
        await host.stopAndWait();
      } catch (_) {
        // The scheduler records tick/start failures; keep tearing down the UI.
      }
      if (dashboard) { dashboard.destroy(); dashboard = null; }
      if (renderer) {
        try { renderer.destroy(); } catch (_) { /* terminal may already be gone */ }
        try { await renderer.closed; } catch (_) { /* ignore */ }
        renderer = null;
      }
    })();
    return shutdownPromise;
  }

  try {
    renderer = await createCliRenderer({
      exitOnCtrlC: false,
      useMouse: true,
      enableMouseMovement: false,
      autoFocus: false,
    });
    try { renderer.setTerminalTitle('Melvor2Guard 值守观察台（TUI 托管）'); } catch (_) { /* optional */ }
    dashboard = createDashboard(renderer, {
      view: currentView,
      onRefresh: () => { service.refreshLive(); },
      onQuit: () => { void shutdown(); },
    });
    unsubscribe = service.onChange(() => {
      if (shutdownPromise || !dashboard) return;
      currentView = buildStatusModel(service.getModel());
      dashboard.update(currentView);
    });
    service.start();
    host.start().catch((err) => {
      if (shutdownPromise || !dashboard) return;
      dashboard.setNotice(`值守启动失败：${err && err.message ? err.message : err}`);
    });
    return await new Promise(resolve => {
      renderer.once('destroy', () => resolve(0));
    });
  } catch (err) {
    await shutdown();
    throw err;
  } finally {
    await shutdown();
  }
}
