/*
 * Direct unit tests for js/port/soma.js against the decompiled ROM values.
 *
 * Each expected number is the 16.16 value from the C sources, written next to
 * the source line that defines it:
 *
 *   include/player_physics.h  PLAYER_FALL_ACCEL_MIN, GroundControl/AirControl,
 *                             Decel, ApplyAccelX
 *   src/player/player_soma.c  Soma_Update, Soma_HandleJumpInput,
 *                             Soma_UpdateJumpControl, TryBackdash,
 *                             Soma_UpdateKnockback, Soma_UpdateGroundHurt,
 *                             Soma_StartDeath, Player_UpdateDeath
 *   src/data/anim_text_hit_tables.c  sHitTimers
 *   src/player/player_level.c Player_ApplyEarnedLevels / _InitBaseLevelStats
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSoma, tickSoma, hurtSoma, gainExperience, somaIsImmuneTo, SOMA_INIT,
} from '../js/port/soma.js';

const ROOM_H = 1000;

function makeCtx(overrides = {}) {
  return {
    roomW: 2000,
    roomH: ROOM_H,
    platforms: [],
    rng: () => 0,
    phase: 'playing',
    redSouls: [],
    redShots: [],
    onAttack: () => {},
    onLand: () => {},
    onAttackActive: () => {},
    onSoulCast: () => {},
    ...overrides,
  };
}

const NO_INPUT = {
  left: false,
  right: false,
  up: false,
  jump: false,
  attack: false,
  dash: false,
  soul: false,
  jumpPressed: false,
  attackPressed: false,
  dashPressed: false,
  soulPressed: false,
};

function input(overrides = {}) {
  return { ...NO_INPUT, ...overrides };
}

function groundedSoma(overrides = {}) {
  const s = createSoma();
  s.px = 400;
  s.py = ROOM_H;
  s.onGround = true;
  s.airTime = 0;
  Object.assign(s, overrides);
  return s;
}

test('initial stats match Player_InitBaseLevelStats', () => {
  const s = createSoma();
  assert.equal(s.maxHp, 320);
  assert.equal(s.maxMp, 80);
  assert.equal(s.str, 10);
  assert.equal(s.con, 12);
  assert.equal(s.int, 11);
  assert.equal(s.lck, 9);
  // Player_CalculateAttack / Player_CalculateDefense (base corner, no gear).
  assert.equal(s.attack, 10);
  assert.equal(s.defense, 12 >> 1);
  assert.equal(s.level, 1);
  assert.equal(s.exp, 0);
  assert.equal(SOMA_INIT.lck, 9);
});

test('fall acceleration floor is PLAYER_FALL_ACCEL_MIN (-Q16(0.125))', () => {
  // Soma_UpdateJumpControl (1496-1517): releasing jump clips velY to
  // -Q16(0.25) and sets accelY to PLAYER_FALL_ACCEL_MIN (-0x2000).
  const released = createSoma();
  released.px = 400;
  released.py = 500;
  released.onGround = false;
  released.vy = -5;
  released.accelY = 0;
  released.airTime = 0x10;
  tickSoma(released, input({ jump: false }), makeCtx());
  assert.equal(released.accelY, -0x2000 / 65536);

  // Holding jump inside [-0x1BFFF, 0x1FFF] lowers accelY by 0x800 and clamps
  // it at the same -0x2000 floor (not -0x1000).
  const held = createSoma();
  held.px = 400;
  held.py = 500;
  held.onGround = false;
  held.vy = -1;
  held.accelY = -0.1;
  held.airTime = 0x10;
  tickSoma(held, input({ jump: true }), makeCtx());
  assert.equal(held.accelY, -0x2000 / 65536);
});

test('weapon attack keeps ground inertia and uses 0x4000 deceleration', () => {
  const s = groundedSoma({ vx: 0x18000 / 65536 });
  const ctx = makeCtx();

  tickSoma(s, input({ attack: true, attackPressed: true }), ctx);
  assert.ok(s.attackTimer > 0, 'attack started');
  // Horizontal control ran before the attack input (2762 then 2767):
  // 1.5 - 0x4000.
  assert.equal(s.vx, (0x18000 - 0x4000) / 65536);

  tickSoma(s, input(), ctx);
  assert.ok(s.attackTimer > 0, 'still attacking');
  // PLAYER_STATE_WEAPON_ATTACK: AirControl on the ground -> AccelX 0x4000.
  assert.equal(s.vx, (0x18000 - 0x8000) / 65536);
  assert.notEqual(s.vx, 0, 'attack no longer zeroes velX');
});

test('weapon attack in the air sets velX to +-0x18000 without flipping', () => {
  const s = createSoma();
  s.px = 400;
  s.py = 500;
  s.onGround = false;
  s.airTime = 0x10;
  s.vy = 0;
  s.accelY = 0;
  s.attackTimer = 10;
  s.facing = -1;

  tickSoma(s, input({ right: true }), makeCtx());
  assert.equal(s.vx, 0x18000 / 65536);
  // AirControl (player_physics.h:508-528) never writes flipX.
  assert.equal(s.facing, -1);

  s.attackTimer = 10;
  tickSoma(s, input({ left: true }), makeCtx());
  assert.equal(s.vx, -0x18000 / 65536);
});

test('backdash decays 0x2800 every frame and stops on zero crossing', () => {
  const s = groundedSoma({ abilities: new Set([0]), facing: 1 });
  const ctx = makeCtx();

  tickSoma(s, input({ dash: true, dashPressed: true }), ctx);
  assert.ok(s.backdashTimer > 0, 'backdash started');
  assert.equal(s.action, 'dash');
  // TryBackdash sets -Q16(3.75); the same frame's BACKDASHING branch adds the
  // +0x2800 acceleration.
  assert.equal(s.vx, -(3.75 - 0x2800 / 65536));
  const first = s.vx;

  tickSoma(s, input(), ctx);
  assert.equal(s.vx - first, 0x2800 / 65536);
  const second = s.vx;
  tickSoma(s, input(), ctx);
  assert.equal(s.vx - second, 0x2800 / 65536);

  // Crossing zero clears both velX and accelX (ApplyAccelX).
  const crossing = groundedSoma({ abilities: new Set([0]), backdashTimer: 5, vx: -0.1 });
  tickSoma(crossing, input(), makeCtx());
  assert.equal(crossing.vx, 0);
  assert.equal(crossing.accelX, 0);
});

test('holding UP suppresses the backdash', () => {
  const s = groundedSoma({ abilities: new Set([0]) });
  tickSoma(s, input({ dash: true, dashPressed: true, up: true }), makeCtx());
  assert.equal(s.backdashTimer, 0);
  assert.equal(s.vx, 0);
});

test('jump and attack on the same tick only attacks', () => {
  const s = groundedSoma();
  tickSoma(s, input({
    attack: true, attackPressed: true, jump: true, jumpPressed: true,
  }), makeCtx());
  assert.ok(s.attackTimer > 0, 'weapon attack started');
  assert.equal(s.action, 'attack');
  // Soma_HandleJumpInput returns under PLAYER_ACTION_ANY_ATTACK (1415).
  assert.equal(s.vy, 0);
  assert.equal(s.onGround, true);
});

test('backdash cancels an attack and an attack can start during a backdash', () => {
  const ctx = makeCtx();
  const cancel = groundedSoma({ abilities: new Set([0]) });
  tickSoma(cancel, input({ attack: true, attackPressed: true }), ctx);
  assert.ok(cancel.attackTimer > 0);
  tickSoma(cancel, input({ dash: true, dashPressed: true }), ctx);
  assert.equal(cancel.attackTimer, 0);
  assert.ok(cancel.backdashTimer > 0);
  assert.equal(cancel.action, 'dash');

  const during = groundedSoma({ abilities: new Set([0]) });
  tickSoma(during, input({ dash: true, dashPressed: true }), ctx);
  assert.ok(during.backdashTimer > 0);
  const dashVx = during.vx;
  tickSoma(during, input({ attack: true, attackPressed: true }), ctx);
  assert.ok(during.attackTimer > 0);
  assert.equal(during.backdashTimer, 0);
  assert.equal(during.action, 'attack');
  // The dash's 0x2800 deceleration ran before the attack input (2747-2767).
  assert.ok(during.vx > dashVx);
});

test('ground hurt uses PLAYER_STATE_GROUND_HURT and the 50 frame timer', () => {
  const s = groundedSoma();
  const ctx = makeCtx();
  const res = hurtSoma(s, { attack: 9, px: s.px + 30, reaction: 0, hitType: 8 }, ctx);
  assert.ok(res && !res.dead);
  assert.ok(res.damage > 0);
  assert.equal(s.hurtKind, 'ground');
  assert.equal(s.action, 'hurt');
  // SetHitTimer(entity, 8, 50) overrides sHitTimers[8] = 80 on the ground.
  assert.equal(s.hitImmunity[8], 50);
  assert.ok(somaIsImmuneTo(s, 8));

  const again = hurtSoma(s, { attack: 9, px: s.px + 30, reaction: 0, hitType: 8 }, ctx);
  assert.equal(again, null, 'type-8 hit timer blocks the second contact');
  assert.equal(s.hp, 320 - res.damage);
});

test('airborne contact keeps the 80 frame type-8 timer and knocks back', () => {
  const s = createSoma();
  s.px = 400;
  s.py = 500;
  s.onGround = false;
  s.hp = 320;

  const res = hurtSoma(s, { attack: 9, px: 500, reaction: 0, hitType: 8 }, makeCtx());
  assert.ok(res && !res.dead);
  assert.equal(s.hitImmunity[8], 80); // sHitTimers[8]
  assert.equal(s.hurtKind, 'knockback');
  assert.equal(s.onGround, false);
  // Source on the right: velX -Q16(1.5), accelX +0x200, velY -Q16(2),
  // accelY -0x1000 (player_soma.c:2644-2667).
  assert.equal(s.vx, -0x18000 / 65536);
  assert.equal(s.accelX, 0x200 / 65536);
  assert.equal(s.vy, -0x20000 / 65536);
  assert.equal(s.accelY, -0x1000 / 65536);
});

test('bone projectile is type 10 with 120 frames of immunity and knockback', () => {
  const s = groundedSoma();
  const res = hurtSoma(s, { attack: 20, px: s.px - 40, reaction: 1, hitType: 10 }, makeCtx());
  assert.ok(res && !res.dead);
  assert.equal(s.hitImmunity[10], 120); // sHitTimers[10]
  assert.equal(s.hitImmunity[8], undefined);
  assert.ok(somaIsImmuneTo(s, 10));
  assert.equal(somaIsImmuneTo(s, 8), false, 'immunity is per attack type');
  assert.equal(s.hurtKind, 'knockback');
  assert.equal(s.onGround, false);
  // Source on the left: pushed right, counter acceleration to the left.
  assert.equal(s.vx, 0x18000 / 65536);
  assert.equal(s.accelX, -0x200 / 65536);
  assert.equal(s.vy, -0x20000 / 65536);
  assert.equal(s.accelY, -0x1000 / 65536);

  const ctx = makeCtx();
  for (let i = 0; i < 119; i += 1) tickSoma(s, input(), ctx);
  assert.ok(somaIsImmuneTo(s, 10), 'one frame left after 119 ticks');
  tickSoma(s, input(), ctx);
  assert.equal(somaIsImmuneTo(s, 10), false);
});

test('death recoils backwards, decelerating 0x200 / accelY 0.125', () => {
  // Facing right toward the source: Soma_StartDeath (2251-2255) gives
  // velX -Q16(1), i.e. away from a source on the right.
  const s = groundedSoma({ hp: 1, facing: 1 });
  const res = hurtSoma(s, { attack: 20, px: s.px + 30, reaction: 0, hitType: 8 }, makeCtx());
  assert.ok(res && res.dead);
  assert.equal(s.dead, true);
  assert.equal(s.vx, -0x10000 / 65536);
  assert.equal(s.vy, -0x18000 / 65536);
  assert.equal(s.accelY, 0x2000 / 65536);

  const ctx = makeCtx();
  const startPy = s.py;
  tickSoma(s, input(), ctx);
  assert.equal(s.vx, (-0x10000 + 0x200) / 65536);
  assert.equal(s.vy, (-0x18000 + 0x2000) / 65536);
  assert.ok(s.py < startPy, 'the death recoil lifts the body');

  // Player_UpdateDeath adds accelY and stops at the zero crossing rather than
  // falling back to the floor.
  for (let i = 0; i < 20; i += 1) tickSoma(s, input(), ctx);
  assert.equal(s.vy, 0);
  assert.equal(s.accelY, 0);

  // Horizontal deceleration also stops without crossing zero.
  for (let i = 0; i < 200; i += 1) tickSoma(s, input(), ctx);
  assert.equal(s.vx, 0);
  assert.equal(s.accelX, 0);
});

test('each level grants +1 LCK (Player_ApplyEarnedLevels)', () => {
  const s = createSoma();
  assert.equal(s.lck, 9);

  assert.equal(gainExperience(s, 84), 1); // level 2 threshold 84
  assert.equal(s.level, 2);
  assert.equal(s.lck, 10);

  assert.equal(gainExperience(s, 204 - 84), 1); // level 3 threshold 204
  assert.equal(s.level, 3);
  assert.equal(s.lck, 11);
});

test('jump velocity, coyote jump and air jump keep their ROM values', () => {
  const ground = groundedSoma();
  tickSoma(ground, input({ jump: true, jumpPressed: true }), makeCtx());
  assert.equal(ground.onGround, false);
  assert.equal(ground.airTime, 0x10);
  // -0x4F400 + Q16(0.125) + 0x1A00 after one vertical update.
  assert.equal(ground.vy, -0x4ba00 / 65536);

  const air = createSoma();
  air.px = 400;
  air.py = 500;
  air.onGround = false;
  air.airTime = 0x10;
  air.vy = 1;
  air.abilities = new Set([2]);
  tickSoma(air, input({ jump: true, jumpPressed: true }), makeCtx());
  assert.equal(air.airJumpUsed, true);
  // -Q16(4.125) + Q16(0.125) + 0x1A00.
  assert.equal(air.vy, (-0x42000 + 0x2000 + 0x1a00) / 65536);
  assert.equal(air.accelY, 0x1400 / 65536);
});

test('gravity chain and 0x4000 ground deceleration', () => {
  const falling = createSoma();
  falling.px = 100;
  falling.py = 500;
  falling.onGround = false;
  falling.vy = 1;
  falling.accelY = 0;
  const ctx = makeCtx();

  tickSoma(falling, input(), ctx);
  assert.equal(falling.vy, 1 + 0x1a00 / 65536);
  assert.equal(falling.accelY, 0x400 / 65536);

  tickSoma(falling, input(), ctx);
  assert.equal(falling.vy, 1 + 0x1a00 / 65536 + 0x400 / 65536 + 0x1a00 / 65536);
  assert.equal(falling.accelY, 0x800 / 65536);

  const capped = createSoma();
  capped.px = 100;
  capped.py = 500;
  capped.onGround = false;
  capped.vy = 7.9;
  capped.accelY = 0.0625;
  tickSoma(capped, input(), makeCtx());
  assert.equal(capped.vy, 8); // Soma_Update clamps velY to Q16(8)

  const walking = groundedSoma({ vx: 0.5 });
  tickSoma(walking, input(), ctx);
  assert.equal(walking.vx, 0.5 - 0x4000 / 65536);
  tickSoma(walking, input(), ctx);
  assert.equal(walking.vx, 0);
});
