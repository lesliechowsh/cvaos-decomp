import { areaColorCss } from './palette.js';

export const ENTITY_KINDS = [
  'enemy',
  'object',
  'pickupSource',
  'item',
  'hardModeItem',
  'completionItem',
];

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const isInt = (value) => Number.isInteger(value);
const num = (value, fallback = 0) => (isNum(value) ? value : fallback);

function normaliseEdge(value) {
  return value === 'wall' || value === 'door' || value === 'breakable' ? value : 'open';
}

function normaliseEntities(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const byKind = {};
  let kindSum = 0;
  for (const kind of ENTITY_KINDS) {
    const value = num(source.byKind && source.byKind[kind]);
    byKind[kind] = value;
    kindSum += value;
  }
  const enemies = Array.isArray(source.enemies)
    ? source.enemies
      .filter((enemy) => enemy && typeof enemy.name === 'string')
      .map((enemy) => ({ id: isInt(enemy.id) ? enemy.id : null, name: enemy.name }))
    : [];
  const items = Array.isArray(source.items)
    ? source.items
      .filter((item) => item && typeof item.name === 'string')
      .map((item) => ({ name: item.name }))
    : [];
  return {
    total: num(source.total, kindSum || enemies.length + items.length),
    byKind,
    enemies,
    items,
  };
}

function normaliseTransitions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry.destination === 'string')
    .map((entry) => ({
      destination: entry.destination,
      cellX: num(entry.cellX),
      cellY: num(entry.cellY),
    }));
}

/**
 * Load and normalise demo/data/castle.json.  Throws with a human readable
 * message for every failure mode; main.js forwards it to __DEMO_ERROR__.
 */
export async function loadCastleData(url = './data/castle.json') {
  let response;
  try {
    response = await fetch(url, { cache: 'no-store' });
  } catch (error) {
    throw new Error(
      `Could not fetch ${url}. Open the demo through a web server, not file:// (${error.message}).`,
    );
  }
  if (!response.ok) {
    throw new Error(`Could not load ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  let raw;
  try {
    raw = await response.json();
  } catch (error) {
    throw new Error(`${url} is not valid JSON: ${error.message}`);
  }
  return normaliseCastleData(raw);
}

export function normaliseCastleData(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('castle.json: root value must be an object');

  const metaRaw = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};

  const areas = (Array.isArray(raw.areas) ? raw.areas : [])
    .filter((area) => area && typeof area === 'object')
    .map((area, index) => ({
      id: isInt(area.id) ? area.id : index,
      name: typeof area.name === 'string' && area.name ? area.name : `Area ${index}`,
      short: typeof area.short === 'string' && area.short ? area.short : `Area ${index}`,
      cellCount: num(area.cellCount),
      roomCount: num(area.roomCount),
    }))
    .sort((a, b) => a.id - b.id)
    .map((area) => ({ ...area, color: areaColorCss(area.id, area.short) }));

  const areaById = new Map(areas.map((area) => [area.id, area]));

  const cells = (Array.isArray(raw.cells) ? raw.cells : [])
    .filter((cell) => cell && isInt(cell.x) && isInt(cell.y))
    .map((cell) => ({
      x: cell.x,
      y: cell.y,
      area: isInt(cell.area) ? cell.area : 0,
      room: isInt(cell.room) ? cell.room : 0,
      save: cell.save === true,
      warp: cell.warp === true,
      edges: {
        top: normaliseEdge(cell.edges && cell.edges.top),
        left: normaliseEdge(cell.edges && cell.edges.left),
      },
    }));

  if (!cells.length) throw new Error('castle.json contains no non-empty cells');

  // Ensure every cell's area has a display entry even if areas[] is incomplete.
  for (const cell of cells) {
    if (!areaById.has(cell.area)) {
      const fallback = {
        id: cell.area,
        name: `Area ${cell.area}`,
        short: `Area ${cell.area}`,
        cellCount: 0,
        roomCount: 0,
        color: areaColorCss(cell.area),
      };
      areas.push(fallback);
      areaById.set(fallback.id, fallback);
    }
  }

  const rooms = (Array.isArray(raw.rooms) ? raw.rooms : [])
    .filter((room) => room && typeof room === 'object')
    .map((room) => ({
      key: typeof room.key === 'string' && room.key ? room.key : `ROOM_${room.area}_${room.room}`,
      area: isInt(room.area) ? room.area : -1,
      room: isInt(room.room) ? room.room : -1,
      roomName: typeof room.roomName === 'string' ? room.roomName : '',
      mapX: num(room.mapX),
      mapY: num(room.mapY),
      widthCells: num(room.widthCells, 0),
      heightCells: num(room.heightCells, 0),
      cells: num(room.cells, 0),
      save: room.save === true,
      warp: room.warp === true,
      inMap: room.inMap !== false,
      entities: normaliseEntities(room.entities),
      transitions: normaliseTransitions(room.transitions),
    }));

  // Bounding boxes of the cells actually assigned to each (area, room), used
  // as a sanity fallback for room sizes and cell counts.
  const roomBounds = new Map();
  for (const cell of cells) {
    const key = `${cell.area}:${cell.room}`;
    let bounds = roomBounds.get(key);
    if (!bounds) {
      bounds = { minX: cell.x, maxX: cell.x, minY: cell.y, maxY: cell.y, count: 0, save: false, warp: false };
      roomBounds.set(key, bounds);
    }
    bounds.minX = Math.min(bounds.minX, cell.x);
    bounds.maxX = Math.max(bounds.maxX, cell.x);
    bounds.minY = Math.min(bounds.minY, cell.y);
    bounds.maxY = Math.max(bounds.maxY, cell.y);
    bounds.count += 1;
    bounds.save = bounds.save || cell.save;
    bounds.warp = bounds.warp || cell.warp;
  }

  for (const room of rooms) {
    const bounds = roomBounds.get(`${room.area}:${room.room}`);
    if (bounds) {
      if (!room.cells) room.cells = bounds.count;
      if (!room.widthCells) room.widthCells = bounds.maxX - bounds.minX + 1;
      if (!room.heightCells) room.heightCells = bounds.maxY - bounds.minY + 1;
      room.save = room.save || bounds.save;
      room.warp = room.warp || bounds.warp;
    }
  }

  const roomByAreaRoom = new Map();
  for (const room of rooms) {
    if (!room.inMap) continue;
    const key = `${room.area}:${room.room}`;
    if (!roomByAreaRoom.has(key)) roomByAreaRoom.set(key, room);
  }
  if (roomByAreaRoom.size === 0) {
    for (const room of rooms) {
      const key = `${room.area}:${room.room}`;
      if (!roomByAreaRoom.has(key)) roomByAreaRoom.set(key, room);
    }
  }

  const cellGrid = new Map();
  let maxX = 0;
  let maxY = 0;
  let saveCount = 0;
  let warpCount = 0;
  const uniqueRooms = new Set();
  for (const cell of cells) {
    cellGrid.set(`${cell.x},${cell.y}`, cell);
    maxX = Math.max(maxX, cell.x);
    maxY = Math.max(maxY, cell.y);
    if (cell.save) saveCount += 1;
    if (cell.warp) warpCount += 1;
    uniqueRooms.add(`${cell.area}:${cell.room}`);
  }

  const mapWidth = Math.max(num(metaRaw.mapWidth, maxX + 1), maxX + 1);
  const mapHeight = Math.max(num(metaRaw.mapHeight, maxY + 1), maxY + 1);

  const breakableWalls = (Array.isArray(raw.breakableWalls) ? raw.breakableWalls : [])
    .filter((wall) => wall && isInt(wall.x) && isInt(wall.y) && (wall.side === 'top' || wall.side === 'left'))
    .map((wall) => ({ x: wall.x, y: wall.y, side: wall.side, flag: typeof wall.flag === 'string' ? wall.flag : '' }));

  const meta = {
    mapWidth,
    mapHeight,
    cellCount: num(metaRaw.cellCount, cells.length),
    roomCountInMap: num(metaRaw.roomCountInMap, uniqueRooms.size),
    roomDefinitionCount: num(metaRaw.roomDefinitionCount, rooms.length),
    saveCellCount: num(metaRaw.saveCellCount, saveCount),
    warpCellCount: num(metaRaw.warpCellCount, warpCount),
    areaCount: num(metaRaw.areaCount, areas.length),
    breakableWallCount: num(metaRaw.breakableWallCount, breakableWalls.length),
    sourceFiles: Array.isArray(metaRaw.sourceFiles) ? metaRaw.sourceFiles : [],
  };

  return {
    meta,
    areas,
    areaById,
    cells,
    cellGrid,
    rooms,
    roomByAreaRoom,
    breakableWalls,
    stats: {
      cells: cells.length,
      rooms: meta.roomCountInMap,
      roomsDefined: meta.roomDefinitionCount,
      save: saveCount,
      warp: warpCount,
      areas: areas.length,
      breakableWalls: breakableWalls.length,
    },
    roomForCell(cell) {
      if (!cell) return null;
      return roomByAreaRoom.get(`${cell.area}:${cell.room}`) || null;
    },
  };
}
