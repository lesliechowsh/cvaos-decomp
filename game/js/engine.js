/*
 * Gameplay engine for the browser port of Aria of Sorrow.
 *
 * The simulation is a behavioural port of the decompiled C in this
 * repository, not a stand-alone mini game:
 *
 *   - Soma's movement, jump, attack, hurt and soul casting: js/port/soma.js
 *     (src/player/player_soma.c, src/player/player_core.c)
 *   - Zombie / Bat / Skeleton AI: js/port/enemies.js
 *     (src/enemy/zombie.c, bat.c, skeleton.c)
 *   - Damage, soul / item / gold drop rolls and the level curve:
 *     js/port/combat.js
 *     (src/player/player_core.c, src/engine/enemy_common.c,
 *      src/engine/obj_palette.c, src/data/gold_drops.c)
 *   - The random number generator: js/port/rng.js (src/engine/core.c)
 *
 * The simulation runs at the ROM's 60 Hz tick in room pixels.  The public
 * state keeps the world-unit convention the renderer already uses
 * (1 world unit = 32 px, +y up, origin at the room's bottom-left).
 *
 * Two pieces of the original live in the ROM's graphics resources and are
 * therefore marked PENDING_ROM here:
 *   - room tilemaps / collision maps (the room floor is a flat placeholder at
 *     the bottom edge for now; entities are placed on it)
 *   - weapon sprite animation and per-frame hit boxes (one short-sword box in
 *     soma.js)
 * Everything else above is data or behaviour from the decompilation.
 */

import {
  createSoma, tickSoma, somaBox, somaAttackBox, somaAttackActive,
  hurtSoma, gainExperience,
} from './port/soma.js';
import { createEnemy, tickEnemy, enemyBox, damageEnemy, PORTED_ENEMIES } from './port/enemies.js';
import {
  playerAttackPower, damageToEnemy,
  rollSoulDrop, rollItemDrop, rollGoldDrop, rollManaDrop, goldDropAt,
} from './port/combat.js';
import { createRng } from './port/rng.js';

const PX_PER_UNIT = 32;
const CELL_PX = 256;
const CELL_UNITS = CELL_PX / PX_PER_UNIT;

const TICK = 1 / 60;
const MAX_TICKS = 5;

// sOffscreenMargins (src/data/entity_screen.c), used by
// EntityIsOutsideScreen (src/engine/entity_common.c:732) for the 240x160
// screen.  The generated C array is 14 little-endian s16 values, i.e. seven
// (x, y) pairs.
const OFFSCREEN_MARGINS = [
  [8, 8], [16, 16], [24, 24], [32, 32], [48, 48], [240, 48], [64, 64],
];
const SCREEN_WIDTH = 240;
const SCREEN_HEIGHT = 160;

// PENDING_ROM: KillerDollPart_Update (killer_doll.c:416-553) takes each
// part's lifetime from sKillerDollPartOffsets[index][5] and its animation
// from the Killer Doll sprite sheet; neither is exported from the ROM.  The
// engine's effect layer keeps a part alive for this many ticks and then
// decrements its owner's deathPartCount, which is all the Killer Doll state
// machine needs to finish dying.
const KILLER_DOLL_PART_TICKS = 120;

const KIND_ENEMY = 1;
const KIND_OBJECT = 2;
const KIND_PICKUP_SOURCE = 3;
const KIND_ITEM = 4;
const KIND_HARD_MODE_ITEM = 5;
const KIND_COMPLETION_ITEM = 6;

// Room item records with entityId >= ROOM_ITEM_SOUL_BASE are soul containers:
// entityId - 5 selects SOUL_TYPE_*, spawnParam1 is the 1-based soul number.
const SOUL_ITEM_BASE = 5;
const SOUL_TYPE_BY_VARIANT = ['red', 'blue', 'yellow', 'ability'];

const KIND_NAMES = {
  enemy: KIND_ENEMY,
  object: KIND_OBJECT,
  pickupsource: KIND_PICKUP_SOURCE,
  pickup_source: KIND_PICKUP_SOURCE,
  item: KIND_ITEM,
  hardmodeitem: KIND_HARD_MODE_ITEM,
  completionitem: KIND_COMPLETION_ITEM,
};

// CandleCreate: HitBox_SetBodyRaw(entity, HITBOX(-6, -8, 12, 8))
// (src/object/breakables.c:951-969).
const CANDLE_BOX = { halfWidth: 6, height: 8 };
const PLATFORM_HALF_WIDTH_PX = 32; // PENDING_ROM: platform board width

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);
const num = (value, fallback = 0) => (isNum(value) ? value : fallback);
const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
const sign = (value) => (value < 0 ? -1 : 1);

function boxesOverlap(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
}

// GBA BIOS ArcTan2(x, y): 16-bit angle, 0 = +x and 0x4000 = +y (screen down).
function arcTan2Unit(dx, dy) {
  return Math.round((Math.atan2(dy, dx) * 0x10000) / (Math.PI * 2)) & 0xffff;
}

// Entity_StepAngleTowardPoint (src/soul/red_soul_skills_shared.c:1979-1988):
// the step is not clamped to the remaining angle and equal angles subtract.
function stepAngleTowardPoint(entity, x, y, angle, turn) {
  const dx = Math.round(x) - entity.px;
  const dy = Math.round(y) - entity.py;
  const delta = arcTan2Unit(dx, dy) - angle;
  if (delta > 0 ? delta <= 0x7fff : delta < -0x8000) angle += turn;
  else angle -= turn;
  return angle & 0xffff;
}

function roomKeyOf(room) {
  if (!room || typeof room !== 'object') return '';
  return typeof room.key === 'string' ? room.key : '';
}

function resolveEntityKind(record) {
  if (!record || typeof record !== 'object') return 0;
  const raw = record.kind;
  if (isNum(raw)) return Math.trunc(raw);
  const label = typeof raw === 'string'
    ? raw
    : typeof record.kindName === 'string'
      ? record.kindName
      : typeof record.kind_name === 'string'
        ? record.kind_name
        : '';
  if (!label) return 0;
  const normalized = label
    .replace(/^ROOM_ENTITY_KIND_/i, '')
    .replace(/[^a-z_]/gi, '')
    .toLowerCase();
  return KIND_NAMES[normalized] || 0;
}

function isCandleProp(prop) {
  return /candle/i.test(prop.name || '');
}

function soulTypeForItemEntityId(entityId) {
  if (!Number.isInteger(entityId)) return null;
  return SOUL_TYPE_BY_VARIANT[entityId - SOUL_ITEM_BASE] || null;
}

function buildIndex(data) {
  if (!data || typeof data !== 'object') {
    throw new TypeError('createEngine: data must be an object');
  }

  const rooms = [];
  const byKey = new Map();
  const seen = new Set();

  const addRoom = (room) => {
    const key = roomKeyOf(room);
    if (!key) return;
    if (!byKey.has(key)) byKey.set(key, room);
    if (!seen.has(key)) {
      seen.add(key);
      rooms.push(room);
    }
  };

  if (Array.isArray(data.rooms)) {
    for (const room of data.rooms) addRoom(room);
  }
  if (data.byKey instanceof Map) {
    for (const room of data.byKey.values()) addRoom(room);
  }

  const cells = Array.isArray(data.cells) ? data.cells : [];
  const cellsAt = new Map();
  if (data.cellsAt instanceof Map) {
    for (const [key, cell] of data.cellsAt) {
      if (cell && typeof cell === 'object') cellsAt.set(String(key), cell);
    }
  }
  for (const cell of cells) {
    if (!cell || !isNum(cell.x) || !isNum(cell.y)) continue;
    cellsAt.set(`${cell.x},${cell.y}`, cell);
  }

  const roomByAreaRoom = new Map();
  const addAreaRoom = (map, room) => {
    const area = room.area;
    const index = room.room;
    if (!Number.isInteger(area) || !Number.isInteger(index)) return;
    if (area < 0 || index < 0) return;
    const key = `${area}:${index}`;
    if (!map.has(key)) map.set(key, room);
  };
  for (const room of rooms) {
    if (room.inMap === false) continue;
    addAreaRoom(roomByAreaRoom, room);
  }
  for (const room of rooms) addAreaRoom(roomByAreaRoom, room);

  const roomForCell = (cell) => {
    if (!cell || typeof cell !== 'object') return null;
    for (const field of ['roomKey', 'key', 'room_key']) {
      const value = cell[field];
      if (typeof value === 'string' && byKey.has(value)) return byKey.get(value);
    }
    if (Number.isInteger(cell.area) && Number.isInteger(cell.room) && cell.area >= 0) {
      return roomByAreaRoom.get(`${cell.area}:${cell.room}`) || null;
    }
    return null;
  };

  const cellBounds = new Map();
  for (const cell of cellsAt.values()) {
    const room = roomForCell(cell);
    if (!room) continue;
    const key = room.key;
    let bounds = cellBounds.get(key);
    if (!bounds) {
      bounds = { minX: cell.x, maxX: cell.x, minY: cell.y, maxY: cell.y };
      cellBounds.set(key, bounds);
    } else {
      bounds.minX = Math.min(bounds.minX, cell.x);
      bounds.maxX = Math.max(bounds.maxX, cell.x);
      bounds.minY = Math.min(bounds.minY, cell.y);
      bounds.maxY = Math.max(bounds.maxY, cell.y);
    }
  }

  const gameplay = data.gameplay && typeof data.gameplay === 'object' ? data.gameplay : {};
  const enemyTemplates = new Map();
  if (Array.isArray(gameplay.enemyTemplates)) {
    for (const template of gameplay.enemyTemplates) {
      if (template && Number.isInteger(template.id)) enemyTemplates.set(template.id, template);
    }
  }
  const redSouls = Array.isArray(gameplay.redSouls) ? gameplay.redSouls : [];
  const redShots = Array.isArray(gameplay.redShots) ? gameplay.redShots : [];
  const blueSouls = Array.isArray(gameplay.blueSouls) ? gameplay.blueSouls : [];
  const yellowSouls = Array.isArray(gameplay.yellowSouls) ? gameplay.yellowSouls : [];
  const weapons = Array.isArray(gameplay.weapons) ? gameplay.weapons : [];
  const armor = Array.isArray(gameplay.armor) ? gameplay.armor : [];
  const consumables = Array.isArray(gameplay.consumables) ? gameplay.consumables : [];
  const goldDrops = Array.isArray(gameplay.goldDrops) ? gameplay.goldDrops : null;
  const platformIds = new Set(
    Object.values(gameplay.platformObjects || {}).filter((id) => Number.isInteger(id)),
  );

  return {
    rooms, byKey, cellsAt, roomForCell, cellBounds,
    enemyTemplates, redSouls, redShots, blueSouls, yellowSouls,
    weapons, armor, consumables, goldDrops, platformIds, gameplay,
  };
}

function entityRecordsOf(room) {
  if (!room || typeof room !== 'object') return [];
  if (Array.isArray(room.entityRecords)) return room.entityRecords;
  if (Array.isArray(room.entity_records)) return room.entity_records;
  if (Array.isArray(room.entities && room.entities.records)) return room.entities.records;
  return [];
}

function entityName(record, kind) {
  if (typeof record.name === 'string' && record.name) return record.name;
  const id = record.entityId;
  if (kind === KIND_ENEMY) return isNum(id) ? `Enemy ${id}` : 'Enemy';
  if (kind === KIND_OBJECT) return isNum(id) ? `Object ${id}` : 'Object';
  if (kind === KIND_PICKUP_SOURCE) return 'Pickup Source';
  return isNum(id) ? `Item ${id}` : 'Item';
}

export function createEngine(data, { startRoom = 'CORRIDOR_00' } = {}) {
  const index = buildIndex(data);
  if (!index.rooms.length) throw new Error('createEngine: data has no rooms');

  const {
    enemyTemplates, redSouls, redShots, weapons, armor, consumables,
    goldDrops, platformIds,
  } = index;

  const defaults = index.gameplay.playerDefaults || {};
  const startingWeapon = weapons.find((row) => row.idName === (defaults.weapon || 'BASELARD')) || null;
  const startingArmor = armor.find((row) => row.idName === (defaults.armor || 'CASUAL_CLOTHES')) || null;

  let initialRoom = index.byKey.get(startRoom) || null;
  if (!initialRoom) {
    const pool = index.rooms.filter((room) => room.area !== -1 && room.inMap !== false);
    initialRoom = (pool.length ? pool : index.rooms)[0];
  }

  const roomInfoCache = new Map();
  const events = [];
  const rng = createRng(0);
  let uidCounter = 1;
  let nextUid = () => {
    const uid = uidCounter;
    uidCounter += 1;
    return uid;
  };
  // bgInfo[1].yVel from the previous tick; the Winged Skeleton spawner picks
  // its child band from its sign (winged_skeleton.c:143-152).
  let lastViewY = null;

  let soma = createSoma({ weapon: startingWeapon, armor: startingArmor });
  // Weapon_GetEquippedInfo()->attackAttributes, consumed by ResolveDamage's
  // flags & 2 branch (src/engine/enemy_common.c:778-786).
  let weaponAttributes = startingWeapon ? (startingWeapon.attackAttributes | 0) : 0;
  const state = {
    phase: 'title',
    roomKey: initialRoom.key,
    room: initialRoom,
    player: {
      x: 0, y: 0, vx: 0, vy: 0,
      hp: soma.hp, maxHp: soma.maxHp, mp: soma.mp, maxMp: soma.maxMp,
      facing: 1, onGround: true, action: 'idle',
      attackTimer: 0, attackCooldown: 0, invuln: 0, dashTimer: 0,
      level: soma.level, exp: soma.exp, gold: 0,
      attack: soma.attack, defense: soma.defense,
      souls: 0,
      redSouls: [], blueSouls: [], yellowSouls: [], abilitySouls: [],
      equippedRedSoul: null, soulCooldown: 0, items: {},
      dead: false,
    },
    enemies: [],
    pickups: [],
    props: [],
    platforms: [],
    projectiles: [],
    camera: { x: 0, y: 0 },
    stats: { kills: 0, souls: 0, roomsVisited: 1, elapsed: 0 },
    unsupportedEnemies: [],
  };

  let enemyRuntimes = [];
  let playerProjectiles = [];
  let enemyProjectiles = [];
  // Effect-layer requests from the enemy modules (currently the Killer Doll
  // death parts).  The ROM runs these in its effect entity slots; here each
  // entry just counts down and releases whatever it holds.
  let enemyEffects = [];
  let pickupsPx = [];
  // gameState.collectedPickupFlags: spawnParam0 is the flag index.  Room
  // records re-create their item only while the flag is clear
  // (src/engine/room_entities.c:242-256, pickup.c:578).
  const collectedPickups = new Set();
  let propsPx = [];
  let platformsPx = [];
  let accumulator = 0;
  let inputPrev = { left: false, right: false, jump: false, attack: false, dash: false, soul: false };
  let roomLockTicks = 0;
  let entrySide = 'left';
  const visitedRooms = new Set([initialRoom.key]);
  const unsupportedSeen = new Set();

  function roomInfoFor(room) {
    const key = room.key;
    const cached = roomInfoCache.get(key);
    if (cached) return cached;
    const bounds = index.cellBounds.get(key) || null;
    const cellsWide = num(room.widthCells) || (bounds ? bounds.maxX - bounds.minX + 1 : 0) || 1;
    const cellsHigh = num(room.heightCells) || (bounds ? bounds.maxY - bounds.minY + 1 : 0) || 1;
    let pixelWidth = num(room.pixelWidth) || cellsWide * CELL_PX;
    let pixelHeight = num(room.pixelHeight) || cellsHigh * CELL_PX;
    pixelWidth = Math.max(CELL_PX, pixelWidth);
    pixelHeight = Math.max(CELL_PX, pixelHeight);
    const info = {
      bounds, pixelWidth, pixelHeight,
      width: pixelWidth / PX_PER_UNIT,
      height: pixelHeight / PX_PER_UNIT,
      cellsWide, cellsHigh,
    };
    roomInfoCache.set(key, info);
    return info;
  }

  /* ------------------------------------------------------------------ */
  /* Room loading — Room_Load + RoomEntity_InitList                      */
  /* ------------------------------------------------------------------ */

  function loadRoomEntities(room) {
    const info = roomInfoFor(room);
    const records = entityRecordsOf(room);
    enemyRuntimes = [];
    playerProjectiles = [];
    enemyProjectiles = [];
    enemyEffects = [];
    pickupsPx = [];
    propsPx = [];
    platformsPx = [];
    state.enemies = [];
    state.pickups = [];
    state.props = [];
    state.platforms = [];
    state.projectiles = [];
    state.unsupportedEnemies = [];

    records.forEach((record) => {
      const kind = resolveEntityKind(record);
      // RoomEntity_Spawn only skips kind 0; every other kind is dispatched to
      // its entity table entry.  Unknown objects are ignored below instead of
      // being filtered by name.
      if (!kind) return;
      const name = entityName(record, kind);
      const rawX = num(record.x, 0);
      const rawY = num(record.y, 0);

      if (kind === KIND_ENEMY) {
        const template = enemyTemplates.get(record.entityId) || null;
        if (!template || !PORTED_ENEMIES.has(template.name)) {
          // The C source exists for every enemy; this browser build ports a
          // subset.  Do not invent behaviour for the rest.
          const key = template ? template.name : `Enemy ${record.entityId}`;
          if (!unsupportedSeen.has(key)) {
            unsupportedSeen.add(key);
            state.unsupportedEnemies.push(key);
            events.push({ type: 'unsupportedEnemy', name: key });
          }
          return;
        }
        // PENDING_ROM: ground enemies stand on the placeholder floor until
        // the BG collision map is exported.  Flyers keep the record y; a
        // Merman spawner's homeY is its record position (merman.c:164-173),
        // so it must not be snapped to the floor.
        const py = template.name === 'Bat'
          ? rawY
          : template.name === 'Merman' && num(record.spawnParam1, 0) !== 0
            ? rawY
            : info.pixelHeight;
        const enemy = createEnemy({
          uid: nextUid(),
          entityId: record.entityId,
          name: template.name,
          x: rawX,
          y: py,
          spawnParam0: record.spawnParam0,
          spawnParam1: record.spawnParam1,
        }, template, { pixelWidth: info.pixelWidth, pixelHeight: info.pixelHeight }, soma);
        if (enemy) enemyRuntimes.push(enemy);
        return;
      }

      if (kind === KIND_OBJECT) {
        if (platformIds.has(record.entityId)) {
          platformsPx.push({
            uid: nextUid(),
            kind: record.entityId,
            name,
            px: rawX,
            py: rawY,
            halfWidth: PLATFORM_HALF_WIDTH_PX,
          });
          return;
        }
        if (/candle/i.test(name)) {
          // CandleCreate (src/object/breakables.c:951-969): the high byte of
          // spawnParam0 is the palette (7 when zero) and the low byte is the
          // drop kind Pickup_TrySpawnOnHit reads; spawnParam1 is the amount.
          const param0 = num(record.spawnParam0, 0) | 0;
          propsPx.push({
            uid: nextUid(),
            kind: record.entityId,
            name,
            px: rawX,
            py: rawY,
            dropKind: param0 & 0xff,
            dropAmount: num(record.spawnParam1, 0) | 0,
            broken: false,
          });
        }
        return;
      }

      // kind 5 is a hard-mode item and kind 6 a 100% completion item; neither
      // condition holds in this build, so RoomEntity_Spawn would not create
      // them (src/engine/room_entities.c:260-299).
      if (kind === KIND_HARD_MODE_ITEM || kind === KIND_COMPLETION_ITEM) return;

      if (kind === KIND_ITEM) {
        const flagIndex = num(record.spawnParam0, -1);
        if (flagIndex >= 0 && collectedPickups.has(flagIndex)) return;
        const soulType = soulTypeForItemEntityId(record.entityId);
        if (soulType) {
          pickupsPx.push({
            uid: nextUid(),
            type: 'soul',
            name,
            soulType,
            soulIndex: Math.max(0, num(record.spawnParam1, 0) - 1),
            flagIndex,
            px: rawX,
            // PENDING_ROM: SoulPickup snaps to the collision map.
            py: info.pixelHeight,
            // SoulPickup_CreateContainer (soul_pickup.c:221-268): the placed
            // container must be broken with the sword; it then releases the
            // homing orb (SoulPickup_Create, stationary = 0).
            container: true,
            taken: false,
          });
          return;
        }
        let itemId = null;
        if (record.entityId === 3) {
          const row = weapons.find((entry) => entry.index === num(record.spawnParam1, -1));
          if (row) itemId = row.id;
        } else if (record.entityId === 4) {
          const row = armor.find((entry) => entry.index === num(record.spawnParam1, -1));
          if (row) itemId = row.id;
        } else if (record.entityId === 2) {
          const row = consumables.find((entry) => entry.index === num(record.spawnParam1, -1));
          if (row) itemId = row.id;
        }
        pickupsPx.push({
          uid: nextUid(),
          type: 'item',
          name,
          itemId,
          flagIndex,
          px: rawX,
          py: info.pixelHeight,
          taken: false,
        });
      }
    });

    syncState();
  }

  function spawnPlayerAt(side, room) {
    const info = roomInfoFor(room);
    if (side === 'right') {
      soma.px = info.pixelWidth - 20;
      soma.facing = -1;
    } else if (side === 'center') {
      soma.px = info.pixelWidth / 2;
      soma.facing = 1;
    } else if (side !== 'top' && side !== 'bottom') {
      soma.px = 20;
      soma.facing = 1;
    }
    // Room-entry positions come from the map data's entry offsets, which the
    // export does not carry; sides use a 20 px inset and the centre the room
    // middle.  The new-game position is applied in start() instead.  With no
    // tilemap the feet go to the placeholder floor.
    if (side === 'top') soma.py = 20;
    else if (side === 'bottom') soma.py = info.pixelHeight - 20;
    else soma.py = info.pixelHeight;
    if (side === 'top' || side === 'bottom') {
      // Vertical transitions keep the player's column, clamped to the room.
      soma.px = Math.max(20, Math.min(info.pixelWidth - 20, soma.px));
    }
    soma.vx = 0;
    soma.vy = 0;
    soma.onGround = side !== 'top';
    soma.airTime = 0;
    soma.airJumpUsed = false;
  }

  function enterRoom(key, side, announce) {
    const room = index.byKey.get(key);
    if (!room) return false;
    const from = state.roomKey;
    state.room = room;
    state.roomKey = room.key;
    loadRoomEntities(room);
    spawnPlayerAt(side, room);
    entrySide = side;
    roomLockTicks = 20;
    if (!visitedRooms.has(room.key)) {
      visitedRooms.add(room.key);
      state.stats.roomsVisited = visitedRooms.size;
    }
    snapCamera();
    lastViewY = null;
    syncState();
    if (announce && from !== room.key) events.push({ type: 'roomChange', from, to: room.key, side });
    return true;
  }

  function roomAcrossBoundary(room, side) {
    const info = roomInfoFor(room);
    const bounds = info.bounds;
    if (bounds) {
      if (side === 'top' || side === 'bottom') {
        const row = side === 'top' ? bounds.minY - 1 : bounds.maxY + 1;
        for (let column = bounds.minX; column <= bounds.maxX; column += 1) {
          const cell = index.cellsAt.get(`${column},${row}`);
          const target = index.roomForCell(cell);
          if (target && target.key !== room.key) return target;
        }
        return null;
      }
      const column = side === 'left' ? bounds.minX - 1 : bounds.maxX + 1;
      for (let row = bounds.minY; row <= bounds.maxY; row += 1) {
        const cell = index.cellsAt.get(`${column},${row}`);
        const target = index.roomForCell(cell);
        if (target && target.key !== room.key) return target;
      }
    }
    const transitions = Array.isArray(room.transitions) ? room.transitions : [];
    const widthCells = info.cellsWide;
    for (const transition of transitions) {
      if (!transition || typeof transition.destination !== 'string') continue;
      const cellX = num(transition.cellX);
      if (side === 'left' ? cellX < 0 : cellX >= widthCells) {
        const target = index.byKey.get(transition.destination);
        if (target && target.key !== room.key) return target;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Simulation                                                          */
  /* ------------------------------------------------------------------ */

  function tick(input) {
    if (state.phase !== 'playing') {
      inputPrev = { ...input };
      return;
    }
    if (roomLockTicks > 0) roomLockTicks -= 1;

    const room = state.room;
    const info = roomInfoFor(room);
    // The ROM's screen-space helpers (EntityIsOutsideScreen, spawner
    // positions) take the BG scroll, i.e. the top-left corner of the 240x160
    // view, while state.camera tracks its centre (engine.js updateCamera).
    // GBA scrolls clamp to the room, hence the bounds.
    const viewX = Math.max(0, Math.min(
      Math.max(0, info.pixelWidth - SCREEN_WIDTH),
      state.camera.x * PX_PER_UNIT - SCREEN_WIDTH / 2,
    ));
    const viewY = Math.max(0, Math.min(
      Math.max(0, info.pixelHeight - SCREEN_HEIGHT),
      info.pixelHeight - state.camera.y * PX_PER_UNIT - SCREEN_HEIGHT / 2,
    ));
    const bgYVelocity = lastViewY === null ? 0 : viewY - lastViewY;
    lastViewY = viewY;
    const ctx = {
      roomW: info.pixelWidth,
      roomH: info.pixelHeight,
      platforms: platformsPx,
      rng,
      phase: state.phase,
      redSouls,
      redShots,
      cameraPx: viewX,
      nextUid,
      spawnEnemy: (enemy) => {
        enemy.roomW = info.pixelWidth;
        enemy.roomH = info.pixelHeight;
        enemyRuntimes.push(enemy);
      },
      onAttack: () => events.push({
        type: 'attack', x: soma.px / PX_PER_UNIT,
        y: (info.pixelHeight - soma.py) / PX_PER_UNIT, facing: soma.facing,
      }),
      onLand: () => events.push({ type: 'land' }),
      onAttackActive: () => resolveWeaponHits(info),
      onSoulCast: (shot) => {
        playerProjectiles.push({
          uid: nextUid(), ...shot, taken: false,
        });
        events.push({
          type: 'soulCast',
          x: shot.px / PX_PER_UNIT,
          y: (info.pixelHeight - shot.py) / PX_PER_UNIT,
          soulIndex: shot.soulIndex,
          name: shot.name,
        });
      },
    };

    const edge = {
      left: input.left === true,
      right: input.right === true,
      up: input.up === true,
      jump: input.jump === true,
      attack: input.attack === true,
      dash: input.dash === true,
      soul: input.soul === true,
      jumpPressed: input.jump === true && !inputPrev.jump,
      attackPressed: input.attack === true && !inputPrev.attack,
      dashPressed: input.dash === true && !inputPrev.dash,
      soulPressed: input.soul === true && !inputPrev.soul,
    };
    inputPrev = { ...input };

    tickSoma(soma, edge, ctx);
    state.stats.elapsed += TICK;

    // Enemies.
    const enemyCtx = {
      player: soma,
      roomW: info.pixelWidth,
      roomH: info.pixelHeight,
      rng,
      cameraPx: viewX,
      // Room-pixel Y of the top screen edge (the GBA screen is 160 px tall and
      // the camera tracks the player's centre, clamped to the room like the
      // BG scroll).  The enemy culling windows in entity_common.c use screen
      // coordinates.
      cameraPy: viewY,
      bgYVelocity,
      nextUid,
      spawnEnemy: (enemy) => {
        enemy.roomW = info.pixelWidth;
        enemy.roomH = info.pixelHeight;
        enemyRuntimes.push(enemy);
      },
      spawnProjectile: (shot) => enemyProjectiles.push({ uid: nextUid(), ...shot }),
      spawnEffect: (spec) => {
        events.push({ type: 'effect', ...spec });
        if (spec.type === 'killerDollPart') {
          enemyEffects.push({
            type: spec.type,
            ownerUid: spec.ownerUid,
            ttl: KILLER_DOLL_PART_TICKS,
          });
        }
        // The enemy modules bail out when the effect slot cannot be
        // allocated (KillerDoll_SpawnDeathParts, killer_doll.c:704-721).
        return true;
      },
      playSound: (id) => events.push({ type: 'sound', id }),
    };
    for (const enemy of enemyRuntimes) {
      if (enemy.dead) {
        if (enemy.deadTimer > 0) enemy.deadTimer -= 1;
        continue;
      }
      tickEnemy(enemy, enemyCtx);
      // Enemy OnHit only deducts HP and sets hitFlash (zombie.c:372-390); the
      // C never applies knockback to a damaged enemy, so the engine must not
      // integrate one here.
      if (enemy.contactEnabled && !enemy.hidden && !soma.dead) {
        const eb = enemyBox(enemy);
        const sb = somaBox(soma);
        if (boxesOverlap(sb.x1, sb.y1, sb.x2, sb.y2, eb.x1, eb.y1, eb.x2, eb.y2)) {
          // Entity_OnPlayerContactDamage: reaction 0, hit type 8.
          const hurt = hurtSoma(soma, {
            attack: enemy.attack, px: enemy.px, reaction: 0, hitType: 8,
          }, { phase: state.phase });
          if (hurt) {
            events.push({
              type: 'playerHurt',
              amount: hurt.damage,
              hp: hurt.hp,
              x: soma.px / PX_PER_UNIT,
              y: (info.pixelHeight - soma.py) / PX_PER_UNIT,
            });
            events.push({
              type: 'damageNumber',
              value: hurt.damage,
              x: soma.px / PX_PER_UNIT,
              y: (info.pixelHeight - soma.py + 36) / PX_PER_UNIT,
              target: 'player',
            });
            if (hurt.dead) {
              state.phase = 'dead';
              events.push({
                type: 'playerDeath',
                x: soma.px / PX_PER_UNIT,
                y: (info.pixelHeight - soma.py) / PX_PER_UNIT,
              });
            }
          }
        }
      }
    }

    // Enemy projectiles: Skeleton bones (skeleton.c:448-538, 862-873) and
    // Merman shots (merman.c:589-659).  `box` is the projectile's hit box
    // around (px, py), the same {x1,y1,x2,y2} shape enemyBox/somaBox use.
    for (const shot of enemyProjectiles) {
      if (shot.ttl !== undefined) shot.ttl -= 1;
      if (shot.gravity) shot.vy += shot.gravity;
      if (shot.accelX) shot.vx += shot.accelX;
      shot.px += shot.vx;
      shot.py += shot.vy;

      const screenX = shot.px - enemyCtx.cameraPx;
      const screenY = shot.py - enemyCtx.cameraPy;

      // SkeletonProjectile_Update has no room-bottom test: the bone falls past
      // the floor and dies on its own IsBelow (skeleton.c:450-455), so the
      // generic room bound only applies to shots without that field.
      let expired = (shot.ttl !== undefined && shot.ttl <= 0)
        || shot.py < 0
        || (shot.deleteBelowScreenY === undefined && shot.py > info.pixelHeight);
      if (!expired && shot.deleteBelowScreenY !== undefined
          && screenY > shot.deleteBelowScreenY) {
        // SkeletonProjectile_Update's IsBelow (skeleton.c:450-455).
        expired = true;
      }
      if (!expired && shot.offscreenMargin !== undefined) {
        // MermanShot_Update: EntityIsOutsideScreen(entity, 1) (merman.c:596),
        // i.e. the 240x160 screen extended by sOffscreenMargins[margin].
        const [mx, my] = OFFSCREEN_MARGINS[shot.offscreenMargin] || OFFSCREEN_MARGINS[0];
        if (screenX < -mx || screenX > mx + SCREEN_WIDTH
            || screenY < -my || screenY > my + SCREEN_HEIGHT) {
          expired = true;
        }
      }
      if (expired) {
        shot.dead = true;
        continue;
      }

      if (!soma.dead) {
        const sb = somaBox(soma);
        // SkeletonProjectile_DamagePlayerOnContact uses the attack box
        // HITBOX(-1,-1,2,2); MermanShot enables HITBOX(-8,-4,16,8) for both
        // body and attack (skeleton.c:480, merman.c:576).  No box on the spec
        // means the old 8x8 test.
        let box = shot.box || { x1: -4, y1: -4, x2: 4, y2: 4 };
        if (Array.isArray(shot.boxes) && shot.boxes.length) {
          // WingedSkeletonShot_Update cycles three 4x4 boxes with timer % 3
          // (winged_skeleton.c:529-545); HitBox_OverlapsRect mirrors box.x
          // when the entity faces left (hitbox.c:235-250).
          shot.boxTicks = (shot.boxTicks || 0) + 1;
          const raw = shot.boxes[shot.boxTicks % shot.boxes.length];
          box = shot.flipX
            ? { x1: -raw.x2, y1: raw.y1, x2: -raw.x1, y2: raw.y2 }
            : raw;
        }
        if (shot.px + box.x1 <= sb.x2 && shot.px + box.x2 >= sb.x1
            && shot.py + box.y1 <= sb.y2 && shot.py + box.y2 >= sb.y1) {
          const hurt = hurtSoma(soma, {
            attack: shot.damage, px: shot.px,
            reaction: shot.reaction ?? 1, hitType: shot.hitType ?? 10,
          }, { phase: state.phase });
          if (hurt) {
            events.push({
              type: 'playerHurt', amount: hurt.damage, hp: hurt.hp,
              x: soma.px / PX_PER_UNIT,
              y: (info.pixelHeight - soma.py) / PX_PER_UNIT,
            });
            events.push({
              type: 'damageNumber', value: hurt.damage,
              x: soma.px / PX_PER_UNIT,
              y: (info.pixelHeight - soma.py + 36) / PX_PER_UNIT,
              target: 'player',
            });
            // SkeletonProjectile_DamagePlayerOnContact does not consume the
            // bone (skeleton.c:862-873); MermanShot_DamagePlayerOnContact
            // sends the shot to BURST, which deletes it on the next update
            // (merman.c:634-648, 603-607).
            if (shot.destroyOnHit !== false) shot.dead = true;
            if (hurt.dead) {
              state.phase = 'dead';
              events.push({
                type: 'playerDeath',
                x: soma.px / PX_PER_UNIT,
                y: (info.pixelHeight - soma.py) / PX_PER_UNIT,
              });
            }
          }
        }
      }
    }
    enemyProjectiles = enemyProjectiles.filter((shot) => !shot.dead);

    // Effect layer (see spawnEffect): release the owners of expired parts.
    // KillerDollPart_Update waits for the part's attached animation before
    // decrementing the parent's deathPartCount (killer_doll.c:548-552).
    for (const effect of enemyEffects) {
      effect.ttl -= 1;
      if (effect.ttl > 0) continue;
      effect.dead = true;
      if (effect.type === 'killerDollPart') {
        const owner = enemyRuntimes.find((enemy) => enemy.uid === effect.ownerUid);
        if (owner) owner.deathPartCount = Math.max(0, owner.deathPartCount - 1);
      }
    }
    enemyEffects = enemyEffects.filter((effect) => !effect.dead);

    // Red soul projectiles.
    for (const shot of playerProjectiles) {
      shot.ttl -= 1;
      shot.vy += shot.gravity;
      shot.px += shot.vx;
      shot.py += shot.vy;
      if (shot.ttl <= 0) {
        shot.dead = true;
        continue;
      }
      for (const enemy of enemyRuntimes) {
        if (enemy.dead || enemy.hidden || enemy.invuln > 0) continue;
        const eb = enemyBox(enemy);
        if (shot.px >= eb.x1 && shot.px <= eb.x2 && shot.py >= eb.y1 && shot.py <= eb.y2) {
          // ResolveDamage's flags & 8 branch reads RedSoulInfo.attackAttributes
          // (src/engine/enemy_common.c:790-796); the shot carries the value
          // from castRedSoul.  Souls do not take the 0x1000 half-damage rule.
          hitEnemy(enemy, damageToEnemy(shot.damage, enemy.defense, {
            template: enemy.template, attributes: shot.attributes | 0, hp: enemy.hp,
          }), info, sign(shot.vx));
          shot.dead = true;
          break;
        }
      }
    }
    playerProjectiles = playerProjectiles.filter((shot) => !shot.dead);

    // Candle hit reaction is applied in resolveWeaponHits; pickups are
    // collected by touch (Pickup / SoulPickup contact logic).
    collectPickups(info);

    // Remove finished enemies.
    enemyRuntimes = enemyRuntimes.filter((enemy) => !(enemy.dead && enemy.deadTimer <= 0));

    // Room transition: crossing a side edge queries the adjacent map cell.
    if (roomLockTicks <= 0) {
      if (soma.px < 0) {
        const target = roomAcrossBoundary(room, 'left');
        if (target) {
          enterRoom(target.key, 'right', true);
          return;
        }
        soma.px = 0;
      } else if (soma.px > info.pixelWidth) {
        const target = roomAcrossBoundary(room, 'right');
        if (target) {
          enterRoom(target.key, 'left', true);
          return;
        }
        soma.px = info.pixelWidth;
      } else if (soma.py < 0) {
        // Room_IsPlayerInside also checks the top/bottom exit; without the
        // tilemap only a launched player can reach these edges.
        const target = roomAcrossBoundary(room, 'top');
        if (target) {
          enterRoom(target.key, 'bottom', true);
          return;
        }
        soma.py = 0;
      } else if (soma.py > info.pixelHeight) {
        const target = roomAcrossBoundary(room, 'bottom');
        if (target) {
          enterRoom(target.key, 'top', true);
          return;
        }
        soma.py = info.pixelHeight;
      }
    }

    syncState();
  }

  function resolveWeaponHits(info) {
    const box = somaAttackBox(soma);
    const damage = playerAttackPower(3, {
      attack: soma.attack,
      str: soma.str,
      int: soma.int,
    });
    for (const enemy of enemyRuntimes) {
      if (enemy.dead || enemy.hidden) continue;
      if (soma.attackHitUids.has(enemy.uid)) continue;
      if (enemy.invuln > 0) continue;
      const eb = enemyBox(enemy);
      if (!boxesOverlap(box.x1, box.y1, box.x2, box.y2, eb.x1, eb.y1, eb.x2, eb.y2)) continue;
      soma.attackHitUids.add(enemy.uid);
      hitEnemy(enemy, damageToEnemy(damage, enemy.defense, {
        template: enemy.template, attributes: weaponAttributes, hp: enemy.hp,
        halve: true, // ResolveDamage flags & 2 weapon branch
      }), info, box.dir);
    }
    for (const prop of propsPx) {
      if (prop.broken || !isCandleProp(prop)) continue;
      if (!boxesOverlap(
        box.x1, box.y1, box.x2, box.y2,
        prop.px - CANDLE_BOX.halfWidth, prop.py - CANDLE_BOX.height,
        prop.px + CANDLE_BOX.halfWidth, prop.py,
      )) continue;
      prop.broken = true;
      // Pickup_TrySpawnOnHit(entity, 0, kind, amount) (src/engine/effects.c:819-846):
      // kind 0 is mana while MP is missing and gold otherwise, kind 1 is
      // gold, kind 2 a consumable.  Candle records carry the kind in the low
      // byte of spawnParam0 (high byte is the palette) and the amount in
      // spawnParam1 (src/object/breakables.c:951-969, 973-1002).
      const dropKind = prop.dropKind | 0;
      const amount = prop.dropAmount | 0;
      let drop = null;
      if (dropKind === 0) {
        if (soma.mp < soma.maxMp) {
          drop = {
            type: 'mana',
            large: amount !== 0,
            percent: amount !== 0 ? 15 : 3, // Pickup_CreateMana's 0xF / 3
            name: amount !== 0 ? 'Large Mana' : 'Mana',
          };
        } else {
          const gold = goldDropAt((rng() & 1) + amount, goldDrops);
          drop = { type: 'gold', amount: gold.amount, name: `${gold.amount} Gold` };
        }
      } else if (dropKind === 1) {
        const gold = goldDropAt(amount, goldDrops);
        drop = { type: 'gold', amount: gold.amount, name: `${gold.amount} Gold` };
      } else if (dropKind === 2) {
        const row = consumables.find((entry) => entry.index === amount);
        if (row) drop = { type: 'item', itemId: row.id, name: row.name || 'Item' };
      }
      if (drop) {
        pickupsPx.push({
          uid: nextUid(), ...drop, px: prop.px, py: prop.py, taken: false,
        });
      }
      events.push({
        type: 'hit',
        target: 'prop',
        uid: prop.uid,
        name: prop.name,
        x: prop.px / PX_PER_UNIT,
        y: (info.pixelHeight - prop.py) / PX_PER_UNIT,
        damage: 0,
        broken: true,
      });
    }
  }

  function hitEnemy(enemy, damage, info, facing) {
    const applied = damageEnemy(enemy, damage, facing, rng);
    if (!applied) return;
    const wx = enemy.px / PX_PER_UNIT;
    const wy = (info.pixelHeight - enemy.py + enemy.box.h) / PX_PER_UNIT;
    events.push({
      type: 'hit',
      target: 'enemy',
      uid: enemy.uid,
      name: enemy.name,
      x: wx,
      y: wy,
      damage: applied,
      hp: enemy.hp,
    });
    events.push({
      type: 'damageNumber',
      value: applied,
      x: wx,
      y: wy + 0.4,
      target: 'enemy',
    });
    // Death states (Zombie Officer, Merman) keep the body alive for their
    // fragment animation; rewards are paid once, on the hit that reaches 0 HP.
    if (enemy.hp <= 0 && !enemy.rewardsGiven) {
      enemy.rewardsGiven = true;
      killEnemy(enemy, info);
    }
  }

  function killEnemy(enemy, info) {
    state.stats.kills += 1;
    const template = enemy.template || {};
    const gained = gainExperience(soma, template.exp || 0);
    if (gained > 0) {
      events.push({ type: 'levelUp', level: soma.level });
    }
    const wx = enemy.px / PX_PER_UNIT;
    const wy = (info.pixelHeight - enemy.py + 8) / PX_PER_UNIT;

    // Enemy_DropRewards drops at (x, posY - 8) and returns on the first
    // successful roll (src/engine/obj_palette.c:160-235).  The C's solid-tile
    // gate (line 186) cannot be evaluated without the BG map; the placeholder
    // floor is treated as solid, so the item roll runs.
    const spawnDrops = (drops) => {
      for (const drop of drops) {
        pickupsPx.push({
          uid: nextUid(), ...drop, px: enemy.px, py: enemy.py - 8, taken: false,
        });
      }
    };
    const finish = (drops) => {
      spawnDrops(drops);
      events.push({
        type: 'kill',
        uid: enemy.uid,
        name: enemy.name,
        x: wx,
        y: wy,
        drops: drops.length,
        exp: template.exp || 0,
      });
    };

    // Soul roll: owned souls use chance 3, new souls 6 (7 in hard mode).
    const ownedRed = template.soulType === 'red' && soma.redSouls.includes(template.soulIndex - 1);
    const ownedBlue = template.soulType === 'blue' && soma.blueSouls.includes(template.soulIndex - 1);
    const ownedYellow = template.soulType === 'yellow' && soma.yellowSouls.includes(template.soulIndex - 1);
    const ownedAbility = template.soulType === 'ability' && soma.abilitySouls.includes(template.soulIndex - 1);
    const owned = ownedRed || ownedBlue || ownedYellow || ownedAbility;
    if (rollSoulDrop(rng, template, { owned, luck: soma.lck })) {
      finish([{
        type: 'soul',
        soulType: template.soulType,
        soulIndex: Math.max(0, template.soulIndex - 1),
        name: `${enemy.name} Soul`,
      }]);
      return;
    }

    const item = rollItemDrop(rng, template, { luck: soma.lck });
    if (item) {
      const name = item.which ? template.dropItem1 : template.dropItem0;
      finish([{ type: 'item', itemId: item.itemId, name: name || 'Item' }]);
      return;
    }

    // Gold / mana are reached only for enemies whose template carries an
    // item (the C tests the name fields), and gold returns before mana.
    if (!(template.dropItem0 || template.dropItem1)) {
      finish([]);
      return;
    }
    const gold = rollGoldDrop(rng, goldDrops);
    if (gold) {
      finish([{ type: 'gold', amount: gold.amount, name: `${gold.amount} Gold` }]);
      return;
    }
    const mana = rollManaDrop(rng);
    if (mana) {
      finish([{
        type: 'mana',
        large: mana.large,
        percent: mana.percent,
        name: mana.large ? 'Large Mana' : 'Mana',
      }]);
      return;
    }
    finish([]);
  }

  // SoulPickup_Update (src/engine/soul_pickup.c:106-149): the released orb
  // homes toward 32 px above the player, turning by a growing step and
  // accelerating from 0x30000 to 0x80000.
  function stepSoulOrbs() {
    for (const pickup of pickupsPx) {
      if (pickup.homing !== true || pickup.taken) continue;
      pickup.angle = stepAngleTowardPoint(
        pickup, soma.px, soma.py - 32, pickup.angle, pickup.turn);
      pickup.turn = Math.min(0x4000, pickup.turn + 42);
      pickup.speed = Math.min(0x80000, pickup.speed + 0x1800);
      const radians = (pickup.angle * Math.PI * 2) / 0x10000;
      pickup.px += (Math.cos(radians) * pickup.speed) / 0x10000;
      pickup.py += (Math.sin(radians) * pickup.speed) / 0x10000;
      pickup.ttl -= 1;
      if (pickup.ttl <= 0) pickup.taken = true;
    }
  }

  function collectPickups(info) {
    stepSoulOrbs();
    const body = somaBox(soma);
    const attack = somaAttackActive(soma) ? somaAttackBox(soma) : null;
    for (const pickup of pickupsPx) {
      if (pickup.taken) continue;

      if (pickup.container) {
        // The container has HIT_NO_ATTACK and a 16x32 body box
        // (soul_pickup.c:237-239), so only the player's weapon attack box
        // breaks it (hitbox.c:532-546); it then releases the soul orb.
        if (!attack) continue;
        if (!boxesOverlap(attack.x1, attack.y1, attack.x2, attack.y2,
          pickup.px - 8, pickup.py - 32, pickup.px + 8, pickup.py)) continue;
        pickup.taken = true;
        // SoulPickup_Create(x, y, kind, id, 0): initial heading is the angle
        // to the player offset up by 8 + (rng & 0x7F)/16 px, mirrored by
        // 0x8000 so the orb curves in (soul_pickup.c:79-89).
        const ty = soma.py - 8 - (rng() & 0x7f) / 16;
        const angle = (arcTan2Unit(soma.px - pickup.px, ty - pickup.py) + 0x8000) & 0xffff;
        pickupsPx.push({
          ...pickup, uid: nextUid(), taken: false, container: false,
          homing: true, angle, turn: 0, speed: 0x30000, ttl: 200,
        });
        events.push({
          type: 'hit',
          target: 'soulContainer',
          uid: pickup.uid,
          name: pickup.name,
          x: pickup.px / PX_PER_UNIT,
          y: (info.pixelHeight - pickup.py) / PX_PER_UNIT,
        });
        continue;
      }

      // Pickup_Collect runs through the player's hurt rect overlapping the
      // pickup's attack box (hitbox.c:520-531, 635-638): body contact, with
      // mana HITBOX(-4,-4,8,8) and every other pickup HITBOX(-8,-8,16,16)
      // (pickup.c:145, 335, 432; soul_pickup.c:75).
      const half = pickup.type === 'mana' ? 4 : 8;
      if (!boxesOverlap(body.x1, body.y1, body.x2, body.y2,
        pickup.px - half, pickup.py - half,
        pickup.px + half, pickup.py + half)) continue;
      pickup.taken = true;
      if (Number.isInteger(pickup.flagIndex) && pickup.flagIndex >= 0) {
        collectedPickups.add(pickup.flagIndex);
      }
      const wx = pickup.px / PX_PER_UNIT;
      const wy = (info.pixelHeight - pickup.py) / PX_PER_UNIT;

      if (pickup.type === 'soul') {
        const list = pickup.soulType === 'red' ? soma.redSouls
          : pickup.soulType === 'blue' ? soma.blueSouls
            : pickup.soulType === 'yellow' ? soma.yellowSouls
              : soma.abilitySouls;
        if (!list.includes(pickup.soulIndex)) {
          list.push(pickup.soulIndex);
          if (pickup.soulType === 'red' && soma.equippedRedSoul === null) {
            soma.equippedRedSoul = pickup.soulIndex;
          }
          if (pickup.soulType === 'ability' && pickup.soulIndex >= 0) {
            soma.abilities.add(pickup.soulIndex);
          }
          state.stats.souls += 1;
        }
        events.push({
          type: 'pickup', uid: pickup.uid, name: pickup.name,
          pickupType: 'soul', soulType: pickup.soulType,
          soulIndex: pickup.soulIndex, x: wx, y: wy,
        });
        continue;
      }

      if (pickup.type === 'gold') {
        soma.gold = Math.min(999999, soma.gold + (pickup.amount || 1));
        events.push({
          type: 'pickup', uid: pickup.uid, name: pickup.name,
          pickupType: 'gold', amount: pickup.amount, x: wx, y: wy,
        });
        continue;
      }

      if (pickup.type === 'mana') {
        // Player_RestoreMPPercent: (maxMP << 16) / 100 * percent, then >> 16,
        // with a minimum of 1 MP.
        const base = Math.trunc((soma.maxMp * 65536) / 100);
        const amount = Math.max(1, Math.trunc((base * pickup.percent) / 65536));
        soma.mp = Math.min(soma.maxMp, soma.mp + amount);
        events.push({
          type: 'pickup', uid: pickup.uid, name: pickup.name,
          pickupType: 'mana', amount, x: wx, y: wy,
        });
        continue;
      }

      if (pickup.type === 'item') {
        applyItem(pickup.itemId);
        soma.items[pickup.name] = (soma.items[pickup.name] || 0) + 1;
        events.push({
          type: 'pickup', uid: pickup.uid, name: pickup.name,
          pickupType: 'item', itemId: pickup.itemId, x: wx, y: wy,
        });
      }
    }
    pickupsPx = pickupsPx.filter((pickup) => !pickup.taken);
  }

  function applyItem(itemId) {
    const weapon = weapons.find((entry) => entry.id === itemId);
    if (weapon) {
      if (weapon.attack > soma.equipmentAttack) {
        soma.equipmentAttack = weapon.attack;
        soma.attack = soma.str + soma.equipmentAttack;
        weaponAttributes = weapon.attackAttributes | 0;
      }
      return;
    }
    const piece = armor.find((entry) => entry.id === itemId);
    if (piece) {
      if (piece.defense > soma.equipmentDefense) {
        soma.equipmentDefense = piece.defense;
        soma.defense = (soma.con >> 1) + soma.equipmentDefense;
      }
      return;
    }
    const consumable = consumables.find((entry) => entry.id === itemId);
    if (consumable) {
      if (consumable.effect === 1) soma.hp = Math.min(soma.maxHp, soma.hp + consumable.value);
      else if (consumable.effect === 2) soma.mp = Math.min(soma.maxMp, soma.mp + consumable.value);
    }
  }

  /* ------------------------------------------------------------------ */
  /* State export (world units)                                          */
  /* ------------------------------------------------------------------ */

  function syncState() {
    const info = roomInfoFor(state.room);
    state.roomKey = state.room.key;
    const p = state.player;
    p.x = soma.px / PX_PER_UNIT;
    p.y = (info.pixelHeight - soma.py) / PX_PER_UNIT;
    p.vx = soma.vx / PX_PER_UNIT;
    p.vy = soma.vy / PX_PER_UNIT;
    p.hp = soma.hp;
    p.maxHp = soma.maxHp;
    p.mp = soma.mp;
    p.maxMp = soma.maxMp;
    p.facing = soma.facing;
    p.onGround = soma.onGround;
    p.action = soma.action;
    p.attackTimer = soma.attackTimer;
    p.attackCooldown = soma.attackCooldown;
    p.invuln = soma.invuln;
    p.dashTimer = soma.backdashTimer;
    p.level = soma.level;
    p.exp = soma.exp;
    p.gold = soma.gold;
    p.attack = soma.attack;
    p.defense = soma.defense;
    p.souls = soma.redSouls.length + soma.blueSouls.length
      + soma.yellowSouls.length + soma.abilitySouls.length;
    p.redSouls = soma.redSouls.slice();
    p.blueSouls = soma.blueSouls.slice();
    p.yellowSouls = soma.yellowSouls.slice();
    p.abilitySouls = soma.abilitySouls.slice();
    p.equippedRedSoul = soma.equippedRedSoul;
    p.soulCooldown = soma.soulCooldown;
    p.items = soma.items || {};
    p.dead = soma.dead;

    state.enemies = enemyRuntimes.filter((enemy) => !enemy.hidden).map((enemy) => ({
      uid: enemy.uid,
      kind: enemy.kind,
      name: enemy.name,
      x: enemy.px / PX_PER_UNIT,
      y: (info.pixelHeight - enemy.py) / PX_PER_UNIT,
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      attack: enemy.attack,
      defense: enemy.defense,
      state: enemy.dead ? 'dead' : enemy.state,
      // flipX = Entity_IsTargetRight (entity_common.c:372-375: flipX walks
      // +X), so it maps to the renderer's facing 1 = right.
      facing: enemy.flipX ? 1 : -1,
      hitFlash: enemy.hitFlash,
      hidden: enemy.hidden,
      boxW: enemy.box.w / PX_PER_UNIT,
      boxH: enemy.box.h / PX_PER_UNIT,
    }));

    state.pickups = pickupsPx.map((pickup) => ({
      uid: pickup.uid,
      type: pickup.type,
      name: pickup.name,
      soulType: pickup.soulType,
      soulIndex: pickup.soulIndex,
      itemId: pickup.itemId,
      amount: pickup.amount,
      large: pickup.large,
      x: pickup.px / PX_PER_UNIT,
      y: (info.pixelHeight - pickup.py) / PX_PER_UNIT,
      taken: false,
    }));

    state.props = propsPx.map((prop) => ({
      uid: prop.uid,
      kind: prop.kind,
      name: prop.name,
      x: prop.px / PX_PER_UNIT,
      y: (info.pixelHeight - prop.py) / PX_PER_UNIT,
      broken: prop.broken,
    }));

    state.platforms = platformsPx.map((platform) => ({
      uid: platform.uid,
      kind: platform.kind,
      name: platform.name,
      x: platform.px / PX_PER_UNIT,
      y: (info.pixelHeight - platform.py) / PX_PER_UNIT,
      width: (platform.halfWidth * 2) / PX_PER_UNIT,
    }));

    state.projectiles = playerProjectiles.map((shot) => ({
      uid: shot.uid,
      name: shot.name,
      x: shot.px / PX_PER_UNIT,
      y: (info.pixelHeight - shot.py) / PX_PER_UNIT,
      vx: shot.vx / PX_PER_UNIT,
      vy: -shot.vy / PX_PER_UNIT,
      soulIndex: shot.soulIndex,
      damage: shot.damage,
    }));
  }

  function snapCamera() {
    state.camera.x = soma.px / PX_PER_UNIT;
    state.camera.y = (roomInfoFor(state.room).pixelHeight - soma.py) / PX_PER_UNIT;
  }

  function updateCamera(dt) {
    const targetX = soma.px / PX_PER_UNIT;
    const targetY = (roomInfoFor(state.room).pixelHeight - soma.py) / PX_PER_UNIT;
    const blend = Math.min(1, dt * 10);
    state.camera.x += (targetX - state.camera.x) * blend;
    state.camera.y += (targetY - state.camera.y) * blend;
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  function start() {
    state.phase = 'playing';
    loadRoomEntities(state.room);
    spawnPlayerAt('center', state.room);
    // Player_InitNewGameIfNeeded (src/player/player_soma.c:118-124): a new
    // game starts in area 0 room 0 with camera (0x110, 0x230) and player
    // (0xD0, 0x6F) in BG-local pixels, i.e. room pixel (0x1E0, 0x29F) =
    // (480, 671).  The BG collision map is missing, so the stand-in floor is
    // the room bottom and Soma falls to it (PENDING_ROM).
    if (state.room.area === 0 && state.room.room === 0) {
      soma.px = 0x110 + 0xd0;
      soma.py = 0x230 + 0x6f;
    }
    snapCamera();
    lastViewY = null;
    syncState();
    accumulator = 0;
    events.push({ type: 'start' });
  }

  function restart() {
    soma = createSoma({ weapon: startingWeapon, armor: startingArmor });
    weaponAttributes = startingWeapon ? (startingWeapon.attackAttributes | 0) : 0;
    state.phase = 'playing';
    state.stats = { kills: 0, souls: 0, roomsVisited: 1, elapsed: 0 };
    visitedRooms.clear();
    visitedRooms.add(state.room.key);
    loadRoomEntities(state.room);
    spawnPlayerAt('center', state.room);
    snapCamera();
    lastViewY = null;
    syncState();
    accumulator = 0;
    events.push({ type: 'respawn' });
  }

  function update(dt, input = {}) {
    if (state.phase !== 'playing') {
      updateCamera(Math.min(0.05, Math.max(0, dt)));
      return;
    }
    const step = clamp(isNum(dt) ? dt : 0, 0, 0.1);
    accumulator += step;
    let ticks = 0;
    while (accumulator >= TICK && ticks < MAX_TICKS) {
      tick({
        left: input.left === true,
        right: input.right === true,
        up: input.up === true,
        jump: input.jump === true,
        attack: input.attack === true,
        dash: input.dash === true,
        soul: input.soul === true,
      });
      accumulator -= TICK;
      ticks += 1;
      if (state.phase !== 'playing') break;
    }
    updateCamera(step);
  }

  function setRoom(key, side = 'center') {
    if (!index.byKey.has(key)) return false;
    return enterRoom(key, side, true);
  }

  return {
    state,
    update,
    start,
    restart,
    setRoom,
    events,
    // Internal tick for deterministic tests.  The real loop moves the camera
    // after every tick; snapping it before the tick keeps the screen-space
    // culls consistent after a test teleports the player.
    step: (input = {}) => {
      snapCamera();
      tick({
        left: input.left === true, right: input.right === true,
        up: input.up === true,
        jump: input.jump === true, attack: input.attack === true,
        dash: input.dash === true, soul: input.soul === true,
      });
    },
    get soma() { return soma; },
    // Test-only access to the internal simulation objects.  The public state
    // above is a per-tick projection; deterministic integration tests need to
    // set up the real runtime without the gameplay logic itself changing.
    debug: {
      get soma() { return soma; },
      get enemies() { return enemyRuntimes; },
      get enemyProjectiles() { return enemyProjectiles; },
      get enemyEffects() { return enemyEffects; },
      get pickups() { return pickupsPx; },
      get props() { return propsPx; },
    },
  };
}
