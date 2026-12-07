import test from 'node:test';
import assert from 'node:assert/strict';

import { createEngine } from '../js/engine.js';
import {
  contactDamageToPlayer, damageToEnemy, playerAttackPower,
  rollSoulDrop, rollItemDrop, rollGoldDrop, rollManaDrop, experienceForLevel,
} from '../js/port/combat.js';
import { createRng } from '../js/port/rng.js';

/*
 * Mock castle:
 *
 *   ROOM_A (start) - ROOM_B - ROOM_C
 *
 * ROOM_A holds the pickup / candle / ability-soul fixtures, ROOM_B is empty
 * (safe for room transitions) and ROOM_C holds a Zombie.  Entity pixel
 * coordinates use the ROM convention: origin at the room's top-left, 32 px
 * per world unit.
 */
function makeData() {
  const rooms = [
    {
      key: 'ROOM_A',
      area: 0,
      areaName: 'Test Hall',
      room: 0,
      mapX: 0,
      mapY: 0,
      widthCells: 2,
      heightCells: 2,
      cells: 4,
      save: false,
      warp: false,
      inMap: true,
      pixelWidth: 512,
      pixelHeight: 512,
      entityRecords: [
        { x: 128, y: 512, kind: 2, kindName: 'object', entityId: 15, name: 'Candle' },
        { x: 96, y: 512, kind: 3, kindName: 'pickupSource', name: 'Pickup Source' },
        { x: 160, y: 512, kind: 4, kindName: 'item', entityId: 3, name: 'Lucky Charm', spawnParam1: 0 },
        // Ability soul container: entityId 8 = ROOM_ITEM_SOUL_BASE + 3
        // (ability), spawnParam1 1 -> soul index 0.
        { x: 200, y: 512, kind: 4, kindName: 'item', entityId: 8, name: 'Ability soul 1', spawnParam0: 1, spawnParam1: 1 },
        { x: 32, y: 0, kind: 2, kindName: 'object', name: 'Room Effect' },
      ],
      transitions: [],
    },
    {
      key: 'ROOM_B',
      area: 0,
      areaName: 'Test Gallery',
      room: 1,
      mapX: 2,
      mapY: 0,
      widthCells: 2,
      heightCells: 2,
      cells: 4,
      save: false,
      warp: false,
      inMap: true,
      pixelWidth: 512,
      pixelHeight: 512,
      entityRecords: [],
      transitions: [],
    },
    {
      key: 'ROOM_C',
      area: 0,
      areaName: 'Test Crypt',
      room: 2,
      mapX: 4,
      mapY: 0,
      widthCells: 2,
      heightCells: 2,
      cells: 4,
      save: false,
      warp: false,
      inMap: true,
      pixelWidth: 512,
      pixelHeight: 512,
      entityRecords: [
        { x: 64, y: 512, kind: 1, kindName: 'enemy', entityId: 7, name: 'Zombie' },
        { x: 128, y: 512, kind: 2, kindName: 'object', entityId: 15, name: 'Candle' },
      ],
      transitions: [],
    },
  ];

  const cells = [];
  for (let room = 0; room < rooms.length; room += 1) {
    for (let dx = 0; dx < 2; dx += 1) {
      for (let dy = 0; dy < 2; dy += 1) {
        cells.push({
          x: room * 2 + dx, y: dy, area: 0, room,
          save: false, warp: false, edges: { top: 'open', left: 'open' },
        });
      }
    }
  }

  return {
    meta: { mapWidth: 6, mapHeight: 2, cellCount: cells.length },
    areas: [],
    cells,
    rooms,
    breakableWalls: [],
    gameplay: {
      playerDefaults: { weapon: 'BASELARD', armor: 'CASUAL_CLOTHES' },
      weapons: [
        { index: 0, id: 33, idName: 'BASELARD', name: 'Baselard', attack: 19, defense: 0 },
        { index: 1, id: 34, idName: 'SHORT_SWORD', name: 'Short Sword', attack: 12, defense: 0 },
      ],
      armor: [{ index: 0, id: 91, idName: 'CASUAL_CLOTHES', name: 'Casual Clothes', attack: 0, defense: 5 }],
      consumables: [{ index: 0, id: 0, idName: 'POTION', name: 'Potion', effect: 1, value: 100 }],
      redSouls: [{ index: 0, mpCost: 5, baseAttack: 60, param: 0, name: 'Bat' }],
      redShots: [{ index: 0, velX: 65536, velY: -147456, accelY: 8192 }],
      enemyTemplates: [{
        id: 7, idName: 'ZOMBIE', name: 'Zombie',
        hp: 18, mp: 10, exp: 1, attack: 9, defense: 1,
        soulRate: 180, soulType: 'yellow', soulIndex: 12,
        dropItem0: null, dropItem1: null, dropItemId0: null, dropItemId1: null,
        dropRate0: 20, dropRate1: 30,
      }],
      platformObjects: {},
    },
  };
}

function makeEngine(options = {}) {
  return createEngine(makeData(), { startRoom: 'ROOM_A', ...options });
}

function step(engine, frames, input = {}) {
  for (let i = 0; i < frames; i += 1) engine.step(input);
}

test('new game uses the ROM starting stats and equipment', () => {
  const engine = makeEngine();
  assert.equal(engine.state.phase, 'title');
  engine.start();
  const player = engine.state.player;
  assert.equal(engine.state.phase, 'playing');
  assert.equal(player.maxHp, 320);
  assert.equal(player.maxMp, 80);
  assert.equal(player.hp, 320);
  assert.equal(player.level, 1);
  assert.equal(player.exp, 0);
  // STR 10 + Baselard 19; CON 12 >> 1 + Casual Clothes 5.
  assert.equal(player.attack, 29);
  assert.equal(player.defense, 11);
});

test('new game starts at the Player_InitNewGameIfNeeded position', () => {
  const engine = makeEngine();
  engine.start();
  // savedCamera (0x110, 0x230) + savedPlayer (0xD0, 0x6F) in room 0
  // (src/player/player_soma.c:118-124).
  assert.equal(engine.soma.px, 0x110 + 0xd0);
  assert.equal(engine.soma.py, 0x230 + 0x6f);
});

test('walking uses the ROM 1.5 px/tick ground speed', () => {
  const engine = makeEngine();
  engine.start();
  // start() applies the ROM new-game spawn (480, 671) in room 0; move to open
  // floor first so the 60-tick run does not cross the right edge.
  engine.soma.px = 100;
  engine.soma.py = 512;
  const start = engine.soma.px;
  step(engine, 60, { right: true });
  assert.equal(engine.soma.facing, 1);
  assert.ok(Math.abs((engine.soma.px - start) - 90) < 2, `moved ${engine.soma.px - start}`);
  step(engine, 20, { left: true });
  assert.equal(engine.soma.facing, -1);
});

test('jump rises with 0x4F400 while the button is held', () => {
  const engine = makeEngine();
  engine.start();
  // Move off the ROM new-game spawn; the mock room is 512 px tall, so the
  // start's y would immediately clamp to the placeholder floor.
  engine.soma.px = 100;
  engine.soma.py = 512;
  const floor = engine.soma.py;
  engine.step({ jump: true });
  assert.ok(engine.soma.py < floor, 'left the ground');
  // The ROM's Soma_UpdateJumpControl clips the rise to -0.25 as soon as the
  // button is released, so a real jump keeps jump held.
  let peak = engine.soma.py;
  for (let i = 0; i < 60; i += 1) {
    engine.step({ jump: true });
    peak = Math.min(peak, engine.soma.py);
  }
  assert.ok(floor - peak > 40, `jump height ${floor - peak}`);
  step(engine, 120, {});
  assert.equal(engine.soma.py, floor);
  assert.ok(engine.soma.onGround);
});

test('damage formulas match the decompiled arithmetic', () => {
  assert.equal(contactDamageToPlayer(9, 11), 7);   // (36 - 22) >> 1
  assert.equal(damageToEnemy(29, 1), 28);           // ((29 - 0) * 255) >> 8
  // ResolveDamage's element stage: Baselard attackAttributes=1 hits Bat's
  // resist bit 0 (+25%) and Zombie's resist 0x21 bit 0; Skeleton's 0x20 mask
  // does not match.
  assert.equal(damageToEnemy(29, 0, { template: { resist: 1, weak: 0 }, attributes: 1 }), 36);
  assert.equal(damageToEnemy(29, 1, { template: { resist: 0x21, weak: 0x10 }, attributes: 1 }), 35);
  assert.equal(damageToEnemy(29, 0, { template: { resist: 0x20, weak: 0 }, attributes: 1 }), 29);
  // ResolveDamage flags & 2: a weapon with attackAttributes bit 0x1000 does
  // half damage before the element stage (enemy_common.c:778-786).  Red souls
  // (flags & 8) carry their own attributes and never halve.
  assert.equal(damageToEnemy(29, 0, { template: { resist: 1, weak: 0 }, attributes: 0x1000, halve: true }), 14);
  assert.equal(damageToEnemy(29, 0, { template: { resist: 1, weak: 0 }, attributes: 0x1000 }), 29);
  assert.equal(playerAttackPower(3, { attack: 29, str: 10, int: 11 }), 29);
  // category 5: (10*60/10 + 11>>2 + 60*6) / 16 = 422 / 16
  assert.equal(playerAttackPower(5, { attack: 29, str: 10, int: 11 }, { baseAttack: 60 }), 26);
  assert.equal(experienceForLevel(2), 84);
  assert.equal(experienceForLevel(1), 22);
});

test('soul and item rolls compare against the ROM range', () => {
  const template = { soulRate: 180, soulIndex: 12 };
  assert.equal(rollSoulDrop(() => 0, template, { luck: 9 }), true);
  assert.equal(rollSoulDrop(() => 24, template, { luck: 9 }), false);
  const loot = { dropItemId0: 1, dropItemId1: 2, dropRate0: 20, dropRate1: 30 };
  assert.equal(rollItemDrop(() => 0, loot, { luck: 9 })?.itemId, 2);
  assert.equal(rollItemDrop(() => 8192, loot, { luck: 9 }), null);
});

test('gold and mana rolls follow Enemy_DropRewards', () => {
  assert.deepEqual(rollManaDrop(() => 0), { large: true, percent: 15 });
  // (0 << 18) >> 22 = 0, then rng & 0xC0 != 0 -> small (3%).
  assert.deepEqual(rollManaDrop(() => 0x40), { large: false, percent: 3 });
  assert.equal(rollManaDrop(() => 0xffffffff), null);
  // With the boost item the index starts at 3; the fallback table continues
  // to 500 / 1000 / 2000.
  assert.deepEqual(rollGoldDrop(() => 0, null, { special: true }), { amount: 100, index: 3 });
});

test('RNG is the ROM recurrence', () => {
  const rng = createRng(0);
  assert.equal(rng(), 0x1b0cb175);
  assert.equal(createRng(0x12345678)(), 0x2426b393);
});

test('weapon attack deals currentATK through the enemy defense', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_C', 'center');
  engine.events.length = 0;
  const zombie = engine.state.enemies.find((enemy) => enemy.name === 'Zombie');
  assert.ok(zombie, 'Zombie spawned');
  engine.soma.px = zombie.x * 32 - 20;
  engine.soma.py = 512;
  engine.soma.facing = 1;
  engine.step({ attack: true });
  step(engine, 20, {});
  const hit = engine.events.find((event) => event.type === 'hit');
  assert.ok(hit, 'attack connected');
  assert.equal(hit.damage, 28);
  assert.equal(engine.state.stats.kills, 1);
  assert.equal(engine.state.player.exp, 1);
});

test('enemy contact uses Player_ApplyContactDamage', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_C', 'center');
  // Keep clear of the Zombie while it emerges (45 frames) but stay inside the
  // margin-4 screen window it despawns outside of (zombie.c:63-72).
  const zombie = engine.debug.enemies[0];
  engine.soma.px = zombie.px + 60;
  engine.soma.py = 512;
  step(engine, 60, {});
  engine.soma.px = zombie.px;
  engine.soma.py = 512;
  engine.soma.invuln = 0;
  engine.events.length = 0;
  step(engine, 3, {});
  const hurt = engine.events.find((event) => event.type === 'playerHurt');
  assert.ok(hurt, 'player was hit');
  assert.equal(hurt.amount, 7);
  assert.equal(engine.state.player.hp, 313);
  assert.ok(engine.state.player.invuln > 0);
});

test('continuous contact does not stun-lock the player', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_C', 'center');
  const zombie = engine.debug.enemies[0];
  engine.soma.px = 300;
  engine.soma.py = 512;
  const start = engine.soma.px;
  // Pin the Zombie onto Soma: every immunity expiry re-applies the hit, as
  // when a flyer or charger stays inside the player.  The ROM ends ground
  // hurt on its animation and keeps the 50 tick hit timer as the escape
  // window, so the player must still gain ground.
  for (let i = 0; i < 120; i += 1) {
    zombie.px = engine.soma.px;
    zombie.py = engine.soma.py;
    zombie.state = 'zombieWalk';
    zombie.contactEnabled = true;
    zombie.hidden = false;
    engine.step({ right: true });
    engine.events.length = 0;
  }
  assert.ok(engine.soma.px - start > 30, `moved ${(engine.soma.px - start).toFixed(1)} px`);
});

test('zombies outside the margin-4 screen window despawn without rewards', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_C', 'center');
  const zombie = engine.debug.enemies[0];
  // The room is 512 px wide; with Soma at the right edge the view is clamped
  // to 272..512, so the Zombie at 64 px is far outside the 48 px margin.
  engine.soma.px = 480;
  engine.soma.py = 512;
  step(engine, 2, {});
  assert.ok(zombie.dead, 'zombie left the screen window');
  assert.equal(engine.state.stats.kills, 0, 'despawn is not a kill');
});

test('player death sets the dead phase; restart restores the new game', () => {
  const engine = makeEngine();
  engine.start();
  engine.soma.hp = 1;
  engine.setRoom('ROOM_C', 'center');
  const zombie = engine.debug.enemies[0];
  engine.soma.px = zombie.px + 60;
  engine.soma.py = 512;
  step(engine, 60, {});
  engine.soma.px = zombie.px;
  engine.soma.py = 512;
  engine.soma.invuln = 0;
  step(engine, 3, {});
  assert.equal(engine.state.phase, 'dead');
  engine.restart();
  assert.equal(engine.state.phase, 'playing');
  assert.equal(engine.state.player.hp, 320);
  assert.equal(engine.state.player.level, 1);
});

test('crossing a side edge enters the adjacent room', () => {
  const engine = makeEngine();
  engine.start();
  // Walk until the room changes instead of a fixed frame count, then stop:
  // entering from the left edge places Soma 20 px inside ROOM_B.
  let frames = 0;
  while (engine.state.roomKey === 'ROOM_A' && frames < 400) {
    engine.step({ right: true });
    frames += 1;
  }
  assert.equal(engine.state.roomKey, 'ROOM_B');
  assert.ok(engine.soma.px < 40, `spawned at ${engine.soma.px}`);
});

test('ability soul container must be broken with the sword, then its orb is collected', () => {
  const engine = makeEngine();
  engine.start();
  const soul = engine.state.pickups.find((pickup) => pickup.type === 'soul');
  assert.ok(soul, 'ability container loaded');
  // Body contact alone does nothing: SoulPickup_CreateContainer carries
  // HIT_NO_ATTACK, so only the player's attack box breaks it
  // (src/engine/soul_pickup.c:188-202, 237-239).
  engine.soma.px = soul.x * 32;
  engine.soma.py = 512;
  step(engine, 30, {});
  assert.ok(!engine.soma.abilities.has(0), 'container is not collected on touch');
  // Sword hit releases the homing orb; it curves back into the player.
  engine.soma.px = soul.x * 32 - 20;
  engine.soma.facing = 1;
  engine.step({ attack: true });
  step(engine, 120, {});
  assert.ok(engine.soma.abilities.has(0), 'backdash unlocked');
  assert.ok(engine.state.pickups.every((pickup) => pickup.container !== true),
    'container left the pickup list');
});

test('attacking a candle breaks it and drops a pickup', () => {
  const engine = makeEngine();
  engine.start();
  const candle = engine.state.props.find((prop) => /candle/i.test(prop.name));
  assert.ok(candle);
  engine.soma.px = candle.x * 32 - 20;
  engine.soma.py = 512;
  engine.soma.facing = 1;
  engine.events.length = 0;
  engine.step({ attack: true });
  step(engine, 12, {});
  const propHit = engine.events.find((event) => event.type === 'hit' && event.target === 'prop');
  assert.ok(propHit, 'candle broke');
  // Pickup_TrySpawnOnHit kind 0 with MP at maximum takes the gold branch;
  // index is (rng & 1) + spawnParam1, i.e. sGoldDrops 0 or 1 (effects.c:829-840).
  const gold = engine.state.pickups.find((pickup) => pickup.type === 'gold');
  assert.ok(gold, 'candle dropped gold');
  assert.ok([1, 10].includes(gold.amount), `gold amount ${gold.amount}`);
});

test('pickups use their C hit boxes against the player body box', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_B', 'center'); // empty room
  const soma = engine.soma;
  soma.px = 100;
  soma.py = 512;
  // Gold uses HITBOX(-8,-8,16,16) (pickup.c:335).  A box ending exactly at
  // the body top (480) does not overlap; one pixel lower does.
  engine.debug.pickups.push({
    uid: 5000, type: 'gold', amount: 10, name: '10 Gold',
    px: soma.px, py: 472, taken: false,
  });
  engine.step({});
  assert.equal(soma.gold, 0, 'touching the body edge does not collect');
  engine.debug.pickups.push({
    uid: 5001, type: 'gold', amount: 10, name: '10 Gold',
    px: soma.px, py: 473, taken: false,
  });
  engine.step({});
  assert.equal(soma.gold, 10, 'box overlap collects');
});

test('skeleton bones hurt once, are not consumed and die below the screen', () => {
  const engine = makeEngine();
  engine.start();
  engine.soma.px = 100;
  engine.soma.py = 512;
  const shot = {
    uid: 9001,
    px: engine.soma.px,
    py: engine.soma.py - 16,
    vx: 0, vy: 0, gravity: 0,
    damage: 6, reaction: 1,
    box: { x1: -1, y1: -1, x2: 1, y2: 1 },
    deleteBelowScreenY: 0xaa,
    destroyOnHit: false,
  };
  engine.debug.enemyProjectiles.push(shot);
  engine.events.length = 0;
  engine.step({});
  assert.ok(engine.events.find((event) => event.type === 'playerHurt'), 'bone hit');
  // SkeletonProjectile_DamagePlayerOnContact does not consume the bone.
  assert.ok(engine.debug.enemyProjectiles.includes(shot), 'bone survives the hit');
  // IsBelow: screen y > 0xAA.  The camera clamps at the room bottom, so a bone
  // 11 px below the 512 px floor sits at screen y 171.
  shot.py = 512 + 11;
  engine.step({});
  assert.ok(!engine.debug.enemyProjectiles.includes(shot), 'bone deleted below screen');
});

test('merman shots use their 16x8 box and are consumed on hit', () => {
  const engine = makeEngine();
  engine.start();
  engine.soma.px = 100;
  engine.soma.py = 512;
  const shot = {
    uid: 9002,
    px: engine.soma.px,
    py: engine.soma.py - 2,
    vx: 0, vy: 0, gravity: 0,
    damage: 6, reaction: 1,
    box: { x1: -8, y1: -4, x2: 8, y2: 4 },
    offscreenMargin: 1,
    ttl: 136,
  };
  engine.debug.enemyProjectiles.push(shot);
  engine.events.length = 0;
  engine.step({});
  assert.ok(engine.events.find((event) => event.type === 'playerHurt'), 'shot hit');
  assert.ok(!engine.debug.enemyProjectiles.includes(shot), 'shot consumed on hit');
});

test('merman shots are deleted past the sOffscreenMargins[1] window', () => {
  const engine = makeEngine();
  engine.start();
  const shot = {
    uid: 9003,
    px: -1000, py: engine.soma.py,
    vx: 0, vy: 0, gravity: 0,
    damage: 6, reaction: 1,
    box: { x1: -8, y1: -4, x2: 8, y2: 4 },
    offscreenMargin: 1,
    ttl: 136,
  };
  engine.debug.enemyProjectiles.push(shot);
  engine.step({});
  assert.ok(!engine.debug.enemyProjectiles.includes(shot), 'shot culled off screen');
});

test('winged skeleton shots cycle three mirrored boxes and are not consumed', () => {
  const engine = makeEngine();
  engine.start();
  engine.soma.px = 100;
  engine.soma.py = 512;
  // With flipX the boxes mirror: {24..28} becomes -28..-24.  A shot 26 px to
  // the right is touched by box 2 only, which is selected on the second tick
  // (timer % 3 == 2); box 1 on the first tick touches nothing.
  const shot = {
    uid: 9004,
    px: engine.soma.px + 26,
    py: engine.soma.py,
    vx: 0, vy: 0, gravity: 0,
    damage: 6, reaction: 1, hitType: 8,
    boxes: [
      { x1: 0, y1: -4, x2: 4, y2: 0 },
      { x1: 12, y1: -16, x2: 16, y2: -12 },
      { x1: 24, y1: -28, x2: 28, y2: -24 },
    ],
    flipX: true,
    destroyOnHit: false,
    offscreenMargin: 1,
    ttl: 10,
  };
  engine.debug.enemyProjectiles.push(shot);
  engine.events.length = 0;
  engine.step({});
  assert.ok(!engine.events.some((event) => event.type === 'playerHurt'),
    'box 1 missed');
  engine.step({});
  assert.ok(engine.events.some((event) => event.type === 'playerHurt'),
    'box 2 hit on the mirrored side');
  assert.ok(engine.debug.enemyProjectiles.includes(shot), 'shot not consumed');
});

test('killer doll death parts release their owner after the part timer', () => {
  const engine = makeEngine();
  engine.start();
  engine.setRoom('ROOM_C', 'center');
  const doll = engine.debug.enemies.find((enemy) => enemy.name === 'Zombie');
  assert.ok(doll);
  // Stand-in for KillerDoll_SpawnDeathParts' five spawnEffect requests; the
  // effect layer counts down and decrements e.deathPartCount on expiry.
  doll.deathPartCount = 2;
  engine.debug.enemyEffects.push({ type: 'killerDollPart', ownerUid: doll.uid, ttl: 2 });
  engine.step({});
  assert.equal(doll.deathPartCount, 2); // ttl 2 -> 1
  engine.step({});
  assert.equal(doll.deathPartCount, 1); // ttl 0 -> released
});

test('unported enemies are reported instead of being invented', () => {
  const data = makeData();
  data.rooms[2].entityRecords.push({
    x: 200, y: 512, kind: 1, kindName: 'enemy', entityId: 99, name: 'Wraith',
  });
  data.gameplay.enemyTemplates.push({
    id: 99, idName: 'WRAITH', name: 'Wraith', hp: 1, attack: 1, defense: 0, exp: 0,
    soulRate: 0, soulIndex: 0,
  });
  const engine = createEngine(data, { startRoom: 'ROOM_C' });
  engine.start();
  assert.ok(engine.state.unsupportedEnemies.includes('Wraith'));
  assert.equal(engine.state.enemies.filter((enemy) => enemy.name === 'Wraith').length, 0);
});
