import { ENTITY_KINDS } from './data.js';

const KIND_LABELS = {
  enemy: 'Enemies',
  object: 'Objects',
  pickupSource: 'Pickups',
  item: 'Items',
  hardModeItem: 'Hard Mode',
  completionItem: 'Completion',
};

const NUMBER = new Intl.NumberFormat('en-US');

const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
})[character]);

function aggregateNames(list) {
  const counts = new Map();
  for (const entry of list || []) {
    if (!entry || !entry.name) continue;
    counts.set(entry.name, (counts.get(entry.name) || 0) + 1);
  }
  return [...counts.entries()];
}

function nameChips(list, emptyText) {
  const entries = aggregateNames(list);
  if (!entries.length) return `<p class="empty">${escapeHTML(emptyText)}</p>`;
  return `<div class="chips">${entries.map(([name, count]) => (
    `<span class="chip">${escapeHTML(name)}${count > 1 ? ` <b>×${count}</b>` : ''}</span>`
  )).join('')}</div>`;
}

export function setupUI({ data, onAreaFilter, onInfoClose }) {
  const kpiCells = document.getElementById('kpi-cells');
  const kpiRooms = document.getElementById('kpi-rooms');
  const kpiSave = document.getElementById('kpi-save');
  const kpiWarp = document.getElementById('kpi-warp');
  const legend = document.getElementById('legend');
  const infoPanel = document.getElementById('info-panel');
  const tooltip = document.getElementById('tooltip');
  const hintMeta = document.getElementById('hint-meta');
  const hintAuto = document.getElementById('hint-auto');
  const loading = document.getElementById('loading');
  const errorScreen = document.getElementById('error-screen');
  const errorMessage = document.getElementById('error-message');

  let activeFilter = null;
  const legendButtons = new Map();

  kpiCells.textContent = NUMBER.format(data.stats.cells);
  kpiRooms.textContent = NUMBER.format(data.stats.rooms);
  kpiSave.textContent = NUMBER.format(data.stats.save);
  kpiWarp.textContent = NUMBER.format(data.stats.warp);

  // Actual cell counts per area (the JSON's counts are informative, but the
  // map itself is the source of truth for the legend).
  const areaCellCounts = new Map();
  for (const cell of data.cells) {
    areaCellCounts.set(cell.area, (areaCellCounts.get(cell.area) || 0) + 1);
  }

  function setFilter(next, notify = true) {
    activeFilter = next;
    for (const [areaId, button] of legendButtons) {
      const isActive = areaId === next;
      button.classList.toggle('active', isActive);
      button.classList.toggle('dimmed', next !== null && !isActive);
      button.setAttribute('aria-pressed', String(isActive));
    }
    if (notify) onAreaFilter(next);
  }

  for (const area of data.areas) {
    const color = area.color || '#8a93a8';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'legend-item';
    button.setAttribute('aria-pressed', 'false');
    button.title = `Isolate ${area.name}`;

    const swatch = document.createElement('span');
    swatch.className = 'legend-swatch';
    swatch.style.background = color;
    swatch.style.color = color;

    const name = document.createElement('span');
    name.className = 'legend-name';
    name.textContent = area.short || area.name;

    const count = document.createElement('span');
    count.className = 'legend-count';
    count.textContent = NUMBER.format(areaCellCounts.get(area.id) || area.cellCount || 0);

    button.append(swatch, name, count);
    button.addEventListener('click', () => {
      setFilter(activeFilter === area.id ? null : area.id);
    });
    legend.append(button);
    legendButtons.set(area.id, button);
  }

  function hideInfo() {
    infoPanel.hidden = true;
  }

  function showInfo(cell, room, area) {
    if (!cell) {
      hideInfo();
      return;
    }
    const areaSafe = area || { name: 'Unknown Area', short: 'Unknown', color: '#8a93a8' };
    const color = areaSafe.color || '#8a93a8';
    const roomKey = room ? room.key : `ROOM ${cell.room}`;
    const width = room && room.widthCells ? room.widthCells : 1;
    const height = room && room.heightCells ? room.heightCells : 1;
    const entities = room ? room.entities : null;
    const entityTotal = entities ? entities.total : 0;

    const badges = [];
    if (cell.save) badges.push('<span class="badge badge--save">Save point</span>');
    if (cell.warp) badges.push('<span class="badge badge--warp">Warp point</span>');
    if (!badges.length) badges.push('<span class="badge badge--plain">No beacon</span>');

    const tiles = ENTITY_KINDS.map((kind) => {
      const value = entities && entities.byKind ? (entities.byKind[kind] || 0) : 0;
      return `<div class="entity-tile${value ? '' : ' zero'}">
        <span class="entity-value">${NUMBER.format(value)}</span>
        <span class="entity-label">${KIND_LABELS[kind]}</span>
      </div>`;
    }).join('');

    const transitions = room && Array.isArray(room.transitions) ? room.transitions : [];
    const transitionChips = transitions.slice(0, 8).map((transition) => (
      `<span class="chip">${escapeHTML(transition.destination)}</span>`
    ));
    if (transitions.length > 8) {
      transitionChips.push(`<span class="chip">+${transitions.length - 8} more</span>`);
    }

    infoPanel.innerHTML = `
      <button class="info-close" type="button" aria-label="Close cell details">×</button>
      <div class="info-head">
        <span class="area-dot" style="background:${color};box-shadow:0 0 14px ${color}"></span>
        <div>
          <div class="info-title">${escapeHTML(areaSafe.name)}</div>
          <div class="info-sub">${escapeHTML(roomKey)} · ROOM ${escapeHTML(cell.room)}</div>
        </div>
      </div>
      <div class="badges">${badges.join('')}</div>
      <div class="stat-grid">
        <div class="stat"><span class="stat-label">Map coords</span><span class="stat-value">x ${cell.x} · y ${cell.y}</span></div>
        <div class="stat"><span class="stat-label">Room size</span><span class="stat-value">${width} × ${height} cells</span></div>
        <div class="stat"><span class="stat-label">Room cells</span><span class="stat-value">${room && room.cells ? room.cells : 1}</span></div>
        <div class="stat"><span class="stat-label">Entities</span><span class="stat-value">${NUMBER.format(entityTotal)}</span></div>
      </div>
      <section class="section">
        <h3>Entities by kind</h3>
        <div class="entity-grid">${tiles}</div>
      </section>
      <section class="section">
        <h3>Enemies${entities && entities.enemies.length ? ` · ${entities.enemies.length}` : ''}</h3>
        ${nameChips(entities ? entities.enemies : [], 'No enemies recorded in this room')}
      </section>
      <section class="section">
        <h3>Items${entities && entities.items.length ? ` · ${entities.items.length}` : ''}</h3>
        ${nameChips(entities ? entities.items : [], 'No items recorded in this room')}
      </section>
      ${transitions.length ? `<section class="section"><h3>Leads to</h3><div class="chips">${transitionChips.join('')}</div></section>` : ''}
    `;

    infoPanel.hidden = false;
    const close = infoPanel.querySelector('.info-close');
    if (close) {
      close.addEventListener('click', () => {
        hideInfo();
        if (onInfoClose) onInfoClose();
      });
    }
  }

  function showTooltip(cell, room, area, clientX, clientY) {
    const areaName = area ? (area.short || area.name) : `Area ${cell.area}`;
    const roomKey = room ? room.key : `Room ${cell.room}`;
    tooltip.innerHTML = `<span class="tt-area">${escapeHTML(areaName)}</span><br>
      <span class="tt-room">${escapeHTML(roomKey)}</span> · x ${cell.x}, y ${cell.y}`;
    tooltip.hidden = false;

    const rect = tooltip.getBoundingClientRect();
    let left = clientX + 16;
    let top = clientY + 18;
    if (left + rect.width > window.innerWidth - 12) left = clientX - rect.width - 16;
    if (top + rect.height > window.innerHeight - 12) top = clientY - rect.height - 14;
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  function hideTooltip() {
    tooltip.hidden = true;
  }

  function setDrawCalls(count) {
    hintMeta.textContent = `${count} draw call${count === 1 ? '' : 's'}`;
  }

  function setAutoRotate(enabled) {
    hintAuto.classList.toggle('auto-on', enabled);
  }

  function setReady() {
    loading.classList.add('done');
    // Hide deterministically: a compositor-frozen or virtual-time screenshot
    // must never catch the veil halfway through its fade.
    loading.hidden = true;
  }

  function showError(message) {
    loading.hidden = true;
    errorMessage.textContent = message;
    errorScreen.hidden = false;
  }

  return {
    showInfo,
    hideInfo,
    showTooltip,
    hideTooltip,
    setDrawCalls,
    setAutoRotate,
    setReady,
    showError,
    clearFilter() {
      if (activeFilter !== null) setFilter(null);
    },
    getFilter() {
      return activeFilter;
    },
  };
}
