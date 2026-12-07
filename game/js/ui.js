/*
 * ui.js — HUD, title/death/pause screens, toasts and the castle minimap.
 *
 * Zero dependencies and zero engine imports: the integration layer owns input
 * and calls this object every frame. All DOM ids come from the contract in
 * GAME_DESIGN.md; missing optional elements are simply skipped so the module
 * stays usable while the markup is being assembled.
 *
 * The minimap paints data.cells (a sparse 64x47 grid, more generally
 * meta.mapWidth x meta.mapHeight) with the 12 area colours, highlights the
 * current room and drops a marker for the player inside it. A cached static
 * canvas keeps the per-frame cost to one blit plus a handful of rectangles.
 */

/* Mirrors demo/js/palette.js so the HUD and the map demo read the same 12
 * area colours even though castle.json only carries area ids. */
const FALLBACK_AREA_COLORS = [
  '#c8553d', '#8e5ea2', '#4f7cac', '#c06c84',
  '#6a994e', '#2a9d8f', '#e9c46a', '#3d5a80',
  '#b5651d', '#d4a373', '#7f4f24', '#9d4edd',
];

const FALLBACK_AREA_KEYS = [
  'CORRIDOR', 'CHAPEL', 'STUDY', 'DANCE_HALL',
  'QUARTERS', 'GARDEN', 'CLOCK_TOWER', 'RESERVOIR',
  'ARENA', 'TOP_FLOOR', 'FORBIDDEN', 'REALM',
];

const UNKNOWN_AREA_COLOR = '#8a93a8';

const OPTIONAL_KILL_SELECTORS = [
  '#kill-count', '#kills', '#stat-kills', '#hud-kills',
  '[data-stat="kills"]', '[data-hud="kills"]',
];

const OPTIONAL_TIME_SELECTORS = [
  '#elapsed', '#time', '#timer', '#stat-time', '#hud-time',
  '[data-stat="time"]', '[data-stat="elapsed"]', '[data-hud="time"]',
];

const DEFAULT_HINT = '← → move · SPACE jump · J attack · K dash · ESC pause · M map';
const TOAST_VISIBLE_MS = 2200;
const UNITS_PER_PIXEL = 1 / 32;

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function normaliseName(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function hash2(x, y, salt = 0) {
  const value = Math.sin((x + salt * 17.13) * 127.1 + (y - salt * 7.31) * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function parseHexColor(value) {
  const text = String(value || '').trim();
  let match = /^#([0-9a-f]{6})$/i.exec(text);
  if (match) {
    const n = parseInt(match[1], 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  match = /^#([0-9a-f]{3})$/i.exec(text);
  if (match) {
    const h = match[1];
    return [
      parseInt(h[0] + h[0], 16),
      parseInt(h[1] + h[1], 16),
      parseInt(h[2] + h[2], 16),
    ];
  }
  return null;
}

function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}

export function createUI(data) {
  const doc = typeof document !== 'undefined' ? document : null;
  const safeData = data || {};
  const cells = Array.isArray(safeData.cells) ? safeData.cells : [];
  const areas = Array.isArray(safeData.areas) ? safeData.areas : [];
  const redSouls = Array.isArray(safeData.gameplay && safeData.gameplay.redSouls)
    ? safeData.gameplay.redSouls
    : [];
  const mapWidth = Math.max(1, Number(safeData.meta && safeData.meta.mapWidth) || 64);
  const mapHeight = Math.max(1, Number(safeData.meta && safeData.meta.mapHeight) || 47);

  const el = {
    title: doc && doc.getElementById('title-screen'),
    death: doc && doc.getElementById('death-screen'),
    pause: doc && doc.getElementById('pause-screen'),
    hud: doc && doc.getElementById('hud'),
    hp: doc && doc.getElementById('hp-fill'),
    mp: doc && doc.getElementById('mp-fill'),
    souls: doc && doc.getElementById('soul-count'),
    room: doc && doc.getElementById('room-name'),
    minimap: doc && doc.getElementById('minimap'),
    toast: doc && doc.getElementById('toast'),
    hint: doc && doc.getElementById('hint'),
  };

  /* ------------------------------------------------------------------ */
  /* Area colours. data.areas may grow a colour field later; until then   */
  /* fall back to the map demo's palette, matched by id and then by name.  */
  /* ------------------------------------------------------------------ */

  const areaColors = new Map(); // id -> { rgb, name }
  const areaColorsByName = new Map();

  function registerAreaColor(id, rawColor, name) {
    const rgb = parseHexColor(rawColor);
    if (!rgb) return;
    if (Number.isFinite(id)) areaColors.set(id, { rgb, name: name || '' });
    if (name) areaColorsByName.set(normaliseName(name), rgb);
  }

  for (let i = 0; i < FALLBACK_AREA_COLORS.length; i += 1) {
    registerAreaColor(i, FALLBACK_AREA_COLORS[i], FALLBACK_AREA_KEYS[i]);
  }

  const areaById = new Map();
  for (const area of areas) {
    if (!area) continue;
    const id = Number(area.id);
    const name = area.name || area.short || '';
    let rgb = parseHexColor(area.color);
    if (!rgb) {
      // If the export ever renumbers areas, names still map to the palette.
      rgb = areaColorsByName.get(normaliseName(area.short))
        || areaColorsByName.get(normaliseName(area.name))
        || areaColorsByName.get(normaliseName(area.key));
    }
    if (!rgb) {
      rgb = parseHexColor(FALLBACK_AREA_COLORS[
        Number.isFinite(id) ? ((id % 12) + 12) % 12 : -1
      ]) || parseHexColor(UNKNOWN_AREA_COLOR);
    }
    if (Number.isFinite(id)) areaColors.set(id, { rgb, name });
    const keys = [area.short, area.name, area.key].filter(Boolean);
    for (const key of keys) areaColorsByName.set(normaliseName(key), rgb);
    if (Number.isFinite(id)) areaById.set(id, area);
  }

  function areaColorRgb(areaId) {
    const id = Number(areaId);
    if (Number.isFinite(id) && areaColors.has(id)) return areaColors.get(id).rgb;
    return parseHexColor(UNKNOWN_AREA_COLOR);
  }

  function areaDisplayName(areaId) {
    const id = Number(areaId);
    const area = Number.isFinite(id) ? areaById.get(id) : null;
    if (area) return area.name || area.short || `Area ${id}`;
    return Number.isFinite(id) && id >= 0 ? `Area ${id}` : '';
  }

  /* Cells grouped by (area, room), used for the room highlight. */
  const cellsByRoom = new Map();
  for (const cell of cells) {
    if (!cell || !Number.isFinite(cell.x) || !Number.isFinite(cell.y)) continue;
    const key = `${cell.area}:${cell.room}`;
    let list = cellsByRoom.get(key);
    if (!list) {
      list = [];
      cellsByRoom.set(key, list);
    }
    list.push(cell);
  }

  /* ------------------------------------------------------------------ */
  /* Optional text readouts (the reference markup has no kill/time nodes,   */
  /* but another host page may add them).                                  */
  /* ------------------------------------------------------------------ */

  function queryAll(selectors) {
    if (!doc) return [];
    const seen = new Set();
    for (const selector of selectors) {
      let found = [];
      try {
        found = doc.querySelectorAll(selector);
      } catch {
        found = [];
      }
      for (const node of found) seen.add(node);
    }
    return [...seen];
  }

  const killNodes = queryAll(OPTIONAL_KILL_SELECTORS);
  const timeNodes = queryAll(OPTIONAL_TIME_SELECTORS);
  const optionalState = new Map();

  function setOptionalText(nodes, key, text) {
    if (!nodes.length || text === undefined || text === null) return;
    if (optionalState.get(key) === text) return;
    optionalState.set(key, text);
    for (const node of nodes) node.textContent = text;
  }

  /* ------------------------------------------------------------------ */
  /* Bars: the markup styles the fill with transform scaleX and a CSS      */
  /* transition, so writing the target scale is enough for smooth motion.  */
  /* ------------------------------------------------------------------ */

  function configureBar(node) {
    if (!node || !node.style) return;
    node.style.transformOrigin = 'left center';
    let hasTransition = false;
    try {
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(node);
        hasTransition = (parseFloat(style.transitionDuration) || 0) > 0;
      }
    } catch {
      hasTransition = false;
    }
    if (!hasTransition) node.style.transition = 'transform 160ms ease-out';
  }

  configureBar(el.hp);
  configureBar(el.mp);

  function setBar(node, fraction) {
    if (!node || !node.style) return;
    const value = clamp(Number(fraction) || 0, 0, 1);
    node.style.transform = `scaleX(${value.toFixed(4)})`;
  }

  /* ------------------------------------------------------------------ */
  /* Static HUD text.                                                     */
  /* ------------------------------------------------------------------ */

  let soulPrefix = '';
  if (el.souls) {
    const text = (el.souls.textContent || '').trim();
    const match = /^([^\d]*)/.exec(text);
    const prefix = match ? match[1].replace(/\s+$/, '') : '';
    soulPrefix = prefix || (text ? '' : 'SOULS');
  }

  if (el.hint && !(el.hint.textContent || '').trim()) {
    el.hint.textContent = DEFAULT_HINT;
  }

  let lastSoulsText = null;
  let lastRoomText = null;

  function roomText(state) {
    const room = state && state.room;
    if (!room) return state && state.roomKey ? String(state.roomKey) : '';
    const areaName = room.areaName || areaDisplayName(room.area);
    const roomName = room.name && room.name !== room.key ? room.name : (room.key || '');
    const fallback = Number.isFinite(room.room) ? `Room ${room.room}` : '';
    const tail = roomName || fallback;
    if (!tail) return areaName || '';
    return areaName ? `${areaName} · ${tail}` : tail;
  }

  /* ------------------------------------------------------------------ */
  /* Screens and toast.                                                   */
  /* ------------------------------------------------------------------ */

  function setVisible(node, visible) {
    if (!node) return;
    node.hidden = !visible;
    node.setAttribute('aria-hidden', visible ? 'false' : 'true');
  }

  function showTitle() {
    setVisible(el.title, true);
    setVisible(el.death, false);
    setVisible(el.pause, false);
    if (el.hud) el.hud.hidden = true;
  }

  function hideTitle() {
    setVisible(el.title, false);
    if (el.hud) el.hud.hidden = false;
    layoutMinimap();
    drawMinimap(lastState);
  }

  function showDeath() {
    setVisible(el.death, true);
  }

  function hideDeath() {
    setVisible(el.death, false);
  }

  function showPause(visible) {
    setVisible(el.pause, Boolean(visible));
  }

  let toastTimer = 0;
  let toastHideTimer = 0;

  function toast(text) {
    const node = el.toast;
    if (!node) return;
    const message = String(text == null ? '' : text);
    const alreadyShown = node.classList.contains('show');
    node.textContent = message;
    node.hidden = false;
    if (!alreadyShown) {
      // Restart the opacity transition from a clean frame.
      node.classList.remove('show');
      void node.offsetWidth;
      node.classList.add('show');
    }
    if (toastTimer) clearTimeout(toastTimer);
    if (toastHideTimer) clearTimeout(toastHideTimer);
    toastTimer = setTimeout(() => {
      toastTimer = 0;
      node.classList.remove('show');
      toastHideTimer = setTimeout(() => {
        toastHideTimer = 0;
        node.hidden = true;
      }, 280);
    }, TOAST_VISIBLE_MS);
  }

  /* ------------------------------------------------------------------ */
  /* Minimap.                                                             */
  /* ------------------------------------------------------------------ */

  const canvas = el.minimap && el.minimap.tagName === 'CANVAS' ? el.minimap : null;
  const baseWidth = (canvas && canvas.width) || 192;
  const baseHeight = (canvas && canvas.height) || 141;
  let ctx = null;
  let staticCanvas = null;
  let staticDirty = true;
  let view = null; // { cssWidth, cssHeight, dpr, cellSize, originX, originY }
  let mapVisible = canvas ? !canvas.classList.contains('hidden-map') : false;
  let lastState = null;

  function layoutMinimap() {
    if (!canvas) return;
    let cssWidth = 0;
    let cssHeight = 0;
    try {
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(canvas);
        cssWidth = parseFloat(style.width) || 0;
        cssHeight = parseFloat(style.height) || 0;
      }
    } catch {
      cssWidth = 0;
      cssHeight = 0;
    }
    if ((!cssWidth || !cssHeight) && typeof canvas.getBoundingClientRect === 'function') {
      const rect = canvas.getBoundingClientRect();
      cssWidth = cssWidth || rect.width || 0;
      cssHeight = cssHeight || rect.height || 0;
    }
    if (!cssWidth || !cssHeight) {
      cssWidth = baseWidth;
      cssHeight = baseHeight;
    }
    const dpr = Math.min(Math.max(Number(typeof globalThis !== 'undefined' ? globalThis.devicePixelRatio : 1) || 1, 1), 3);
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));

    if (!view || pixelWidth !== canvas.width || pixelHeight !== canvas.height
      || view.cssWidth !== cssWidth || view.cssHeight !== cssHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      const cellSize = Math.min(cssWidth / mapWidth, cssHeight / mapHeight);
      view = {
        cssWidth,
        cssHeight,
        dpr,
        cellSize,
        originX: (cssWidth - cellSize * mapWidth) / 2,
        originY: (cssHeight - cellSize * mapHeight) / 2,
      };
      staticDirty = true;
    }
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
  }

  function rebuildStaticMap() {
    if (!canvas || !ctx || !view || !doc) return;
    if (!staticCanvas) staticCanvas = doc.createElement('canvas');
    staticCanvas.width = canvas.width;
    staticCanvas.height = canvas.height;
    const target = staticCanvas.getContext('2d');
    if (!target) return;
    target.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    target.clearRect(0, 0, view.cssWidth, view.cssHeight);

    const size = view.cellSize;
    const inset = size >= 4 ? size * 0.07 : 0;

    for (const cell of cells) {
      if (!cell || cell.x < 0 || cell.y < 0 || cell.x >= mapWidth || cell.y >= mapHeight) continue;
      const rgb = areaColorRgb(cell.area);
      // Room-level variation separates rooms inside one area; the per-cell
      // jitter keeps large corridor blocks from reading as flat vector art.
      const roomTone = 0.78 + hash2(cell.area || 0, cell.room || 0, 9) * 0.22;
      const cellTone = 0.94 + hash2(cell.x, cell.y, 3) * 0.12;
      const tone = roomTone * cellTone;
      target.fillStyle = `rgb(${Math.round(rgb[0] * tone)},${Math.round(rgb[1] * tone)},${Math.round(rgb[2] * tone)})`;
      target.fillRect(
        view.originX + cell.x * size + inset,
        view.originY + cell.y * size + inset,
        size - inset * 2,
        size - inset * 2,
      );
    }
    staticDirty = false;
  }

  function roomHighlightBox(state) {
    if (!state) return null;
    const room = state.room;
    if (room && Number.isFinite(room.mapX) && Number.isFinite(room.mapY)
      && Number.isFinite(room.widthCells) && Number.isFinite(room.heightCells)) {
      return {
        x: room.mapX,
        y: room.mapY,
        w: Math.max(1, room.widthCells),
        h: Math.max(1, room.heightCells),
      };
    }
    return null;
  }

  function drawMinimap(state) {
    lastState = state || lastState;
    if (!canvas || !mapVisible) return;
    if (el.hud && el.hud.hidden) return;
    if (!view) layoutMinimap();
    if (!view) return;
    if (!ctx) {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        return;
      }
      if (!ctx) return;
    }
    if (staticDirty) rebuildStaticMap();

    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.cssWidth, view.cssHeight);
    if (staticCanvas) ctx.drawImage(staticCanvas, 0, 0, view.cssWidth, view.cssHeight);

    const room = state && state.room;
    if (!room) return;
    const size = view.cellSize;
    const now = typeof performance !== 'undefined' && performance.now
      ? performance.now() / 1000
      : Date.now() / 1000;
    const pulse = 0.5 + 0.5 * Math.sin(now * 2.8);

    const list = Number.isFinite(room.area) && Number.isFinite(room.room)
      ? cellsByRoom.get(`${room.area}:${room.room}`)
      : null;
    const box = roomHighlightBox(state);

    let bounds = null;
    if (list && list.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const cell of list) {
        if (cell.x < minX) minX = cell.x;
        if (cell.y < minY) minY = cell.y;
        if (cell.x > maxX) maxX = cell.x;
        if (cell.y > maxY) maxY = cell.y;
      }
      bounds = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
    }

    const highlight = bounds || box;
    if (highlight) {
      ctx.save();
      ctx.shadowColor = 'rgba(255, 206, 120, 0.85)';
      ctx.shadowBlur = 6;
      if (list && list.length) {
        ctx.fillStyle = `rgba(255, 216, 145, ${0.18 + pulse * 0.12})`;
        for (const cell of list) {
          ctx.fillRect(
            view.originX + cell.x * size + 0.25,
            view.originY + cell.y * size + 0.25,
            Math.max(1, size - 0.5),
            Math.max(1, size - 0.5),
          );
        }
      } else {
        ctx.fillStyle = `rgba(255, 216, 145, ${0.12 + pulse * 0.1})`;
        ctx.fillRect(
          view.originX + highlight.x * size,
          view.originY + highlight.y * size,
          highlight.w * size,
          highlight.h * size,
        );
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(255, 232, 178, ${0.68 + pulse * 0.3})`;
      ctx.strokeRect(
        view.originX + highlight.x * size + 0.5,
        view.originY + highlight.y * size + 0.5,
        Math.max(1, highlight.w * size - 1),
        Math.max(1, highlight.h * size - 1),
      );
      ctx.restore();
    }

    // Player marker: convert world units to a position inside the room's
    // rectangle on the map. World y grows upward while map y grows downward.
    const player = state.player;
    if (player && Number.isFinite(player.x) && Number.isFinite(player.y) && box) {
      const pixelWidth = Number(room.pixelWidth) || Math.max(1, room.widthCells * 256);
      const pixelHeight = Number(room.pixelHeight) || Math.max(1, room.heightCells * 256);
      const u = clamp(player.x / UNITS_PER_PIXEL / pixelWidth, 0, 0.999);
      const v = clamp(1 - player.y / UNITS_PER_PIXEL / pixelHeight, 0, 0.999);
      const mx = view.originX + (box.x + u * box.w) * size;
      const my = view.originY + (box.y + v * box.h) * size;
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(1.3, size * 0.62), 0, Math.PI * 2);
      ctx.fillStyle = '#fff2cc';
      ctx.shadowColor = 'rgba(255, 205, 110, 0.95)';
      ctx.shadowBlur = 7;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(0.7, size * 0.28), 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }
  }

  function toggleMap(force) {
    if (!canvas) return false;
    mapVisible = typeof force === 'boolean' ? force : !mapVisible;
    canvas.classList.toggle('hidden-map', !mapVisible);
    canvas.setAttribute('aria-hidden', mapVisible ? 'false' : 'true');
    if (mapVisible) {
      layoutMinimap();
      drawMinimap(lastState);
    }
    return mapVisible;
  }

  if (canvas) {
    canvas.setAttribute('aria-hidden', mapVisible ? 'false' : 'true');
    layoutMinimap();
  }

  /* ------------------------------------------------------------------ */
  /* Frame update.                                                        */
  /* ------------------------------------------------------------------ */

  function update(state) {
    lastState = state || lastState;
    if (!state) return;

    const player = state.player || {};
    if (player.maxHp > 0) setBar(el.hp, player.hp / player.maxHp);
    else if (Number.isFinite(player.hp) && player.hp <= 0) setBar(el.hp, 0);
    if (player.maxMp > 0) setBar(el.mp, player.mp / player.maxMp);

    const stats = state.stats || {};
    const souls = Number.isFinite(stats.souls)
      ? stats.souls
      : (Number.isFinite(player.souls) ? player.souls : 0);
    if (el.souls) {
      let text = soulPrefix ? `${soulPrefix} ${souls}` : String(souls);
      const equipped = Number.isFinite(player.equippedRedSoul) ? player.equippedRedSoul : null;
      if (equipped !== null) {
        const info = redSouls.find((entry) => entry && entry.index === equipped);
        const label = info && info.name ? info.name : 'RED';
        const cost = info && Number.isFinite(info.mpCost) ? ` ${info.mpCost}MP` : '';
        text += `  ·  U ${label}${cost}`;
      }
      if (text !== lastSoulsText) {
        lastSoulsText = text;
        el.souls.textContent = text;
      }
    }

    if (el.room) {
      const text = roomText(state);
      if (text !== lastRoomText) {
        lastRoomText = text;
        el.room.textContent = text;
      }
    }

    setOptionalText(killNodes, 'kills', Number.isFinite(stats.kills) ? String(stats.kills) : undefined);
    setOptionalText(timeNodes, 'time', Number.isFinite(stats.elapsed) ? formatClock(stats.elapsed) : undefined);

    if (mapVisible) drawMinimap(state);
  }

  function resize() {
    if (!canvas) return;
    layoutMinimap();
    if (mapVisible) drawMinimap(lastState);
  }

  return {
    update,
    showTitle,
    hideTitle,
    showDeath,
    hideDeath,
    showPause,
    toggleMap,
    toast,
    resize,
    // Convenience for tests/debugging; not part of the hard contract.
    get mapVisible() { return mapVisible; },
  };
}
