import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createZombieOfficer,
  tickZombieOfficer,
  zombieOfficerBox,
  ZOMBIE_OFFICER_TIMING,
} from '../js/port/enemies/zombie_officer.js';
import {
  createMerman,
  tickMerman,
  mermanBox,
  MERMAN_TIMING,
} from '../js/port/enemies/merman.js';

const ROOM = { pixelWidth: 512, pixelHeight: 512 };
const OFFICER_TEMPLATE = {
  id: 32, idName: 'ZOMBIE_OFFICER', name: 'Zombie Officer',
  hp: 150, mp: 80, exp: 40, attack: 22, defense: 13,
};
const MERMAN_TEMPLATE = {
  id: 3, idName: 'MERMAN', name: 'Merman',
  hp: 20, mp: 10, exp: 2, attack: 9, defense: 3,
};

function makeOfficer(overrides = {}) {
  return createZombieOfficer({
    uid: 1,
    entityId: 32,
    name: 'Zombie Officer',
    x: 256,
    y: 512,
    ...overrides,
  }, OFFICER_TEMPLATE, ROOM);
}

function makeMerman(overrides = {}) {
  return createMerman({
    uid: 2,
    entityId: 3,
    name: 'Merman',
    x: 200,
    y: 512,
    ...overrides,
  }, MERMAN_TEMPLATE, ROOM);
}

function makeCtx(player, overrides = {}) {
  return {
    player,
    roomW: ROOM.pixelWidth,
    roomH: ROOM.pixelHeight,
    rng: () => 0,
    cameraPx: 0,
    ...overrides,
  };
}

function sequenceRng(values) {
  let index = 0;
  return () => {
    if (index < values.length) {
      const value = values[index];
      index += 1;
      return value;
    }
    return 0;
  };
}

function makeSpawner() {
  return createMerman({
    uid: 9,
    entityId: 3,
    name: 'Merman',
    x: 16,
    y: 464,
    spawnParam0: 1,
    spawnParam1: 1,
  }, MERMAN_TEMPLATE, ROOM);
}

/* Create a child the way EnemyMermanUpdate's spawner does: homeY = 464 and
 * the child starts 32 px below that line, in SUBMERGED. */
function spawnChild() {
  const spawner = makeSpawner();
  const children = [];
  let uid = 100;
  const ctx = makeCtx({ px: 0, py: 512 }, {
    rng: sequenceRng([0, 5]),
    nextUid: () => {
      uid += 1;
      return uid;
    },
    spawnEnemy: (child) => children.push(child),
  });
  tickMerman(spawner, ctx);
  assert.equal(children.length, 1, 'spawner produced one child');
  return children[0];
}

test('Zombie Officer create takes hp/attack/defense from the template', () => {
  const e = makeOfficer({ y: 100 });
  assert.equal(e.uid, 1);
  assert.equal(e.entityId, 32);
  assert.equal(e.kind, 32);
  assert.equal(e.name, 'Zombie Officer');
  assert.equal(e.hp, 150);
  assert.equal(e.maxHp, 150);
  assert.equal(e.attack, 22);
  assert.equal(e.defense, 13);
  assert.equal(e.state, 'zombieOfficerWalk');
  assert.equal(e.subState, 0);
  assert.equal(e.timer, 0);
  assert.equal(e.contactEnabled, true);
  assert.equal(e.hidden, false);
  assert.equal(e.dead, false);
  assert.equal(e.roomW, 512);
  assert.equal(e.roomH, 512);
  assert.deepEqual(e.box, { w: 20, h: 44 });
  assert.equal(e.px, 256);
  assert.equal(e.py, 512, 'EnemyZombieOfficerCreate snaps to the floor');
  assert.equal(e.vx, 0);
  assert.equal(e.vy, 0);
  assert.equal(e.flipX, false);
  assert.deepEqual(zombieOfficerBox(e), {
    x1: 246, y1: 468, x2: 266, y2: 512,
  });
});

test('Zombie Officer walk impulses happen on steps 3/7 and stop on 2/6', () => {
  const e = makeOfficer();
  // The player is outside the C attack rectangle (dx 144 > 50).
  const ctx = makeCtx({ px: 400, py: 512 });

  // PENDING_ROM timeline: the walk strip advances one step every
  // WALK_STEP_TICKS+1 ticks from the initial step-0/timer-0 phase.
  const stepPeriod = ZOMBIE_OFFICER_TIMING.walkStepTicks + 1;
  const firstImpulseTick = 1 + 3 * stepPeriod; // animStep 3
  const stopTick = 1 + 6 * stepPeriod; // animStep 6

  let ticks = 0;
  while (e.vx === 0 && ticks < 400) {
    tickZombieOfficer(e, ctx);
    ticks += 1;
  }
  assert.equal(ticks, firstImpulseTick);
  // ZombieOfficer_UpdateWalk: Q16(0.625) toward the target, velY Q16(1),
  // accelY 0x2800, then Entity_MoveWithCollision lands at velocity 0x10000.
  assert.equal(e.state, 'zombieOfficerWalk');
  assert.equal(e.flipX, true);
  assert.equal(e.vx, 0x0a000 / 65536);
  assert.equal(e.vy, 0x10000 / 65536);
  assert.equal(e.accelY, 0x2800 / 65536);
  assert.equal(e.py, 512);
  assert.ok(e.px > 256);

  while (e.vx !== 0 && ticks < 400) {
    tickZombieOfficer(e, ctx);
    ticks += 1;
  }
  assert.equal(ticks, stopTick);
  assert.equal(e.vx, 0, 'animStep 2/6 zeroes velX');
  // 27 moving ticks at 0.625 px/tick before the stop.
  assert.equal(e.px, 256 + 27 * (0x0a000 / 65536));
  assert.equal(e.py, 512);
});

test('Zombie Officer attacks in the C 100x70 box and plays SE_SWING at step 4', () => {
  const e = makeOfficer();
  const ctx = makeCtx({ px: 286, py: 500 });
  const sounds = [];

  let ticks = 0;
  while (e.state !== 'zombieOfficerAttack' && ticks < 400) {
    const stepAtTickStart = e.animStep;
    const timerAtTickStart = e.animTimer;
    const pxAtTickStart = e.px;
    tickZombieOfficer(e, ctx);
    ticks += 1;
    if (e.state === 'zombieOfficerAttack') {
      // UpdateWalk checks animStep 3/7 while animTimer is 0 and returns
      // before Entity_MoveWithCollision, so the officer does not slide.
      assert.equal(stepAtTickStart, 3);
      assert.equal(timerAtTickStart, 0);
      assert.equal(e.px, pxAtTickStart);
    }
  }
  assert.equal(e.state, 'zombieOfficerAttack');
  assert.equal(e.subState, 0);
  assert.equal(e.contactEnabled, true);
  assert.equal(ticks, 1 + 3 * (ZOMBIE_OFFICER_TIMING.walkStepTicks + 1));

  // ZombieOfficer_UpdateAttack subState 0 starts animation 1.
  tickZombieOfficer(e, ctx);
  assert.equal(e.subState, 1);
  assert.equal(e.animKind, 'attack');
  assert.equal(e.animIndex, 1);

  ctx.playSound = (song) => sounds.push([song, e.animStep, e.animTimer]);
  let guard = 0;
  while (sounds.length === 0 && guard < 400) {
    tickZombieOfficer(e, ctx);
    guard += 1;
  }
  assert.equal(sounds.length, 1);
  assert.deepEqual(sounds[0], [0x85, 4, 0], 'PlaySong(SE_SWING) at step 4');

  guard = 0;
  while (e.state === 'zombieOfficerAttack' && guard < 400) {
    tickZombieOfficer(e, ctx);
    guard += 1;
  }
  // Anim done -> ZOMBIE_OFFICER_STATE_WALK with +-Q16(0.625), velY Q16(1),
  // accelY 0x2800 (zombie_officer.c:166-176).
  assert.equal(e.state, 'zombieOfficerWalk');
  assert.equal(e.subState, 0);
  assert.equal(e.flipX, true);
  assert.equal(e.vx, 0x0a000 / 65536);
  assert.equal(e.vy, 0x10000 / 65536);
  assert.equal(e.accelY, 0x2800 / 65536);
});

test('Zombie Officer death is the C 0x28 timer and throws the three pieces', () => {
  const e = makeOfficer();
  e.hp = 0;
  const effects = [];
  const ctx = makeCtx({ px: 0, py: 512 }, {
    spawnEffect: (spec) => effects.push(spec),
  });

  tickZombieOfficer(e, ctx);
  assert.equal(e.state, 'zombieOfficerDeath');
  assert.equal(e.timer, 0x28);
  assert.equal(e.contactEnabled, false);
  assert.equal(e.defeated, true);

  tickZombieOfficer(e, ctx);
  const pieces = effects.filter((spec) => spec.type === 'zombieOfficerPiece');
  assert.equal(pieces.length, 3);
  assert.deepEqual(pieces.map((piece) => piece.frame), [0x10, 0x11, 0x0f]);
  // rng() == 0 in this mock:
  //   piece 1/2: x = -0x80000, vy = -0x18000; piece 2 y = 0
  //   piece 3: x = -0x60000 (flipX false), y = -0xD0000, vy = -0x10000
  assert.equal(pieces[0].px, 256 - 8);
  assert.equal(pieces[0].py, 512 - 1);
  assert.equal(pieces[1].px, 256 - 8);
  assert.equal(pieces[1].py, 512);
  assert.equal(pieces[2].px, 256 - 6);
  assert.equal(pieces[2].py, 512 - 13);
  assert.equal(pieces[0].vx, 0x8000 / 65536);
  assert.equal(pieces[0].vy, -0x18000 / 65536);
  assert.equal(pieces[2].vy, -0x10000 / 65536);
  assert.equal(pieces[0].gravity, 0x1800 / 65536);
  assert.equal(e.timer, 0x27);
  assert.equal(e.hidden, false);

  for (let i = 0; i < 80 && !e.dead; i += 1) tickZombieOfficer(e, ctx);
  assert.equal(e.dead, true);
});

test('Merman create: placed mode starts JUMP_OUT with the C velocities', () => {
  const e = makeMerman({ y: 100 });
  assert.equal(e.uid, 2);
  assert.equal(e.entityId, 3);
  assert.equal(e.kind, 3);
  assert.equal(e.name, 'Merman');
  assert.equal(e.hp, 20);
  assert.equal(e.maxHp, 20);
  assert.equal(e.attack, 9);
  assert.equal(e.defense, 3);
  assert.equal(e.state, 'mermanMove');
  assert.equal(e.subState, MERMAN_TIMING.subStates.jumpOut);
  assert.equal(e.contactEnabled, true);
  assert.equal(e.hidden, false);
  assert.equal(e.timer, 0);
  assert.equal(e.py, 512, 'Entity_SnapToGround -> room floor');
  // merman.c:181-193: velY Q16(2), accelY 0x1800, velX -Q16(0.5) while the
  // initial facing is still unresolved.
  assert.equal(e.vy, 0x20000 / 65536);
  assert.equal(e.accelY, 0x1800 / 65536);
  assert.equal(e.vx, -0x8000 / 65536);
  assert.equal(e.flipX, false);
  assert.deepEqual(mermanBox(e), { x1: 192, y1: 480, x2: 208, y2: 512 });

  // EnemyMermanCreate's Entity_IsTargetRight needs ctx.player; it is applied
  // on the first tick, then JUMP_OUT moves with landingVelocity 0x20000.
  const ctx = makeCtx({ px: 260, py: 512 });
  tickMerman(e, ctx);
  assert.equal(e.state, 'mermanMove');
  assert.equal(e.subState, MERMAN_TIMING.subStates.jumpOut);
  assert.equal(e.flipX, true);
  assert.equal(e.vx, 0x8000 / 65536);
  assert.equal(e.vy, 0x20000 / 65536);
  assert.equal(e.px, 200.5);
  assert.equal(e.py, 512);
  assert.equal(e.contactEnabled, true);
});

test('Merman spawner emits a child at room X 144+(rng&0xFF), homeY+32', () => {
  const spawner = makeSpawner();
  assert.equal(spawner.state, 'mermanSpawner');
  assert.equal(spawner.hidden, true);
  assert.equal(spawner.contactEnabled, false);
  assert.equal(spawner.homeX, 16);
  assert.equal(spawner.homeY, 464);

  const children = [];
  let uid = 100;
  const ctx = makeCtx({ px: 0, py: 512 }, {
    rng: sequenceRng([0, 5]),
    nextUid: () => {
      uid += 1;
      return uid;
    },
    spawnEnemy: (child) => children.push(child),
  });

  tickMerman(spawner, ctx);
  assert.equal(spawner.childCount, 1);
  assert.equal(spawner.timer, 60);
  assert.equal(children.length, 1);
  const child = children[0];
  assert.equal(child.uid, 101);
  assert.equal(child.state, 'mermanMove');
  assert.equal(child.subState, MERMAN_TIMING.subStates.submerged);
  assert.equal(child.timer, 60);
  assert.equal(child.px, 144 + 5); // ((5 + 144) - camera 0)
  assert.equal(child.py, 464 + 32);
  assert.equal(child.spawnParam0, 1);
  assert.equal(child.spawnParam1, 0);
  assert.equal(child.homeX, 16);
  assert.equal(child.homeY, 464);
  assert.equal(child.waterSurfaceY, 464);

  // MERMAN_MOVE_SUBMERGED: timer 60 already satisfies timer++ > 59.
  tickMerman(child, makeCtx({ px: 0, py: 512 }));
  assert.equal(child.subState, MERMAN_TIMING.subStates.rise);
  assert.equal(child.timer, 0);
  assert.equal(child.vx, 0);
  assert.equal(child.vy, -0x8000 / 65536);
  assert.equal(child.accelX, 0);
  assert.equal(child.accelY, 0);
});

test('Merman rise damps by 16 at the homeY line, then choose/leap use C values', () => {
  const child = spawnChild();
  const ctx = makeCtx({ px: 0, py: 512 });

  // Start from the first RISE frame.
  tickMerman(child, ctx);
  assert.equal(child.subState, MERMAN_TIMING.subStates.rise);

  let crossed = false;
  let guard = 0;
  while (!crossed && guard < 400) {
    const beforeY = child.py;
    const beforeVy = child.vy;
    tickMerman(child, ctx);
    guard += 1;
    if (beforeY >= 464 && child.py < 464) {
      crossed = true;
      // EntityMoveY then EntityDampVelocityY(entity,16):
      // -0x8000 * 15 / 16 = -0x7800.
      assert.equal(beforeVy, -0x8000 / 65536);
      assert.equal(child.vy, -0x7800 / 65536);
      assert.ok(child.py < beforeY - 0x8000 / 65536);
    }
  }
  assert.equal(crossed, true, 'merman reached the water line');

  guard = 0;
  while (child.subState === MERMAN_TIMING.subStates.rise && guard < 200) {
    tickMerman(child, ctx);
    guard += 1;
  }
  // if (velY > -Q16(0.25)) subState++ (merman.c:236)
  assert.equal(child.subState, MERMAN_TIMING.subStates.choose);
  assert.ok(child.vy > -0x4000 / 65536);

  // CHOOSE with rng()==0 and the player 144 px away: leap.
  const pxBefore = child.px;
  tickMerman(child, ctx);
  assert.equal(child.subState, MERMAN_TIMING.subStates.leap);
  assert.equal(child.animIndex, 0);
  assert.equal(child.vx, 0);
  assert.equal(child.accelX, 0);
  assert.equal(child.vy, -0x54000 / 65536);
  assert.equal(child.accelY, 0x2800 / 65536);
  assert.equal(child.leapSplashed, 0);
  assert.equal(child.swimMode, 0);
  assert.equal(child.landSplashed, 0);

  // First LEAP tick: accelerate by 0x2800 and move once.
  const pyBefore = child.py;
  tickMerman(child, ctx);
  assert.equal(child.vy, -0x54000 / 65536 + 0x2800 / 65536);
  assert.ok(Math.abs(child.py - (pyBefore + child.vy)) < 1e-12);
  assert.equal(child.px, pxBefore);
  assert.equal(child.contactEnabled, true);
});

test('Merman choose->swim uses the C 32 px distance and +-Q16(0.5) speeds', () => {
  const child = spawnChild();
  const ctx = makeCtx({ px: 160, py: 464 }); // 11 px to the right of px 149
  child.subState = MERMAN_TIMING.subStates.choose;
  child.py = 464;
  const pxBefore = child.px;

  tickMerman(child, ctx);
  assert.equal(child.subState, MERMAN_TIMING.subStates.swim);
  assert.equal(child.timer, 0);
  // RandomNumberGenerator() & 1 == 0 selects -Q16(0.5).
  assert.equal(child.vx, -0x8000 / 65536);
  assert.equal(child.vy, 0x8000 / 65536);
  assert.equal(child.accelX, 0);
  assert.equal(child.accelY, 0);
  assert.equal(child.px, pxBefore, 'CHOOSE does not move in the distance<=32 branch');

  tickMerman(child, ctx);
  assert.equal(child.px, pxBefore - 0.5);
  assert.equal(child.py, 464.5);
  assert.equal(child.contactEnabled, true);
});

test('Merman attack spawns the C shot and restarts with RestartJump', () => {
  const e = makeMerman();
  const shots = [];
  const sounds = [];
  const ctx = makeCtx({ px: 260, py: 512 }, {
    rng: () => 0,
    spawnProjectile: (shot) => shots.push(shot),
    playSound: (song) => sounds.push(song),
  });

  // First tick resolves the create-time facing and lands the body.
  tickMerman(e, ctx);
  assert.equal(e.flipX, true);

  // Force the JUMP_OUT 60-frame counter; rng & 3 == 0 selects ATTACK
  // (merman.c:426-436).
  e.timer = 60;
  tickMerman(e, ctx);
  assert.equal(e.state, 'mermanAttack');
  assert.equal(e.subState, 0);
  assert.equal(e.contactEnabled, true);

  let guard = 0;
  while (shots.length === 0 && guard < 400) {
    const stepAtSpawn = e.animStep;
    tickMerman(e, ctx);
    guard += 1;
    if (shots.length > 0) assert.ok(stepAtSpawn > 3, `animStep ${stepAtSpawn}`);
  }
  assert.equal(shots.length, 1);
  assert.deepEqual(sounds, [0x7a]);

  const shot = shots[0];
  assert.equal(shot.type, 'mermanShot');
  assert.equal(shot.px, Math.trunc(e.px) + 5); // 5 px in front, flipX true
  assert.equal(shot.py, Math.trunc(e.py) - 24);
  assert.equal(shot.vx, 0x20000 / 65536);
  assert.equal(shot.vy, 0);
  assert.equal(shot.gravity, 0);
  assert.equal(shot.damage, e.attack);
  assert.equal(shot.damage, 9);
  assert.equal(shot.attributes, 2);
  assert.equal(shot.reaction, 1);
  assert.deepEqual(shot.box, { x1: -8, y1: -4, x2: 8, y2: 4 });
  assert.equal(shot.ownerUid, e.uid);
  assert.equal(shot.animIndex, 6);
  assert.equal(shot.spriteLayer, e.spriteLayer + 1);
  assert.equal(shot.scrollWithBg, true);
  assert.equal(shot.offscreenMargin, 1);
  assert.equal(shot.ttl, MERMAN_TIMING.shotCrossingTicks);
  assert.deepEqual(shot.burst, {
    timer: 0x28,
    effects: 2,
    width: 0x0a0000 / 65536,
    height: 0x040000 / 65536,
  });

  guard = 0;
  while (e.state === 'mermanAttack' && guard < 400) {
    tickMerman(e, ctx);
    guard += 1;
  }
  // spawnParam0 == 0 -> RestartJump (merman.c:447-462): velY Q16(4),
  // accelY 0x1800, velX Q16(0.5) toward the target, timer 0, animation 2.
  assert.equal(e.state, 'mermanMove');
  assert.equal(e.subState, MERMAN_TIMING.subStates.jumpOut);
  assert.equal(e.animIndex, 2);
  assert.equal(e.vy, 0x40000 / 65536);
  assert.equal(e.accelY, 0x1800 / 65536);
  assert.equal(e.vx, 0x8000 / 65536);
  assert.equal(e.timer, 0);
  assert.equal(e.contactEnabled, true);
});

test('Merman death uses timer 40 and drops contact damage', () => {
  const e = makeMerman();
  e.hp = 0;
  const effects = [];
  const ctx = makeCtx({ px: 0, py: 512 }, {
    spawnEffect: (spec) => effects.push(spec),
  });

  tickMerman(e, ctx);
  assert.equal(e.state, 'mermanDeath');
  assert.equal(e.timer, 40);
  assert.equal(e.vx, 0);
  assert.equal(e.accelX, 0);
  assert.equal(e.vy, 0);
  assert.equal(e.accelY, 0x2000 / 65536);
  assert.equal(e.contactEnabled, false);
  assert.equal(e.defeated, true);

  tickMerman(e, ctx);
  // Entity_MoveWithOptionalCeilingCollision(..., 0x20000, ...): the 0x2000
  // gravity step is clamped by the floor and replaced with landingVelocity.
  assert.equal(e.py, 512);
  assert.equal(e.vy, 0x20000 / 65536);
  assert.equal(e.timer, 39);
  assert.equal(e.hidden, false);
  assert.equal(e.contactEnabled, false);
  assert.ok(effects.some((spec) => spec.type === 'fragment'));

  for (let i = 0; i < 80 && !e.dead; i += 1) tickMerman(e, ctx);
  assert.equal(e.dead, true);
});

test('600-tick smoke loop runs both officers and merman spawner without throwing', () => {
  const officer = makeOfficer();
  const placed = makeMerman();
  const spawner = makeSpawner();
  const enemies = [officer, placed, spawner];

  let seed = 0x12345678;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed;
  };
  let uid = 1000;
  const shots = [];
  const ctx = makeCtx({ px: 0, py: 512 }, {
    rng,
    nextUid: () => {
      uid += 1;
      return uid;
    },
    spawnEnemy: (child) => enemies.push(child),
    spawnProjectile: (shot) => shots.push(shot),
    spawnEffect: () => {},
    playSound: () => {},
  });

  for (let tick = 0; tick < 600; tick += 1) {
    ctx.player.px = 100 + (tick % 300);
    ctx.player.py = 512;
    ctx.cameraPx = Math.max(0, ctx.player.px - 120);
    const snapshot = enemies.slice();
    for (const enemy of snapshot) {
      if (enemy.name === 'Zombie Officer') tickZombieOfficer(enemy, ctx);
      else tickMerman(enemy, ctx);
      assert.ok(Number.isFinite(enemy.px), 'finite px');
      assert.ok(Number.isFinite(enemy.py), 'finite py');
      assert.ok(Number.isFinite(enemy.hp), 'finite hp');
      assert.ok(Number.isFinite(enemy.attack), 'finite attack');
      assert.ok(Number.isFinite(enemy.defense), 'finite defense');
      assert.equal(typeof enemy.state, 'string');
    }
  }
  assert.ok(enemies.length > 3, 'spawner produced children during the smoke run');
  for (const shot of shots) {
    assert.ok(Number.isFinite(shot.px) && Number.isFinite(shot.py) && Number.isFinite(shot.vx),
      'spawned shots have finite coordinates');
  }
});
