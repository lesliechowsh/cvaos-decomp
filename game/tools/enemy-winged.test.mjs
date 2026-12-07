/*
 * Tests for the Winged Skeleton and Killer Doll ports.
 *
 * Run with:
 *   node --test game/tools/enemy-winged.test.mjs
 *
 * The expected numbers come from src/enemy/winged_skeleton.c and
 * src/enemy/killer_doll.c.  Animation-script step lengths are PENDING_ROM in
 * the port (the sprite sheets are not exported), so where a transition is
 * gated on `animStep > 2` / `animDone` the exact tick count follows the
 * documented 8-frame step model rather than a C constant.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createWingedSkeleton,
  tickWingedSkeleton,
  wingedSkeletonBox,
} from '../js/port/enemies/winged_skeleton.js';

import {
  createKillerDoll,
  tickKillerDoll,
  killerDollBox,
} from '../js/port/enemies/killer_doll.js';

const ROOM = { pixelWidth: 480, pixelHeight: 160 };

// src/data/enemy_data.c:554-566.
const WINGED_TEMPLATE = {
  name: 'Winged Skeleton', hp: 20, mp: 10, exp: 3, attack: 14, defense: 1,
};

// src/data/enemy_data.c:734-746.
const DOLL_TEMPLATE = {
  name: 'Killer Doll', hp: 110, mp: 10, exp: 40, attack: 23, defense: 16,
};

function queueRng(values, fallback = 1) {
  let index = 0;
  const rng = () => (index < values.length ? values[index++] : fallback);
  rng.calls = () => index;
  return rng;
}

function makeCtx({
  player = { px: 100, py: 60 },
  rng = () => 1,
  cameraPx = 0,
  cameraPy = 0,
  tileClassify = null,
  tileAt = null,
  extra = {},
} = {}) {
  const events = {
    projectiles: [],
    enemies: [],
    effects: [],
  };
  let uid = 100;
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
    spawnProjectile: (shot) => events.projectiles.push(shot),
    spawnEnemy: (enemy) => events.enemies.push(enemy),
    spawnEffect: (effect) => events.effects.push(effect),
    ...(tileClassify ? { tileClassify } : {}),
    ...(tileAt ? { tileAt } : {}),
    events,
    ...extra,
  };
}

function wingedRecord(overrides = {}) {
  return {
    uid: 1,
    entityId: 20,
    name: 'Winged Skeleton',
    x: 100,
    y: 60,
    spawnParam0: 0,
    spawnParam1: 0,
    ...overrides,
  };
}

function dollRecord(overrides = {}) {
  return {
    uid: 1,
    entityId: 31,
    name: 'Killer Doll',
    x: 100,
    y: 150,
    spawnParam0: 0,
    spawnParam1: 0,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Winged Skeleton                                                     */
/* ------------------------------------------------------------------ */

test('winged skeleton: create exposes the template stats and initial state', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);

  assert.equal(e.uid, 1);
  assert.equal(e.entityId, 20);
  assert.equal(e.kind, 20);
  assert.equal(e.name, 'Winged Skeleton');
  assert.equal(e.template, WINGED_TEMPLATE);
  assert.equal(e.px, 100);
  assert.equal(e.py, 60);
  assert.equal(e.vx, 0);
  assert.equal(e.vy, 0);
  assert.equal(e.flipX, false);
  assert.equal(e.state, 'fly');
  assert.equal(e.sub, 0); // WINGED_SKELETON_FLY_APPROACH
  assert.equal(e.hp, 20);
  assert.equal(e.maxHp, 20);
  assert.equal(e.attack, 14);
  assert.equal(e.defense, 1);
  assert.equal(e.contactEnabled, false);
  assert.equal(e.hidden, false);
  assert.equal(e.hitFlash, 0);
  assert.equal(e.invuln, 0);
  assert.equal(e.dead, false);
  assert.equal(e.deadTimer, 0);
  assert.equal(e.roomW, ROOM.pixelWidth);
  assert.equal(e.roomH, ROOM.pixelHeight);
  assert.equal(e.timer, 0);
  assert.equal(e.box.w, 16);
  assert.equal(e.box.h, 24);

  assert.deepEqual(wingedSkeletonBox(e), {
    x1: 92, y1: 36, x2: 108, y2: 60,
  });
});

test('winged skeleton: create-time facing and velocity roll (0xC000..0xFFFF)', () => {
  const right = createWingedSkeleton(
    wingedRecord(), WINGED_TEMPLATE, ROOM,
  );
  // EnemyWingedSkeletonCreate: flipX = Entity_IsTargetRight; the roll is
  // taken on the first tick because create has no rng/player.
  tickWingedSkeleton(right, makeCtx({
    player: { px: 200, py: 60 },
    rng: () => 0,
  }));
  assert.equal(right.flipX, true);
  assert.equal(right.vx, 0xc000 / 65536); // exactly 0.75 px/frame
  assert.equal(right.px, 100.75);
  assert.equal(right.contactEnabled, true);

  const left = createWingedSkeleton(wingedRecord({ uid: 2 }), WINGED_TEMPLATE, ROOM);
  tickWingedSkeleton(left, makeCtx({
    player: { px: 20, py: 60 },
    rng: () => 0x3fff,
  }));
  assert.equal(left.flipX, false);
  assert.equal(left.vx, -((0xc000 + 0x3fff) / 65536));
  assert.equal(left.vx, -(0xffff / 65536));
});

test('winged skeleton: diagonal approach enters TURN_START (animation 3)', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.animTimer = 0; // step boundary, as reached once per animation loop

  const ctx = makeCtx({
    player: { px: 100, py: 100 }, // |dx| = 0 <= |dy| + 0x20
    rng: () => 1, // do not take the 1-in-3 idle-animation branch
  });
  tickWingedSkeleton(e, ctx);

  assert.equal(e.sub, 1); // WINGED_SKELETON_FLY_TURN_START
  assert.equal(e.animScript, 3);
  assert.equal(e.animDone, false);
});

test('winged skeleton: TURN_START waits for animDone, then loops animation 4', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.animTimer = 0;
  const ctx = makeCtx({ player: { px: 100, py: 100 }, rng: () => 1 });
  tickWingedSkeleton(e, ctx); // -> TURN_START, animation 3

  let ticks = 0;
  while (e.sub === 1 && ticks < 100) {
    tickWingedSkeleton(e, ctx);
    ticks += 1;
  }
  // PENDING_ROM animation 3 = 4 steps * 8 frames.
  assert.equal(ticks, 32);
  assert.equal(e.sub, 2); // WINGED_SKELETON_FLY_TURN
  assert.equal(e.animScript, 4);
  assert.equal(e.animTimer, 1); // Anim_Update ran on the transition tick
});

test('winged skeleton: TURN switches to TRACK when the target is behind', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.state = 'fly';
  e.sub = 2; // FLY_TURN
  e.vx = 0.75; // velX.whole > 0
  e.flipX = true;
  e.animStep = 0;
  e.animTimer = 0;

  const ctx = makeCtx({ player: { px: 80, py: 60 }, rng: () => 1 });
  tickWingedSkeleton(e, ctx);

  // Target_GetPixelX - posX < -0x10: 80 - 100.75 = -20.75.
  assert.equal(e.sub, 3); // WINGED_SKELETON_FLY_TRACK
  assert.equal(e.animScript, 2);
  assert.equal(e.px, 100.75); // EntityMove ran first
});

test('winged skeleton: blocked TRACK turns into the second throw attack', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.state = 'fly';
  e.sub = 3; // FLY_TRACK
  e.blocked = 1;
  e.flipX = true;
  e.vx = 0.75;
  e.animStep = 0;
  e.animTimer = 0;

  const ctx = makeCtx({ player: { px: 120, py: 80 }, rng: () => 1 });
  tickWingedSkeleton(e, ctx);

  // TURN(10): state = ATTACK, subState = WINGED_SKELETON_ATTACK_THROW_2_START.
  assert.equal(e.state, 'attack');
  assert.equal(e.sub, 10);
});

test('winged skeleton: blocked TURN uses ATTACK_CHOOSE', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.state = 'fly';
  e.sub = 2; // FLY_TURN
  e.blocked = 1;
  e.flipX = true;
  e.vx = 0.75;
  e.animStep = 0;
  e.animTimer = 0;

  const ctx = makeCtx({ player: { px: 110, py: 60 }, rng: () => 1 });
  tickWingedSkeleton(e, ctx);

  assert.equal(e.state, 'attack');
  assert.equal(e.sub, 0); // ATTACK_CHOOSE
});

test('winged skeleton: ATTACK_CHOOSE uses the 0x50 distance threshold', () => {
  const far = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  far.pendingCreateRoll = false;
  far.state = 'attack';
  far.sub = 0;
  tickWingedSkeleton(far, makeCtx({ player: { px: 300, py: 60 }, rng: () => 1 }));
  assert.equal(far.sub, 1); // ATTACK_RAISE
  assert.equal(far.animScript, 5);

  const near = createWingedSkeleton(wingedRecord({ uid: 2 }), WINGED_TEMPLATE, ROOM);
  near.pendingCreateRoll = false;
  near.state = 'attack';
  near.sub = 0;
  tickWingedSkeleton(near, makeCtx({ player: { px: 140, py: 60 }, rng: () => 1 }));
  assert.equal(near.sub, 2); // ATTACK_THROW
  assert.equal(near.animScript, 6);
});

test('winged skeleton: throw fires after animStep > 2 with the C shot parameters', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.state = 'attack';
  e.sub = 10; // ATTACK_THROW_2_START
  e.flipX = true;

  const ctx = makeCtx({ player: { px: 300, py: 60 } });

  // Entry tick starts looped animation 7; the release gate is the C's
  // `animStep > 2` (winged_skeleton.c:435).  PENDING_ROM animation 7 has
  // 5 steps of 8 frames, so the 4th step is reached after 24 Anim_Update
  // calls: 25 ticks including the entry tick.
  let ticks = 0;
  while (ctx.events.projectiles.length === 0 && ticks < 100) {
    tickWingedSkeleton(e, ctx);
    ticks += 1;
  }
  assert.equal(ticks, 25);
  assert.equal(e.sub, 12); // ATTACK_THROW_2_END
  assert.equal(ctx.events.projectiles.length, 1);

  const shot = ctx.events.projectiles[0];
  assert.equal(shot.type, 'wingedSkeletonShot');
  assert.equal(shot.px, 121); // posX + 0x15
  assert.equal(shot.py, 51); // posY - 9
  assert.equal(shot.vx, 2); // Q16(2) = 0x20000
  assert.equal(shot.vy, 2); // Q16(2) = 0x20000
  assert.equal(shot.gravity, 0);
  assert.equal(shot.damage, 14); // entity->attack
  assert.equal(shot.ownerUid, 1);
  assert.equal(shot.flipX, true);
  // WingedSkeletonShot_Update: three cycling 4x4 boxes, hit type 8,
  // reaction 1, never consumed, EntityIsOutsideScreen margin 1.
  assert.deepEqual(shot.boxes, [
    { x1: 0, y1: -4, x2: 4, y2: 0 },
    { x1: 12, y1: -16, x2: 16, y2: -12 },
    { x1: 24, y1: -28, x2: 28, y2: -24 },
  ]);
  assert.equal(shot.hitType, 8);
  assert.equal(shot.reaction, 1);
  assert.equal(shot.destroyOnHit, false);
  assert.equal(shot.offscreenMargin, 1);

  // Animation 7 loops (5 * 8 frames); ATTACK_THROW_2_END returns to
  // FLY/LEAVE on animDone.  Total ticks from entry to FLY_LEAVE = 41.
  while (e.state !== 'fly' && ticks < 200) {
    tickWingedSkeleton(e, ctx);
    ticks += 1;
  }
  assert.equal(ticks, 41);
  assert.equal(e.state, 'fly');
  assert.equal(e.sub, 4); // WINGED_SKELETON_FLY_LEAVE
  assert.equal(e.animScript, 1);
});

test('winged skeleton: off-screen death uses the margin-4 window (-48..288)', () => {
  const safe = createWingedSkeleton(wingedRecord({ x: 288 }), WINGED_TEMPLATE, ROOM);
  safe.pendingCreateRoll = false;
  tickWingedSkeleton(safe, makeCtx({ player: { px: 0, py: 60 } }));
  assert.equal(safe.state, 'fly');

  const gone = createWingedSkeleton(wingedRecord({ uid: 2, x: 289 }), WINGED_TEMPLATE, ROOM);
  gone.pendingCreateRoll = false;
  tickWingedSkeleton(gone, makeCtx({ player: { px: 0, py: 60 } }));
  assert.equal(gone.state, 'death');
  assert.equal(gone.dead, true);
  assert.equal(gone.contactEnabled, false);
});

test('winged skeleton: HP <= 0 spawns seven death pieces (frames 0x24..0x2A)', () => {
  const e = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  e.pendingCreateRoll = false;
  e.hp = 0;

  const ctx = makeCtx({ player: { px: 100, py: 60 }, rng: () => 0 });
  tickWingedSkeleton(e, ctx);

  assert.equal(ctx.events.effects.length, 7);
  assert.deepEqual(
    ctx.events.effects.map((effect) => effect.frame),
    [0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a],
  );
  assert.equal(e.dead, true);
});

test('winged skeleton: spawner uses the 1/32 roll and places the child', () => {
  const record = wingedRecord({
    x: 50, y: 60, spawnParam0: 2, spawnParam1: 1,
  });
  const e = createWingedSkeleton(record, WINGED_TEMPLATE, ROOM);
  assert.equal(e.state, 'spawner');
  assert.equal(e.hidden, true);
  assert.equal(e.contactEnabled, false);

  const ctx = makeCtx({
    player: { px: 20, py: 100 },
    // chance roll 0 (low five bits clear), y roll 0 -> 0x30
    rng: queueRng([0, 0]),
  });
  tickWingedSkeleton(e, ctx);

  assert.equal(e.childCount, 1);
  assert.equal(ctx.events.enemies.length, 1);
  const child = ctx.events.enemies[0];
  // Player screen x <= 0x1FFFFF (32 px): spawn at +0x1000000 (256 px);
  // bg yVel = 0: y = (rng & 0x3F) + 0x30.
  assert.equal(child.px, 256);
  assert.equal(child.py, 0x30);
  assert.equal(child.state, 'fly');
  assert.equal(child.spawner, e);

  // Next roll misses the 1-in-32 gate.
  tickWingedSkeleton(e, ctx);
  assert.equal(e.childCount, 1);
  assert.equal(ctx.events.enemies.length, 1);
});

test('winged skeleton: spawner offsets follow camera and the -0x10 branch', () => {
  const e = createWingedSkeleton(
    wingedRecord({ x: 50, y: 60, spawnParam0: 3, spawnParam1: 1 }),
    WINGED_TEMPLATE,
    ROOM,
  );
  const ctx = makeCtx({
    player: { px: 320, py: 100 }, // screen x = 320 - 100 = 220 > 0xD00000/65536
    cameraPx: 100,
    rng: queueRng([0, 0]),
  });
  tickWingedSkeleton(e, ctx);

  const child = ctx.events.enemies[0];
  assert.equal(child.px, 100 - 0x10); // camera + (-0x100000 >> 16)
  assert.equal(child.py, 0x30);
});

test('winged skeleton: spawner child death decrements childCount', () => {
  const spawner = createWingedSkeleton(
    wingedRecord({ x: 50, y: 60, spawnParam0: 2, spawnParam1: 1 }),
    WINGED_TEMPLATE,
    ROOM,
  );
  spawner.childCount = 1;

  const child = createWingedSkeleton(wingedRecord({ uid: 9, x: 300 }), WINGED_TEMPLATE, ROOM);
  child.pendingCreateRoll = false;
  child.spawner = spawner;

  tickWingedSkeleton(child, makeCtx({ player: { px: 0, py: 60 } }));
  assert.equal(child.dead, true);
  assert.equal(spawner.childCount, 0);
});

/* ------------------------------------------------------------------ */
/* Killer Doll                                                         */
/* ------------------------------------------------------------------ */

test('killer doll: create exposes the template stats and initial state', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);

  assert.equal(e.uid, 1);
  assert.equal(e.entityId, 31);
  assert.equal(e.kind, 31);
  assert.equal(e.name, 'Killer Doll');
  assert.equal(e.px, 100);
  assert.equal(e.py, 150);
  assert.equal(e.vx, 0);
  assert.equal(e.vy, 0);
  assert.equal(e.flipX, false);
  assert.equal(e.state, 'active');
  assert.equal(e.sub, 0); // KILLER_DOLL_ACTIVE_SLEEP
  assert.equal(e.hp, 110);
  assert.equal(e.maxHp, 110);
  assert.equal(e.attack, 23);
  assert.equal(e.defense, 16);
  assert.equal(e.contactEnabled, true);
  assert.equal(e.hidden, false);
  assert.equal(e.dead, false);
  assert.equal(e.roomW, ROOM.pixelWidth);
  assert.equal(e.roomH, ROOM.pixelHeight);
  assert.equal(e.box.w, 16);
  assert.equal(e.box.h, 28);

  assert.deepEqual(killerDollBox(e), {
    x1: 92, y1: 122, x2: 108, y2: 150,
  });
});

test('killer doll: ResetActive countdowns (0x80/0x20/0x100 minima) and decrement', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  const ctx = makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 });

  tickKillerDoll(e, ctx); // rolls rng%0x800+0x80, %0x100+0x20, %0x200+0x100
  assert.equal(e.lungeTimer, 0x80 - 1); // 127
  assert.equal(e.turnTimer, 0x20 - 1); // 31
  assert.equal(e.restTimer, 0x100 - 1); // 255
  assert.equal(e.sub, 0); // still asleep, target far away
  assert.equal(e.animScript, 0);
  assert.equal(e.contactEnabled, true);

  // Contact damage comes from Entity_DamagePlayerOnContact(entity, 0, 0, 0).
  assert.equal(e.attack, DOLL_TEMPLATE.attack);
});

test('killer doll: sleep -> wake at 0x3C0000 (60 px)', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  assert.equal(e.sub, 0);

  const near = makeCtx({ player: { px: 110, py: 150 }, rng: () => 0 });
  tickKillerDoll(e, near);
  // player at exactly (e.px + 10, e.py): within 60 px and not equal.
  assert.equal(e.sub, 1); // KILLER_DOLL_ACTIVE_WAKE
  assert.equal(e.animScript, 1);
});

test('killer doll: WAKE waits for animDone then rises at -Q16(0.25)', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  const near = makeCtx({ player: { px: 110, py: 150 }, rng: () => 0 });
  tickKillerDoll(e, near); // -> WAKE

  let ticks = 0;
  while (e.sub === 1 && ticks < 100) {
    tickKillerDoll(e, near);
    ticks += 1;
  }
  // PENDING_ROM animation 1 = 4 steps * 8 frames.
  assert.equal(ticks, 32);
  assert.equal(e.sub, 2); // KILLER_DOLL_ACTIVE_RISE
  assert.equal(e.vy, -(0x4000 / 65536)); // -0.25 px/frame
  assert.equal(e.timer, 0);
});

test('killer doll: RISE lasts 34 updates (`timer++ > 0x20`) then turns', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  const near = makeCtx({ player: { px: 110, py: 150 }, rng: () => 0 });
  tickKillerDoll(e, near);
  while (e.sub === 1) tickKillerDoll(e, near); // -> RISE (entry tick moved -0.25)

  const startPy = e.py;
  let ticks = 0;
  while (e.sub === 2 && ticks < 100) {
    tickKillerDoll(e, near);
    ticks += 1;
  }
  assert.equal(ticks, 34);
  assert.equal(e.sub, 4); // KILLER_DOLL_ACTIVE_TURN
  assert.equal(e.vy, 0);
  assert.equal(e.spriteLayer, 3);
  // 33 of the 34 ticks move at -0.25 px/frame; the transition tick zeroes
  // velY before integration.
  assert.equal(e.py, startPy - 33 * 0.25);
});

test('killer doll: FLOAT stage 0 uses Q16(0.25) on the 1-in-4 branch', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  e.sub = 3; // FLOAT
  e.stage = 0;
  e.lungeTimer = 1000;
  e.turnTimer = 1000;
  e.restTimer = 1000;

  const ctx = makeCtx({ player: { px: 110, py: 150 }, rng: () => 0 });
  tickKillerDoll(e, ctx);

  // rng & 3 == 0: FaceTarget, flip away, velX = Q16(0.25), then negated
  // because the target is to the right (distanceX < 0).
  assert.equal(e.vx, -0.25);
  assert.equal(e.vy, 0);
  assert.equal(e.flipX, false);
  assert.equal(e.stage, 1);
  assert.equal(e.animScript, 4);
  assert.equal(e.px, 100 - 0.25);
});

test('killer doll: FLOAT stage 0 else branch uses 0x8800 on both axes', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  e.sub = 3;
  e.stage = 0;
  e.lungeTimer = 1000;
  e.turnTimer = 1000;
  e.restTimer = 1000;

  const ctx = makeCtx({ player: { px: 110, py: 160 }, rng: () => 1 });
  tickKillerDoll(e, ctx);

  assert.equal(e.vx, 0x8800 / 65536); // 0.53125
  assert.equal(e.vy, 0x8800 / 65536);
  assert.equal(e.stage, 1);
  assert.equal(e.px, 100 + 0x8800 / 65536);
  assert.equal(e.py, 150 + 0x8800 / 65536);
});

test('killer doll: FLOAT countdowns choose FALL/TURN/CHARGE (lines 324-348)', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  e.sub = 3;
  e.stage = 1;
  e.vx = 0.25;
  e.vy = 0;
  e.turnTimer = 100;
  e.restTimer = 0; // restTimer == 0 -> FALL
  e.lungeTimer = 100;
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  assert.equal(e.sub, 6); // KILLER_DOLL_ACTIVE_FALL
  assert.equal(e.stage, 0);

  // turnTimer wins over FALL when both are zero (the ifs run in order).
  e.sub = 3;
  e.stage = 1;
  e.turnTimer = 0;
  e.restTimer = 0;
  e.lungeTimer = 100;
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  assert.equal(e.sub, 4); // KILLER_DOLL_ACTIVE_TURN

  // lungeTimer == 0, target in front within 0x280000 (40 px) -> CHARGE.
  e.sub = 3;
  e.stage = 1;
  e.vx = 0.25;
  e.vy = 0;
  e.turnTimer = 100;
  e.restTimer = 100;
  e.lungeTimer = 0;
  e.flipX = true; // target ahead to the right
  tickKillerDoll(e, makeCtx({ player: { px: 110, py: 150 }, rng: () => 0 }));
  assert.equal(e.sub, 5); // KILLER_DOLL_ACTIVE_CHARGE
  assert.equal(e.stage, 0);
});

test('killer doll: CHARGE aims through ArcTan2/Sin and counts down (lines 249-284)', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  e.sub = 5; // CHARGE
  e.stage = 0;
  e.flipX = false;
  e.lungeTimer = 1000;
  e.turnTimer = 1000;
  e.restTimer = 1000;

  // Target 16 px below: angle = ArcTan2(0, 0) = 0.
  // velX = Sin(0x14000) = 1.0, velY = Sin(0x10000) = 0.
  const below = makeCtx({ player: { px: 100, py: 166 }, rng: () => 0 });
  tickKillerDoll(e, below);
  assert.equal(e.vx, 1);
  assert.equal(e.vy, 0);
  assert.equal(e.stage, 2); // stage 0 falls through stage 1
  assert.equal(e.timer, 0xff); // timer was 0, `--timer` wrapped to 0xFF
  assert.equal(e.px, 101);

  // Stage 2 with !flipX -> TURN; countdowns refreshed.
  tickKillerDoll(e, below);
  assert.equal(e.sub, 4); // KILLER_DOLL_ACTIVE_TURN
  assert.equal(e.stage, 0);
  assert.equal(e.lungeTimer, (0x800 * 0) + 0x80);
  assert.equal(e.turnTimer, 1030); // 998 (counted down) + 0x20
  assert.equal(e.restTimer, 1030);
});

test('killer doll: FALL drops 1 px and lands with timer 0x40..0x7F', () => {
  const e = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(e, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  e.sub = 6; // FALL
  e.stage = 0;
  e.py = ROOM.pixelHeight; // already on the fallback floor
  e.lungeTimer = 1000;
  e.turnTimer = 1000;
  e.restTimer = 1000;

  const ctx = makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 });
  tickKillerDoll(e, ctx);
  // Stage 0 falls through stage 1; the floor is hit, so animation 6 starts
  // and stage becomes 1 (the C increments 0 -> 1 here).
  assert.equal(e.stage, 1);
  assert.equal(e.timer, 0x40);
  assert.equal(e.animScript, 6);

  // One more stage-1 frame re-registers the landing and moves to stage 2.
  tickKillerDoll(e, ctx);
  assert.equal(e.stage, 2);
  assert.equal(e.timer, 0x40);

  // `--timer == 0xFF` on a u8: 64 decrements + the wrap frame.
  let ticks = 0;
  while (e.sub === 6 && ticks < 200) {
    tickKillerDoll(e, ctx);
    ticks += 1;
  }
  assert.equal(ticks, 65);
  assert.equal(e.sub, 1); // KILLER_DOLL_ACTIVE_WAKE
  assert.equal(e.animScript, 1);
  assert.equal(e.restTimer, 0x200); // rng % 0x400 + 0x200
});

test('killer doll: death disables contact and waits for body parts', () => {
  const noParts = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);
  const inertCtx = makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 });
  inertCtx.spawnEffect = undefined; // no effect slots available
  tickKillerDoll(noParts, inertCtx);
  noParts.hp = 0;
  tickKillerDoll(noParts, inertCtx);
  assert.equal(noParts.state, 'death');
  assert.equal(noParts.dead, true); // no effect slots -> delete immediately
  assert.equal(noParts.contactEnabled, false);

  const withParts = createKillerDoll(dollRecord({ uid: 2 }), DOLL_TEMPLATE, ROOM);
  tickKillerDoll(withParts, makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 }));
  withParts.hp = 0;
  const ctx = makeCtx({ player: { px: 400, py: 100 }, rng: () => 0 });
  tickKillerDoll(withParts, ctx);
  assert.equal(ctx.events.effects.length, 5);
  assert.equal(withParts.deathPartCount, 5);
  assert.equal(withParts.dead, false);
  assert.equal(withParts.hidden, true);
  assert.equal(withParts.contactEnabled, false);

  withParts.deathPartCount = 0; // effect layer reports the last part gone
  tickKillerDoll(withParts, ctx);
  assert.equal(withParts.dead, true);
});

/* ------------------------------------------------------------------ */
/* Smoke test                                                          */
/* ------------------------------------------------------------------ */

test('600-tick smoke: both enemies stay finite and never throw', () => {
  let seed = 1;
  const rng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };

  const winged = createWingedSkeleton(wingedRecord(), WINGED_TEMPLATE, ROOM);
  const doll = createKillerDoll(dollRecord(), DOLL_TEMPLATE, ROOM);

  for (let tick = 0; tick < 600; tick += 1) {
    const player = {
      px: 40 + ((tick * 3) % 400),
      py: 40 + ((tick * 7) % 100),
    };
    const ctx = makeCtx({ player, rng });
    tickWingedSkeleton(winged, ctx);
    tickKillerDoll(doll, ctx);
  }

  for (const value of [winged.px, winged.py, winged.vx, winged.vy]) {
    assert.equal(Number.isFinite(value), true);
  }
  for (const value of [doll.px, doll.py, doll.vx, doll.vy]) {
    assert.equal(Number.isFinite(value), true);
  }
});
