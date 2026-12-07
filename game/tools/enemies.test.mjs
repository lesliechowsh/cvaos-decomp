/*
 * Tests for the enemy dispatcher in game/js/port/enemies.js.
 *
 * Run with:
 *   node --test game/tools/enemies.test.mjs
 *
 * Expected numbers come from src/enemy/zombie.c, bat.c, skeleton.c and
 * ghost_dancer.c (Skeleton create).  The four later enemies have their own
 * suites (enemy-winged.test.mjs, enemy-officer.test.mjs); here they are only
 * checked through createEnemy / tickEnemy registration.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createEnemy,
  tickEnemy,
  enemyBox,
  damageEnemy,
  PORTED_ENEMIES,
} from '../js/port/enemies.js';

import {
  createWingedSkeleton,
  tickWingedSkeleton,
} from '../js/port/enemies/winged_skeleton.js';
import {
  createKillerDoll,
  tickKillerDoll,
} from '../js/port/enemies/killer_doll.js';
import {
  createZombieOfficer,
  tickZombieOfficer,
} from '../js/port/enemies/zombie_officer.js';
import {
  createMerman,
  tickMerman,
} from '../js/port/enemies/merman.js';

const Q = 65536;
const ROOM = { pixelWidth: 512, pixelHeight: 160 };

function makeCtx({
  player = { px: 100, py: 160 },
  rng = () => 0,
  cameraPx = 0,
  cameraPy = 0,
} = {}) {
  let uid = 1000;
  const projectiles = [];
  const enemies = [];
  return {
    player,
    roomW: ROOM.pixelWidth,
    roomH: ROOM.pixelHeight,
    cameraPx,
    cameraPy,
    rng,
    nextUid: () => {
      uid += 1;
      return uid;
    },
    spawnProjectile: (shot) => projectiles.push(shot),
    spawnEnemy: (enemy) => enemies.push(enemy),
    spawnEffect: () => ({}),
    playSound: () => {},
    projectiles,
    enemies,
  };
}

function queueRng(values, fallback = 0) {
  let index = 0;
  const rng = () => (index < values.length ? values[index++] : fallback);
  rng.calls = () => index;
  return rng;
}

function template(overrides = {}) {
  return { hp: 18, mp: 10, exp: 0, attack: 9, defense: 1, ...overrides };
}

function makeEnemy(name, record = {}, player = null, room = ROOM) {
  return createEnemy({
    uid: 1,
    entityId: 7,
    name,
    x: 100,
    y: 160,
    spawnParam0: 0,
    spawnParam1: 0,
    ...record,
  }, template(), room, player);
}

/* ------------------------------------------------------------------ */
/* Zombie — src/enemy/zombie.c                                         */
/* ------------------------------------------------------------------ */

test('zombie: walk velocity is damped by 3/4 each tick with 2 px upper bound', () => {
  // EnemyZombieCreate flips toward the player (100 < 400): flipX = 1.
  const zombie = makeEnemy('Zombie', {}, { px: 400, py: 160 });
  const ctx = makeCtx({ player: { px: 400, py: 160 }, rng: () => 0 });

  // Skip the PENDING_ROM emergence animation: the next tick performs
  // WalkVelocity (zombie.c:218-227).
  zombie.timer = 1;
  tickEnemy(zombie, ctx);
  assert.equal(zombie.state, 'zombieWalk');
  assert.equal(zombie.flipX, true);
  assert.equal(zombie.vx, 2); // Q16(2), first WalkVelocity
  assert.equal(zombie.timer, 600); // (rng & 511) + 600

  const startX = zombie.px;
  tickEnemy(zombie, ctx);
  // EntityDampVelocityX(entity, 4): 2 * 3/4 = 1.5 on the first walk tick.
  assert.equal(zombie.vx, 1.5);
  assert.equal(zombie.px, startX + 1.5);
  assert.ok(zombie.contactEnabled);

  tickEnemy(zombie, ctx);
  assert.equal(zombie.vx, 1.125);
  assert.equal(zombie.px, startX + 2.625);

  for (let i = 0; i < 200; i += 1) {
    tickEnemy(zombie, ctx);
    assert.ok(Math.abs(zombie.vx) <= 2, `|vx| = ${Math.abs(zombie.vx)}`);
  }
});

test('enemy AI parks while hitFlashTimer is nonzero (Enemy_IsStunned)', () => {
  const zombie = makeEnemy('Zombie', {}, { px: 400, py: 160 });
  const ctx = makeCtx({ player: { px: 400, py: 160 }, rng: () => 0 });
  zombie.timer = 1;
  tickEnemy(zombie, ctx); // emerge -> walk
  assert.equal(zombie.state, 'zombieWalk');
  const startX = zombie.px;
  zombie.hitFlash = 8;
  for (let i = 0; i < 8; i += 1) tickEnemy(zombie, ctx);
  assert.equal(zombie.px, startX, 'AI stayed parked for the flash');
  assert.equal(zombie.hitFlash, 0, 'flash counted down inside the stun check');
  tickEnemy(zombie, ctx);
  assert.ok(zombie.px !== startX, 'AI resumed on the next tick');
});

test('zombie: timer expiry enters STOP, rests 60 ticks, then SINKs', () => {
  const zombie = makeEnemy('Zombie', {}, { px: 400, py: 160 });
  const ctx = makeCtx({ player: { px: 400, py: 160 }, rng: () => 0 });
  zombie.state = 'zombieWalk';
  zombie.flipX = true;
  zombie.vx = 1.5;
  zombie.animTimer = 1;
  zombie.timer = 0; // zombie.c:249: if (timer-- <= 0) BeginSinking

  const startX = zombie.px;
  tickEnemy(zombie, ctx);
  assert.equal(zombie.state, 'zombieStop');
  // BeginSinking restores the position captured before the move.
  assert.equal(zombie.px, startX);
  assert.equal(zombie.timer, 0);

  for (let i = 0; i < 60; i += 1) tickEnemy(zombie, ctx);
  assert.equal(zombie.state, 'zombieStop'); // timer++ > 59 is still false
  assert.equal(zombie.timer, 60);

  tickEnemy(zombie, ctx);
  assert.equal(zombie.state, 'zombieSink');
  assert.equal(zombie.timer, 40); // PENDING_ROM sink animation length
  assert.equal(zombie.contactEnabled, false);

  for (let i = 0; i < 40; i += 1) tickEnemy(zombie, ctx);
  assert.equal(zombie.dead, true);
  assert.equal(zombie.deadTimer, 1); // zombie.c:314 fragment death timer
});

test('zombie: hitting a room wall goes to STOP instead of SINK', () => {
  const zombie = makeEnemy('Zombie', { x: 20 }, { px: 0, py: 160 });
  const ctx = makeCtx({ player: { px: 0, py: 160 }, rng: () => 0 });
  zombie.state = 'zombieWalk';
  zombie.flipX = false; // WalkVelocity => -Q16(2), walks left
  zombie.vx = -2;
  zombie.animTimer = 1;
  zombie.timer = 600;
  zombie.px = 9;

  tickEnemy(zombie, ctx);
  // Damped to -1.5, crossing the 8 px wall offset: BeginSinking restores 9.
  assert.equal(zombie.px, 9);
  assert.equal(zombie.state, 'zombieStop');
  assert.notEqual(zombie.state, 'zombieSink');
});

test('zombie spawner: screen-space x, camera scroll, unlimited retries, child count', () => {
  // Spawner recipe: spawnParam1 != 0, spawnParam0 = population limit.
  const spawner = makeEnemy('Zombie', {
    x: 0, y: 160, spawnParam0: 1, spawnParam1: 1,
  });
  assert.equal(spawner.state, 'zombieSpawner');
  assert.equal(spawner.hidden, true);

  // Player screen X = 1050 - 1000 = 50; candidate 120 is 70 px away (> 32),
  // so the do-while accepts it on the first roll.
  const ctx = makeCtx({
    player: { px: 1050, py: 160 },
    cameraPx: 1000,
    rng: queueRng([0, 120]),
  });
  tickEnemy(spawner, ctx);
  assert.equal(spawner.childCount, 1);
  assert.equal(ctx.enemies.length, 1);
  const child = ctx.enemies[0];
  assert.equal(child.px, 1120); // cameraPx + rng() % 240
  assert.equal(child.spawner, spawner);
  assert.equal(child.name, 'Zombie');

  // Any child removal decrements the controller (zombie.c:84-92), including
  // a player kill.
  assert.equal(damageEnemy(child, 999, 1, () => 0), 999);
  assert.equal(child.dead, true);
  assert.equal(spawner.childCount, 0);

  // The C do-while has no retry cap: a too-close first roll is retried.
  const retry = makeEnemy('Zombie', {
    x: 0, y: 160, spawnParam0: 1, spawnParam1: 1,
  });
  const retryCtx = makeCtx({
    player: { px: 100, py: 160 },
    cameraPx: 0,
    rng: queueRng([0, 90, 200]), // |100 - 90| = 10 <= 32, then 200
  });
  tickEnemy(retry, retryCtx);
  assert.equal(retryCtx.enemies.length, 1);
  assert.equal(retryCtx.enemies[0].px, 200);
});

/* ------------------------------------------------------------------ */
/* Bat — src/enemy/bat.c                                               */
/* ------------------------------------------------------------------ */

test('bat: waiting enables contact and faces the player', () => {
  const bat = makeEnemy('Bat', { x: 100, y: 50 }, { px: 200, py: 70 });
  assert.equal(bat.contactEnabled, true); // Entity_EnableBoxes (bat.c:79)

  const ctx = makeCtx({ player: { px: 200, py: 70 }, rng: () => 0 });
  tickEnemy(bat, ctx);
  // In the wide box (100 +- 112) but outside the tight one (100 +- 96):
  // stays waiting, still faces right.
  assert.equal(bat.state, 'batWait');
  assert.equal(bat.flipX, true);
  assert.equal(bat.contactEnabled, true);
});

test('bat: drop velocity is away from the target and integrates on entry', () => {
  const bat = makeEnemy('Bat', { x: 100, y: 50 }, { px: 150, py: 60 });
  const ctx = makeCtx({ player: { px: 150, py: 60 }, rng: () => 0 });

  tickEnemy(bat, ctx);
  assert.equal(bat.state, 'batDrop');
  assert.equal(bat.flipX, true);
  // Facing right => velX = +Q16(0.5), negated (bat.c:149-153).
  assert.equal(bat.vx, -0.5);
  assert.equal(bat.vy, 0.125);
  // 0x20 is decremented on the entry tick already.
  assert.equal(bat.timer, 31);
  // "entering the drop integrates": py + 0.125 on this same tick.
  assert.equal(bat.py, 50.125);
});

test('bat: drop timer uses the 0xFF wrap (33 decrements)', () => {
  const bat = makeEnemy('Bat', { x: 100, y: 50 }, { px: 150, py: 60 });
  const ctx = makeCtx({ player: { px: 150, py: 60 }, rng: () => 0 });
  tickEnemy(bat, ctx); // entry: timer 0x20 -> 0x1F
  assert.equal(bat.timer, 31);

  for (let i = 0; i < 31; i += 1) tickEnemy(bat, ctx);
  assert.equal(bat.state, 'batDrop'); // timer reached 0, no transition
  assert.equal(bat.timer, 0);

  tickEnemy(bat, ctx); // 0 -> 0xFF
  assert.equal(bat.state, 'batApproach');
});

test('bat: approach vx is +0.375 when facing right and -0.375 when left', () => {
  const right = makeEnemy('Bat', { x: 100, y: 50 }, { px: 200, py: 70 });
  right.state = 'batApproach';
  right.stage = 0;
  right.flipX = true;
  tickEnemy(right, makeCtx({ player: { px: 200, py: 200 }, rng: () => 0 }));
  assert.equal(right.vx, 0.375);

  const left = makeEnemy('Bat', { x: 100, y: 50 }, { px: 0, py: 70 });
  left.state = 'batApproach';
  left.stage = 0;
  left.flipX = false;
  tickEnemy(left, makeCtx({ player: { px: 0, py: 200 }, rng: () => 0 }));
  assert.equal(left.vx, -0.375);
});

/* ------------------------------------------------------------------ */
/* Skeleton — src/enemy/skeleton.c, create in ghost_dancer.c:373       */
/* ------------------------------------------------------------------ */

test('skeleton: create starts in combat movement with +-0x20 patrol and contact', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 400, py: 160 });
  assert.equal(skeleton.state, 'skelCombat'); // ghost_dancer.c:430-433
  assert.equal(skeleton.homeX, 100);
  assert.equal(skeleton.patrolLeft, 100 - 0x20);
  assert.equal(skeleton.patrolRight, 100 + 0x20);
  assert.equal(skeleton.contactEnabled, true); // Entity_EnableBoxes
  // LINKED_PART | ATTACHED_PART (ghost_dancer.c:388, 429).
  assert.equal(skeleton.skeletonFlags, 5);
});

test('skeleton patrol: turns at patrolRight/patrolLeft and keeps contact on', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 400, py: 160 });
  const ctx = makeCtx({ player: { px: 900, py: 300 }, rng: () => 0 });
  skeleton.state = 'skelPatrol';
  skeleton.sub = 1;
  skeleton.px = 140; // past patrolRight = 132
  skeleton.flipX = true;
  tickEnemy(skeleton, ctx);
  assert.equal(skeleton.flipX, false);
  assert.equal(skeleton.px, 140 - 0x6000 / Q);
  assert.equal(skeleton.contactEnabled, true);

  skeleton.px = 67; // before patrolLeft = 68
  skeleton.sub = 1;
  skeleton.flipX = false;
  tickEnemy(skeleton, ctx);
  assert.equal(skeleton.flipX, true);
  assert.equal(skeleton.px, 67 + 0x6000 / Q);
});

test('skeleton patrol: target box is 512x128, i.e. +-64 px vertically', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 400, py: 160 });
  skeleton.state = 'skelPatrol';
  skeleton.sub = 1;
  skeleton.px = 100;

  // dy = 70 > 64: outside Target_IsNearEntity(entity, 512, 128).
  let player = { px: 100, py: 90 };
  let ctx = makeCtx({ player, rng: () => 0 });
  tickEnemy(skeleton, ctx);
  assert.equal(skeleton.state, 'skelPatrol');

  // dy = 60 <= 64: enters combat movement.
  player = { px: skeleton.px, py: 100 };
  ctx = makeCtx({ player, rng: () => 0 });
  tickEnemy(skeleton, ctx);
  assert.equal(skeleton.state, 'skelCombat');
});

test('skeleton combat: walkSpeed 0x8000 is damped by >>4 each tick', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 220, py: 160 });
  const ctx = makeCtx({
    player: { px: 220, py: 160 },
    rng: queueRng([0, 0, 0, 0]), // discard, box width 0x80, timer 1, flourish
  });
  tickEnemy(skeleton, ctx);
  // skeleton.c:165, 192: 0x8000 - (0x8000 >> 4) = 0x7800 after one update.
  assert.equal(skeleton.walkSpeed, 0x7800 / Q);
  assert.equal(skeleton.state, 'skelCombat');
  assert.ok(skeleton.px > 100);
  assert.equal(skeleton.contactEnabled, true);
});

test('skeleton combat: reaches THROW in the centered box and fires the bone', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 150, py: 160 });
  const ctx = makeCtx({ player: { px: 150, py: 160 }, rng: () => 0 });

  tickEnemy(skeleton, ctx); // subState 0 -> 2, timer 1 -> 0
  tickEnemy(skeleton, ctx); // timer == 0, cooldown 0, target in 0xC4 x 0x80
  assert.equal(skeleton.state, 'skelWindup');

  skeleton.timer = 1;
  tickEnemy(skeleton, ctx);
  assert.equal(skeleton.state, 'skelThrow');
  assert.equal(ctx.projectiles.length, 1);
  const bone = ctx.projectiles[0];
  assert.equal(bone.type, 'bone');
  assert.equal(bone.px, Math.trunc(skeleton.px));
  assert.equal(bone.py, Math.trunc(skeleton.py) - 0x1e);
  // SkeletonProjectile_Update LAUNCH (skeleton.c:483-513).
  assert.equal(bone.vx, 0x8aaa / Q); // flipX true
  assert.equal(bone.vy, -3);
  assert.equal(bone.accelX, -0x1000 / Q);
  assert.equal(bone.gravity, 0x1800 / Q);
  assert.equal(bone.damage, 9);
  assert.equal(bone.reaction, 1);
  assert.deepEqual(bone.box, { x1: -1, y1: -1, x2: 1, y2: 1 }); // 2x2
  assert.equal(bone.deleteBelowScreenY, 0xaa);
  assert.equal(bone.destroyOnHit, false);
  assert.equal(bone.ttl, undefined);
});

test('skeleton bone: facing left mirrors vx and accelX', () => {
  const skeleton = makeEnemy('Skeleton', {}, { px: 0, py: 160 });
  assert.equal(skeleton.flipX, false);
  skeleton.state = 'skelWindup';
  skeleton.timer = 1;
  const ctx = makeCtx({ player: { px: 0, py: 160 }, rng: () => 0 });
  tickEnemy(skeleton, ctx);
  const bone = ctx.projectiles[0];
  assert.equal(bone.vx, -0x8aaa / Q);
  assert.equal(bone.accelX, 0x1000 / Q);
});

/* ------------------------------------------------------------------ */
/* damageEnemy / death timers                                          */
/* ------------------------------------------------------------------ */

test('damageEnemy: no knockback velocity and 9-tick same-type immunity', () => {
  const enemy = {
    uid: 99,
    name: 'Dummy',
    px: 100,
    py: 100,
    roomW: ROOM.pixelWidth,
    box: { w: 10, h: 10 },
    hp: 100,
    maxHp: 100,
    defense: 0,
    hitFlash: 0,
    invuln: 0,
    dead: false,
    hidden: false,
    contactEnabled: false,
    vx: 3,
    vy: -2,
  };
  const ctx = makeCtx({ player: { px: 300, py: 100 }, rng: () => 0 });

  assert.equal(damageEnemy(enemy, 10, 1, () => 0), 10);
  assert.equal(enemy.hp, 90);
  assert.equal(enemy.hitFlash, 8);
  assert.equal(enemy.invuln, 9); // sHitTimers[2] = 8, +1
  // The C OnHit callbacks set no velocity.
  assert.equal(enemy.vx, 3);
  assert.equal(enemy.vy, -2);

  assert.equal(damageEnemy(enemy, 10, 1, () => 0), 0);
  assert.equal(enemy.hp, 90);

  for (let i = 0; i < 8; i += 1) tickEnemy(enemy, ctx);
  assert.equal(enemy.invuln, 1);
  assert.equal(damageEnemy(enemy, 10, 1, () => 0), 0);
  tickEnemy(enemy, ctx);
  assert.equal(enemy.invuln, 0);
  assert.equal(damageEnemy(enemy, 5, 1, () => 0), 5);
});

test('death timers: Zombie 0x28, Bat 0x40, Skeleton 0xFF', () => {
  const zombie = makeEnemy('Zombie', {});
  damageEnemy(zombie, 999, 1, () => 0);
  assert.equal(zombie.dead, true);
  assert.equal(zombie.deadTimer, 0x28);

  const bat = makeEnemy('Bat', { y: 50 });
  damageEnemy(bat, 999, 1, () => 0);
  assert.equal(bat.dead, true);
  assert.equal(bat.deadTimer, 0x40);

  const skeleton = makeEnemy('Skeleton', {});
  damageEnemy(skeleton, 999, 1, () => 0);
  assert.equal(skeleton.dead, true);
  assert.equal(skeleton.deadTimer, 0xff);
});

test('keepDeathState enemies stay alive until their own death state runs', () => {
  const merman = makeEnemy('Merman', {}, { px: 200, py: 160 });
  assert.equal(merman.keepDeathState, true);

  damageEnemy(merman, 999, 1, () => 0);
  assert.equal(merman.hp, 0);
  assert.equal(merman.dead, false, 'damageEnemy must not kill a keepDeathState enemy');
  assert.equal(merman.hitFlash, 8);

  tickEnemy(merman, makeCtx({ player: { px: 200, py: 160 }, rng: () => 0 }));
  assert.equal(merman.state, 'mermanDeath');
});

/* ------------------------------------------------------------------ */
/* Registration of the four later enemies                              */
/* ------------------------------------------------------------------ */

test('PORTED_ENEMIES and createEnemy register the four new enemies', () => {
  const specs = [
    ['Winged Skeleton', createWingedSkeleton, tickWingedSkeleton],
    ['Killer Doll', createKillerDoll, tickKillerDoll],
    ['Zombie Officer', createZombieOfficer, tickZombieOfficer],
    ['Merman', createMerman, tickMerman],
  ];
  for (const [name, create, tick] of specs) {
    assert.ok(PORTED_ENEMIES.has(name), `${name} in PORTED_ENEMIES`);
    const enemy = makeEnemy(name, { y: 60 }, { px: 200, py: 100 });
    assert.ok(enemy, `${name} created`);
    assert.equal(enemy.name, name);
    assert.equal(enemy.customTick, tick);
    assert.equal(enemy.keepDeathState, true);

    const ctx = makeCtx({ player: { px: 200, py: 100 }, rng: () => 0 });
    tickEnemy(enemy, ctx); // dispatch must not throw
    assert.ok(Number.isFinite(enemy.px));
    assert.ok(Number.isFinite(enemy.py));
    const box = enemyBox(enemy);
    assert.ok(Number.isFinite(box.x1) && Number.isFinite(box.y2));
  }

  // The module's own first-tick initialisation actually ran.
  const winged = makeEnemy('Winged Skeleton', { y: 60 }, { px: 200, py: 100 });
  tickEnemy(winged, makeCtx({ player: { px: 200, py: 100 }, rng: () => 0 }));
  assert.equal(winged.pendingCreateRoll, false);

  const doll = makeEnemy('Killer Doll', { y: 160 }, { px: 200, py: 100 });
  tickEnemy(doll, makeCtx({ player: { px: 200, py: 100 }, rng: () => 0 }));
  assert.equal(doll.pendingInit, false);
});
