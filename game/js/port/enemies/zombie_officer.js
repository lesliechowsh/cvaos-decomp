/*
 * Zombie Officer (enemy template id 32), ported from:
 *   src/enemy/zombie_officer.c
 *
 * Scope of this port:
 *   EnemyZombieOfficerCreate          (zombie_officer.c:97-119)
 *   EnemyZombieOfficerUpdate          (zombie_officer.c:44-92)
 *     ZOMBIE_OFFICER_STATE_WALK       ZombieOfficer_UpdateWalk    (125-144)
 *     ZOMBIE_OFFICER_STATE_ATTACK     ZombieOfficer_UpdateAttack  (154-179)
 *     ZOMBIE_OFFICER_STATE_DEATH      three pieces + fragment death (59-85)
 *   ZombieOfficer_SpawnPiece physics  (215-247)
 *   contact flag of the body          (112-115, 267-270)
 *
 * Coordinates follow game/js/port/enemies.js: px is the body centre, py the
 * feet, +y points down, and positions are room pixels.  Speeds below are
 * pixels per 60 Hz tick; the original 16.16 values are quoted next to them.
 *
 * The C dispatcher calls Enemy_PreUpdate() at zombie_officer.c:49; its body is
 * src/engine/entity_common.c:420-438.  It culls by preview flags, registers the
 * entity with the bestiary when inside (-16, 0, 272, 176), returns 0 while
 * Enemy_IsStunned so the state update is skipped, then runs Hit_CheckWithPlayer.
 * The hit-flash gate below is that stun return; culling and bestiary tracking
 * have no JS equivalent (the demo has neither off-screen culling nor a
 * bestiary).
 *
 * PENDING_ROM
 *   OFFICER_BOX {w:20,h:44}
 *     Body box taken from the sprite frames.  The C reads it through
 *     Entity_UpdateBoxes/Anim_GetMaxBoxCount (zombie_officer.c:112-116); no
 *     numeric size exists in the source.
 *   OFFICER_WALK_STEPS = 8, OFFICER_WALK_STEP_TICKS = 8
 *     Animation 0 has no frame lengths in the C.  The walk logic only names
 *     the step events animStep==3/7 and animStep==2/6
 *     (zombie_officer.c:128,142); these two constants stand in for the sprite
 *     sheet's per-frame timing.
 *   OFFICER_ATTACK_STEPS = 6, OFFICER_ATTACK_STEP_TICKS = 8
 *     Animation 1 likewise has no frame lengths in the C.  The attack code
 *     only names animStep==4 (SE_SWING, zombie_officer.c:163) and animDone
 *     (zombie_officer.c:165); these constants stand in for the sheet data.
 *   DEATH_TIMER = 0x28 is the real C value (zombie_officer.c:204) and is used
 *     for the fragment-death visibility table, not a placeholder.
 *
 * ENVIRONMENT (not a behaviour choice): the JS runtime carries no BG tilemap.
 * Entity_SnapToGround and Entity_MoveWithCollision are therefore evaluated
 * against the room box, exactly like the existing enemies.js/soma.js ports:
 * room bottom = floor, room sides = walls.  The ROM collision flags produced by
 * Tile_Classify are unavailable here.
 */

const Q = 65536;
const SE_SWING = 0x85; // constants/songs.h: PlaySong(SE_SWING), zombie_officer.c:164

const OFFICER_BOX = { w: 20, h: 44 }; // PENDING_ROM (sprite frames)

const WALK_STEPS = 8; // PENDING_ROM
const WALK_STEP_TICKS = 8; // PENDING_ROM
const ATTACK_STEPS = 6; // PENDING_ROM
const ATTACK_STEP_TICKS = 8; // PENDING_ROM

// ZombieOfficer_UpdateWalk / UpdateAttack velocities (zombie_officer.c:137-140,
// 171-175) and Entity_MoveWithCollision arguments (zombie_officer.c:143).
const WALK_SPEED = 0x0a000 / Q; // Q16(0.625)
const WALK_VY = 0x10000 / Q; // Q16(1)
const WALK_ACCEL_Y = 0x2800 / Q; // 0x2800
const MOVE_LANDING_VELOCITY = 0x10000 / Q; // 0x10000
const MOVE_SPEED_LIMIT = 0x80000 / Q; // 0x80000
const MOVE_CEILING_OFFSET = -0x200000 / Q; // -0x200000 (-32 px)
const MOVE_WALL_OFFSET = 10; // s16 wallOffset = 10

// ZombieOfficer_UpdateAttack hop (zombie_officer.c:170-175).

// Attack target rectangle: Target_IsInRect(px - 50, py - 64, 100, 70)
// (zombie_officer.c:131).
const ATTACK_RECT = { dx: -50, dy: -64, w: 100, h: 70 };

// EnemyZombieOfficerUpdate death (zombie_officer.c:60-84).
const DEATH_TIMER = 0x28; // 0x28

// sEntityVisibilityPattern (src/data/entity_screen.c:8-12), used by
// Enemy_UpdateFragmentDeath (src/engine/enemy_common.c:343-375).
const VISIBILITY_PATTERN = [
  0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0,
  1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, 0, 1, 0, 0, 0, 1,
];

function s16(value) {
  return (value << 16) >> 16;
}

function u16(value) {
  return value & 0xffff;
}

function numberOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function makeBase(record, template, room, name, entityId, box) {
  const hp = template ? numberOr(template.hp, 1) : 1;
  return {
    uid: record.uid,
    entityId: record.entityId ?? entityId,
    kind: record.entityId ?? entityId,
    name: record.name || name,
    template: template || null,
    px: numberOr(record.x, 0),
    py: numberOr(record.y, 0),
    vx: 0,
    vy: 0,
    accelX: 0,
    accelY: 0,
    flipX: false,
    state: '',
    subState: 0,
    timer: 0,
    animIndex: 0,
    animKind: 'walk',
    animStep: 0,
    animTimer: 0,
    animDone: false,
    hp,
    maxHp: hp,
    mp: template ? numberOr(template.mp, 0) : 0,
    attack: template ? numberOr(template.attack, 1) : 1,
    defense: template ? numberOr(template.defense, 0) : 0,
    box: { w: box.w, h: box.h },
    contactEnabled: false,
    hidden: false,
    hitFlash: 0,
    invuln: 0,
    dead: false,
    deadTimer: 0,
    roomW: numberOr(room.pixelWidth, 0),
    roomH: numberOr(room.pixelHeight, 0),
    spriteLayer: 18, // Enemy_ResetFromTemplate (src/engine/enemy_common.c:403)
    spawnIndex: numberOr(record.spawnIndex, 0),
    spawnParam0: numberOr(record.spawnParam0, 0),
    spawnParam1: numberOr(record.spawnParam1, 0),
  };
}

function targetRight(e, player) {
  if (!player) return e.flipX;
  // Entity_IsTargetRight (src/engine/entity_common.c:612-625):
  // (s16)entityX - (s16)targetX >= 0 means the target is not to the right.
  return s16(e.px) - s16(player.px) < 0;
}

function targetInRect(player, left, top, width, height) {
  if (!player) return false;
  // Target_IsInRect -> Entity_IsInRect (src/engine/entity_motion.c:305-316)
  // compares wrapped unsigned 16-bit differences against width/height.
  return u16(s16(player.px) - left) <= width
    && u16(s16(player.py) - top) <= height;
}

function clampAxisSpeed(e, axis, accelAxis, limit) {
  if (limit === 0) return;
  const accel = e[accelAxis];
  if (accel >= 0) {
    if (e[axis] > limit) e[axis] = limit;
  } else if (e[axis] < -limit) {
    e[axis] = -limit;
  }
}

function playSound(ctx, id) {
  if (ctx && typeof ctx.playSound === 'function') ctx.playSound(id);
}

function spawnEffect(ctx, spec) {
  if (ctx && typeof ctx.spawnEffect === 'function') ctx.spawnEffect(spec);
}

/*
 * Entity_MoveWithCollision(entity, 0x10000, -0x200000, 0x80000, 10)
 * (zombie_officer.c:143).  The X impulse only runs when velX/accelX is
 * nonzero; Y only when velY/accelY is nonzero (src/engine/entity_motion.c:
 * 901-980).  Without a BG map the wall/floor corrections are the room box.
 */
function moveWithCollision(e) {
  let flags = 0;
  if (e.vx !== 0 || e.accelX !== 0) {
    e.vx += e.accelX;
    clampAxisSpeed(e, 'vx', 'accelX', MOVE_SPEED_LIMIT);
    e.px += e.vx;
    if (e.px < 2) {
      e.px = 2;
      flags |= 2;
    } else if (e.px > e.roomW - 2) {
      e.px = e.roomW - 2;
      flags |= 1;
    }
  }
  if (e.vy !== 0 || e.accelY !== 0) {
    e.vy += e.accelY;
    clampAxisSpeed(e, 'vy', 'accelY', MOVE_SPEED_LIMIT);
    e.py += e.vy;
    if (e.vy < 0 && e.py + MOVE_CEILING_OFFSET < 0) {
      e.py = -MOVE_CEILING_OFFSET;
      flags |= 8;
    }
    if (e.vy > 0 && e.py > e.roomH) {
      e.py = e.roomH;
      e.vy = MOVE_LANDING_VELOCITY;
      flags |= 4;
    }
  }
  return flags;
}

/* Anim_StartIndexed(entity, 0, 0, 1) + Anim_Update, for animation 0. */
function startWalkAnim(e) {
  e.animIndex = 0;
  e.animKind = 'walk';
  e.animStep = 0;
  e.animTimer = 0;
  e.animDone = false;
}

/* Anim_StartIndexed(entity, 1, 0, 0) at zombie_officer.c:159. */
function startAttackAnim(e) {
  e.animIndex = 1;
  e.animKind = 'attack';
  e.animStep = 0;
  e.animTimer = ATTACK_STEP_TICKS;
  e.animDone = false;
}

/*
 * The placeholder walk strip: each step's timer reaches 0 and is held for the
 * update tick, so ZombieOfficer_UpdateWalk sees (animStep, animTimer==0) before
 * the next step starts, like the end of an Anim_Update frame.
 */
function advanceWalkAnim(e) {
  if (e.animTimer > 0) {
    e.animTimer -= 1;
    return;
  }
  e.animStep = (e.animStep + 1) % WALK_STEPS;
  e.animTimer = WALK_STEP_TICKS;
}

/* Attack strip; animDone is raised when the last step's timer expires. */
function advanceAttackAnim(e) {
  if (e.animDone) return;
  if (e.animTimer > 0) {
    e.animTimer -= 1;
    if (e.animTimer === 0 && e.animStep === ATTACK_STEPS - 1) e.animDone = true;
    return;
  }
  if (e.animStep < ATTACK_STEPS - 1) {
    e.animStep += 1;
    e.animTimer = ATTACK_STEP_TICKS;
  } else {
    e.animDone = true;
  }
}

function enterDeath(e) {
  // ZombieOfficer_OnHit (zombie_officer.c:198-207): animation 2, timer 0x28,
  // state ZOMBIE_OFFICER_STATE_DEATH; Enemy_DropRewards sets the defeated flag.
  e.state = 'zombieOfficerDeath';
  e.subState = 0;
  e.timer = DEATH_TIMER;
  e.animIndex = 2;
  e.animKind = 'death';
  e.animDone = false;
  e.contactEnabled = false;
  e.defeated = true;
}

/*
 * The three body pieces at timer == 0x28 (zombie_officer.c:60-83).  Random
 * calls are kept in the original order.  Positions are 16.16 offsets from the
 * body; the host receives pixels.
 */
function spawnOfficerPieces(e, ctx) {
  const rng = ctx && typeof ctx.rng === 'function' ? ctx.rng : () => 0;
  const pieces = [];

  let x = (rng() & 0xfffff) - 0x80000; // 0xFFFFF - 0x80000
  let y = -0x10000 - (rng() & 0xfffff); // -0x10000 - 0xFFFFF
  let vx = e.flipX
    ? -0x8000 - (rng() & 0x7fff)
    : (rng() & 0x7fff) + 0x8000;
  let vy = -(rng() % 0x18000) - 0x18000;
  pieces.push({ x, y, vx, vy, frame: 0x10 });

  x = (rng() & 0xfffff) - 0x80000;
  y = -(rng() % 0x180000);
  vx = e.flipX
    ? -0x8000 - (rng() & 0x7fff)
    : (rng() & 0x7fff) + 0x8000;
  vy = -(rng() % 0x18000) - 0x18000;
  pieces.push({ x, y, vx, vy, frame: 0x11 });

  x = e.flipX ? 0x60000 : -0x60000;
  y = -0xd0000;
  vx = e.flipX
    ? -0x8000 - (rng() & 0x7fff)
    : (rng() & 0x7fff) + 0x8000;
  vy = -0x10000 - (rng() & 0xffff);
  pieces.push({ x, y, vx, vy, frame: 0xf });

  for (const piece of pieces) {
    spawnEffect(ctx, {
      type: 'zombieOfficerPiece',
      px: e.px + piece.x / Q,
      py: e.py + piece.y / Q,
      vx: piece.vx / Q,
      vy: piece.vy / Q,
      gravity: 0x1800 / Q, // ZombieOfficerPiece_Update, zombie_officer.c:231
      frame: piece.frame,
      floorY: e.py, // ext.zombiePiece.floorY = entity->posY.whole
      flipX: e.flipX,
      spriteLayer: e.spriteLayer - 1,
    });
  }
}

/*
 * ZombieOfficer_UpdateWalk (zombie_officer.c:125-144).
 * subState != 0 parks the walk update.  On steps 3/7 with the step timer at 0
 * the officer faces the target and, when it is inside the 100x70 box, switches
 * to ATTACK before moving; otherwise it starts walking at +-0x0A000.  Steps
 * 2/6 zero the horizontal velocity.
 */
function updateWalk(e, ctx) {
  if (e.subState !== 0) return;
  if ((e.animStep === 3 || e.animStep === 7) && e.animTimer === 0) {
    e.flipX = targetRight(e, ctx && ctx.player);
    if (targetInRect(
      ctx && ctx.player,
      s16(e.px + ATTACK_RECT.dx),
      s16(e.py + ATTACK_RECT.dy),
      ATTACK_RECT.w,
      ATTACK_RECT.h,
    )) {
      e.state = 'zombieOfficerAttack';
      e.subState = 0;
      return;
    }
    if (e.flipX) e.vx = WALK_SPEED; // Q16(0.625)
    else e.vx = -WALK_SPEED;
    e.vy = WALK_VY; // Q16(1)
    e.accelY = WALK_ACCEL_Y; // 0x2800
  }
  if ((e.animStep === 2 || e.animStep === 6) && e.animTimer === 0) {
    e.vx = 0;
  }
  moveWithCollision(e);
}

/*
 * ZombieOfficer_UpdateAttack (zombie_officer.c:154-179).  Animation 1 starts
 * on subState 0; at animStep 4 SE_SWING plays; when animDone the officer
 * returns to walk with the hop velocity (+-0x0A000, velY 0x10000, accelY
 * 0x2800).
 */
function updateAttack(e, ctx) {
  switch (e.subState) {
    case 0:
      startAttackAnim(e);
      e.subState += 1;
      break;
    case 1:
      if (e.animStep === 4 && e.animTimer === 0) playSound(ctx, SE_SWING);
      if (e.animDone) {
        startWalkAnim(e);
        e.state = 'zombieOfficerWalk';
        e.subState = 0;
        if (e.flipX) e.vx = WALK_SPEED;
        else e.vx = -WALK_SPEED;
        e.vy = WALK_VY;
        e.accelY = WALK_ACCEL_Y;
      }
      break;
    default:
      break;
  }
}

/* ZOMBIE_OFFICER_STATE_DEATH (zombie_officer.c:59-85). */
function updateDeath(e, ctx) {
  if (e.timer === DEATH_TIMER) spawnOfficerPieces(e, ctx);

  // Enemy_UpdateFragmentDeath (src/engine/enemy_common.c:358-375).
  if ((e.timer & 3) === 0) {
    spawnEffect(ctx, {
      type: 'fragment',
      px: e.px,
      py: e.py - 6, // posY - 0x60000
      spriteLayer: e.spriteLayer - 1,
    });
  }
  const index = e.timer;
  e.hidden = index >= 0 && index < VISIBILITY_PATTERN.length
    ? VISIBILITY_PATTERN[index] === 1
    : false;
  e.timer -= 1;
  if (e.timer <= 0) {
    e.dead = true;
    e.deadTimer = 0;
  }
}

export function createZombieOfficer(record, template, room) {
  const e = makeBase(record, template, room, 'Zombie Officer', 32, OFFICER_BOX);
  e.state = 'zombieOfficerWalk'; // ZOMBIE_OFFICER_STATE_WALK
  e.subState = 0;
  e.timer = 0;
  e.animIndex = 0; // Anim_StartIndexed(entity, 0, 0, 1)
  e.animKind = 'walk';
  e.animStep = 0;
  e.animTimer = 0;
  e.animDone = false;
  e.contactEnabled = true; // Hit_Enable ... ZombieOfficer_DamagePlayerOnContact

  // Entity_SnapToGround (zombie_officer.c:117).  The room floor is the
  // runtime's stand-in for the BG collision map.
  e.py = e.roomH;
  e.homeX = e.px;
  return e;
}

export function tickZombieOfficer(e, ctx) {
  if (!e || e.dead) return;

  if (e.hp <= 0 && e.state !== 'zombieOfficerDeath') {
    enterDeath(e);
    return;
  }

  e.contactEnabled = false;

  if (e.state === 'zombieOfficerAnimOnly') {
    // The C only runs Anim_Update here (zombie_officer.c:86-88).
    return;
  }

  if (e.state === 'zombieOfficerDeath') {
    updateDeath(e, ctx || {});
    return;
  }

  if (e.hitFlash > 0) {
    // Enemy_PreUpdate returns 0 while Enemy_IsStunned
    // (src/engine/entity_common.c:430-435), parking the officer and keeping
    // the body hit box live.  The central dispatcher in enemies.js applies
    // the same gate; this copy keeps direct-tick module tests faithful.
    e.contactEnabled = e.state === 'zombieOfficerWalk'
      || e.state === 'zombieOfficerAttack';
    return;
  }

  if (e.state === 'zombieOfficerWalk') {
    updateWalk(e, ctx || {});
  } else if (e.state === 'zombieOfficerAttack') {
    updateAttack(e, ctx || {});
  }

  // Entity_AnimateWithBoxes runs after the state update
  // (zombie_officer.c:90).  The animation script only changes when one of the
  // helpers above calls Anim_StartIndexed.
  if (e.animKind === 'walk') advanceWalkAnim(e);
  else if (e.animKind === 'attack') advanceAttackAnim(e);

  e.contactEnabled = e.state === 'zombieOfficerWalk'
    || e.state === 'zombieOfficerAttack';
}

export function zombieOfficerBox(e) {
  const half = e.box.w / 2;
  return {
    x1: e.px - half,
    y1: e.py - e.box.h,
    x2: e.px + half,
    y2: e.py,
  };
}

// Exposed only so the test can build the placeholder animation timeline from
// the same values; they are PENDING_ROM, not ROM data.
export const ZOMBIE_OFFICER_TIMING = {
  walkSteps: WALK_STEPS,
  walkStepTicks: WALK_STEP_TICKS,
  attackSteps: ATTACK_STEPS,
  attackStepTicks: ATTACK_STEP_TICKS,
  deathTimer: DEATH_TIMER,
  moveWallOffset: MOVE_WALL_OFFSET,
};
