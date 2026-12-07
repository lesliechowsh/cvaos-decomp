/*
 * Merman (enemy template id 3), ported from:
 *   src/enemy/merman.c
 *
 * Scope of this port:
 *   EnemyMermanCreate                 (merman.c:146-199)
 *   EnemyMermanUpdate                 (merman.c:69-143)
 *     MERMAN_STATE_MOVE               Merman_UpdateMove (212-444)
 *       subStates 0/1/2/3/4/5/6/9/10  submerged, rise, choose, wait, swim,
 *                                     leap, walk, fall back, jump out
 *     MERMAN_STATE_ATTACK             Merman_UpdateAttack (483-509)
 *     MERMAN_STATE_DEATH              fall + fragment death (94-108)
 *     MERMAN_STATE_SPAWNER            hidden child emitter (109-138)
 *   Merman_SpawnShot                  (541-567)
 *   MermanShot hit box/flight/burst   (574-659)
 *   body contact flag                 (162, 680-683)
 *
 * Coordinates follow game/js/port/enemies.js: px is the body centre, py the
 * feet, +y down, and positions are room pixels.  The original stores positions
 * as BG1-local 16.16 values and adds the BG scroll; this port carries room
 * pixels directly, so ROOM_Y(e) is e.py.  The spawner's child is stored at
 * ((rng & 0xFF) + 144) - bgX (merman.c:121), which is room X 144..399 after
 * GetEntityRoomXPositionInteger adds bgX back (bg_and_collision.c:1388-1391);
 * the child's Y is homeY + 32.  Every fixed-point constant is quoted in place.
 *
 * PENDING_ROM
 *   MERMAN_BOX {w:16,h:32}
 *     Body box taken from the sprite frames; the C reads it through the
 *     animation boxes (Entity_EnableBoxes, merman.c:162).  No numeric size is
 *     present in the source.
 *   MERMAN_ATTACK_STEPS = 6, MERMAN_ATTACK_STEP_TICKS = 8
 *     Animation 3 has no frame lengths in the C.  The attack only names
 *     animStep > 3 for the shot (merman.c:492) and animDone (merman.c:500);
 *     these constants stand in for the sprite sheet's timing.
 *   MERMAN_DEATH_TIMER = 40 is the real C value (merman.c:528).
 *   Shot offscreen deletion: MermanShot_Update uses EntityIsOutsideScreen(
 *     entity, 1) (merman.c:596).  The engine's generic projectile store only
 *     counts down ttl, so the shot spec also carries offscreenMargin:1 and a
 *     derived 136-tick crossing cap ((240 + 16 + 16) px / 2 px per frame).
 *     The offscreen test is the C rule; the cap is integration plumbing.
 *
 * ENVIRONMENT (not a behaviour choice): the JS runtime carries no BG tilemap,
 * so Tile_Classify class-3 flags (water) and Collision_FindWaterSurfaceOffset
 * are unavailable.  For spawner-born Mermen the water line is known from
 * C's ext.merman.homeY (the spawner's Y, merman.c:121-122, 171-172, 135-136),
 * so class 3 at the feet (0x40) and 32 px above the feet (0x80) is mapped to
 * that line; no flag is produced when homeY is unknown.  Walls/floor are the
 * room box, as in the other JS ports.  Splash effects are emitted with the C
 * base coordinates and a null surface offset, because the offset lookup needs
 * the missing map.
 *
 * The C calls Enemy_IsStunned() at merman.c:85; its decompiled body
 * (src/engine/enemy_common.c:276-294) parks the update while hitFlashTimer is
 * nonzero.  The host dispatcher owns the hitFlash countdown.
 */

const Q = 65536;

// States of Merman (entity->state), merman.c:39-46.
const STATE_MOVE = 'mermanMove';
const STATE_ATTACK = 'mermanAttack';
const STATE_DEATH = 'mermanDeath';
const STATE_SPAWNER = 'mermanSpawner';
const STATE_ANIM_ONLY = 'mermanAnimOnly';

// entity->subState of Merman_UpdateMove, merman.c:48-59.
const SUBMERGED = 0;
const RISE = 1;
const CHOOSE = 2;
const WAIT = 3;
const SWIM = 4;
const LEAP = 5;
const WALK = 6;
const FALL_BACK = 9;
const JUMP_OUT = 10;

const MERMAN_BOX = { w: 16, h: 32 }; // PENDING_ROM (sprite frames)
const ATTACK_STEPS = 6; // PENDING_ROM
const ATTACK_STEP_TICKS = 8; // PENDING_ROM
const DEATH_TIMER = 40; // merman.c:528

// 16.16 speeds/accelerations used by Merman_UpdateMove and its create.
const HALF = 0x8000 / Q; // Q16(0.5)
const QUARTER = 0x4000 / Q; // Q16(0.25)
const TWO = 0x20000 / Q; // Q16(2)
const THREE = 0x30000 / Q; // Q16(3)
const FOUR = 0x40000 / Q; // Q16(4)
const LEAP_VY = -0x54000 / Q; // -Q16(5.25)
const GRAVITY_0x1800 = 0x1800 / Q; // 0x1800
const GRAVITY_0x2800 = 0x2800 / Q; // 0x2800
const DEATH_ACCEL_Y = 0x2000 / Q; // Q16(0.125)
const MOVE_LANDING_VELOCITY = 0x20000 / Q; // landingVelocity 0x20000
const MOVE_CEILING_OFFSET = -0x200000 / Q; // -0x200000 (-32 px)
const MOVE_SPEED_LIMIT = 0x80000 / Q; // 0x80000

// sOffscreenMargins (src/data/entity_screen.c:14-17) is a byte table copied
// into s16[7][2]; the seven pairs are:
const OFFSCREEN_MARGINS = [
  [8, 8],
  [16, 16],
  [24, 24],
  [32, 32],
  [48, 48],
  [240, 48],
  [64, 64],
];

// EntityIsOutsideScreen(entity, 1) deletes the shot; 240/160 screen plus the
// 16 px margin on each side at 0x20000 (2 px/frame).
const SHOT_CROSSING_TICKS = Math.ceil((240 + 16 + 16) / 2); // 136

const SHOT_BOX = { x1: -8, y1: -4, x2: 8, y2: 4 }; // HITBOX(-8, -4, 16, 8)
const SHOT_BURST_TIMER = 0x28; // merman.c:646, 657

// sEntityVisibilityPattern (src/data/entity_screen.c:8-12), used by
// Enemy_UpdateFragmentDeath.
const VISIBILITY_PATTERN = [
  0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0,
  1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, 0, 1, 0, 0, 0, 1,
];

function s16(value) {
  return (value << 16) >> 16;
}

function s8(value) {
  return (value << 24) >> 24;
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
    animKind: 'move',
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
    spriteLayer: 18, // Enemy_ResetFromTemplate
    spawnIndex: numberOr(record.spawnIndex, 0),
    spawnParam0: numberOr(record.spawnParam0, 0),
    spawnParam1: numberOr(record.spawnParam1, 0),
  };
}

function targetRight(e, player) {
  if (!player) return e.flipX;
  // Entity_IsTargetRight (src/engine/entity_common.c:612-625).
  return s16(e.px) - s16(player.px) < 0;
}

function targetPixelX(e, player) {
  // Target_GetPixelX falls back to the entity itself without a target
  // (src/engine/entity_common.c:517-533).
  return player ? player.px : e.px;
}

function roomY(e) {
  // ROOM_Y(entity, camera) (merman.c:206) is already a room coordinate here.
  return s16(e.py);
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

function isOutsideScreen(e, marginIndex, ctx) {
  const margin = OFFSCREEN_MARGINS[marginIndex] || OFFSCREEN_MARGINS[0];
  const cameraX = ctx && Number.isFinite(Number(ctx.cameraPx))
    ? Number(ctx.cameraPx) : 0;
  const localX = s16(e.px) - s16(cameraX);
  if (localX < -margin[0] || localX > margin[0] + 240) return true;
  if (ctx && ctx.cameraPy !== undefined && Number.isFinite(Number(ctx.cameraPy))) {
    const localY = s16(e.py) - s16(ctx.cameraPy);
    if (localY < -margin[1] || localY > margin[1] + 160) return true;
  } else if (s16(e.py) < -margin[1] || s16(e.py) > e.roomH + margin[1]) {
    // No vertical camera in ctx; fall back to the room box.
    return true;
  }
  return false;
}

function isOutsideRoom(e) {
  // Entity_IsOutsideRoomMap collapses to the room rectangle in this runtime.
  return e.px < 0 || e.px > e.roomW || e.py < 0 || e.py > e.roomH;
}

/*
 * EntityAccelerateAndMove(entity, 0x80000) (src/engine/entity_common.c:942-951):
 * accelerate both axes, clamp to the speed limit, then integrate.
 */
function accelerateAndMove(e, limit) {
  e.vx += e.accelX;
  clampAxisSpeed(e, 'vx', 'accelX', limit);
  e.vy += e.accelY;
  clampAxisSpeed(e, 'vy', 'accelY', limit);
  e.px += e.vx;
  e.py += e.vy;
}

/* EntityMove(entity): no acceleration (src/engine/entity_common.c:917-924). */
function moveEntity(e) {
  e.px += e.vx;
  e.py += e.vy;
}

/* EntityDampVelocityY(entity, 16), fixed-point truncation included. */
function dampVelocityY(e, factor) {
  e.vy = Math.trunc((e.vy * Q) * (factor - 1) / factor) / Q;
}

/*
 * Tile class 3 from the only water line available in the C data: a
 * spawner-born Merman's homeY.  Returns the 0x80 / 0x40 bits of
 * Entity_MoveWithOptionalCeilingCollision (entity_motion.c:1105-1164).
 */
function waterFlags(e, ceilingOffset) {
  let flags = 0;
  if (e.waterSurfaceY !== null && e.waterSurfaceY !== undefined) {
    if (e.py + ceilingOffset >= e.waterSurfaceY) flags |= 0x80;
    if (e.py >= e.waterSurfaceY) flags |= 0x40;
  }
  return flags;
}

/*
 * Entity_MoveWithOptionalCeilingCollision(entity, landingVelocity,
 * 0x-200000, checkCeiling) (entity_motion.c:1106-1164).  Walls and floor are
 * the room box; class-3 water comes from waterFlags.
 */
function moveOptionalCeiling(e, landingVelocity, ceilingOffset, checkCeiling) {
  let flags = 0;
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

  e.vy += e.accelY;
  clampAxisSpeed(e, 'vy', 'accelY', MOVE_SPEED_LIMIT);
  e.py += e.vy;
  if (e.vy <= 0 && checkCeiling) {
    if (e.py + ceilingOffset < 0) {
      e.py = -ceilingOffset;
      flags |= 8;
    }
  }
  if (e.vy >= 0 && e.py > e.roomH) {
    e.py = e.roomH;
    e.vy = landingVelocity;
    flags |= 4;
  }
  return flags | waterFlags(e, ceilingOffset);
}

/*
 * Entity_MoveAndProbePointCollision(entity, 0x2800, -0x200000, 0)
 * (entity_motion.c:1170-1215; called at merman.c:402): move and report
 * flags, no landing-velocity write.
 */
function moveAndProbe(e, ceilingOffset, checkCeiling) {
  let flags = 0;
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

  e.vy += e.accelY;
  clampAxisSpeed(e, 'vy', 'accelY', MOVE_SPEED_LIMIT);
  e.py += e.vy;
  if (checkCeiling && e.py + ceilingOffset < 0) flags |= 8;
  if (e.py > e.roomH) {
    e.py = e.roomH;
    flags |= 4;
  }
  return flags | waterFlags(e, ceilingOffset);
}

/* x clamp of MERMAN_MOVE_SWIM when spawnParam0 == 1 (merman.c:316-322). */
function clampSwimX(e) {
  if (e.spawnParam0 !== 1) return;
  const roomX = s16(e.px);
  if (roomX < 136) e.px = 136;
  else if (roomX > 408) e.px = 408;
}

function spawnSplash(ctx, e, py) {
  spawnEffect(ctx, {
    type: 'waterSplash',
    px: e.px,
    py,
    spriteLayer: e.spriteLayer - 1,
    surfaceOffset: null, // Collision_FindWaterSurfaceOffset needs the BG map
  });
}

/*
 * WAIT falls through to SWIM in the C switch (merman.c:311-323).  The choose
 * branch also uses `continue`, which performs the same WAIT+SWIM work in the
 * same tick, so this helper is shared.
 */
function waitAndSwim(e) {
  if (e.timer++ > 31) e.subState = CHOOSE;
  moveEntity(e);
  clampSwimX(e);
}

function startAttack(e) {
  e.animIndex = 3; // Anim_StartIndexed(entity, 3, 0, 0)
  e.animKind = 'attack';
  e.animStep = 0;
  e.animTimer = ATTACK_STEP_TICKS;
  e.animDone = false;
}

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

/* RestartJump (merman.c:447-462), used when spawnParam0 == 0. */
function restartJump(e, ctx) {
  e.state = STATE_MOVE;
  e.subState = JUMP_OUT;
  e.accelX = 0;
  e.vy = FOUR; // Q16(4)
  e.accelY = GRAVITY_0x1800;
  e.leapSplashed = 0;
  e.swimMode = 0;
  e.landSplashed = 0;
  e.animIndex = 2;
  e.animKind = 'move';
  e.flipX = targetRight(e, ctx && ctx.player);
  e.vx = e.flipX ? HALF : -HALF;
  e.timer = 0;
}

/* RestartSwim (merman.c:463-478), used when spawnParam0 != 0. */
function restartSwim(e, ctx) {
  e.state = STATE_MOVE;
  e.subState = WALK;
  e.accelX = 0;
  e.vy = TWO; // Q16(2)
  e.accelY = GRAVITY_0x1800;
  e.leapSplashed = 0;
  e.swimMode = 0;
  e.landSplashed = 0;
  e.animIndex = 2;
  e.animKind = 'move';
  e.flipX = targetRight(e, ctx && ctx.player);
  e.vx = e.flipX ? HALF : -HALF;
  e.timer = 0;
}

/*
 * Merman_SpawnShot (merman.c:541-567).  5 px in front of the body and 24 px
 * above it, 0x20000 (2 px/tick) in the facing direction.  Hit box is the C
 * HITBOX(-8,-4,16,8); contact applies (attack, attributes 2, reaction 1) and
 * wanted flags per merman.c:634-648.
 */
function spawnShot(e, ctx) {
  if (!ctx || typeof ctx.spawnProjectile !== 'function') return;
  const px = e.flipX ? Math.trunc(e.px) + 5 : Math.trunc(e.px) - 5;
  const py = Math.trunc(e.py) - 24;
  const vx = e.flipX ? TWO : -TWO; // +-Q16(2)
  ctx.spawnProjectile({
    type: 'mermanShot',
    px,
    py,
    vx,
    vy: 0,
    gravity: 0,
    damage: e.attack, // projectile->attack = parent->attack
    attributes: 2, // merman.c:639
    reaction: 1, // merman.c:641
    box: { ...SHOT_BOX },
    ownerUid: e.uid,
    flipX: e.flipX,
    animIndex: 6, // MermanShot_LoadGraphics, merman.c:624
    spriteLayer: e.spriteLayer + 1,
    scrollWithBg: true,
    spawnIndex: e.spawnIndex,
    // MermanShot_Update: deleted when outside the 240x160 screen with
    // sOffscreenMargins[1] (16/16); the cap is only a host safety net.
    offscreenMargin: 1,
    ttl: SHOT_CROSSING_TICKS,
    // MermanShot_DamagePlayerOnContact / MermanShot_OnHit: BURST with 0x28,
    // then two random effects of 0xA0000 x 0x40000 and delete (merman.c:603-607).
    burst: {
      timer: SHOT_BURST_TIMER,
      effects: 2,
      width: 0xA0000 / Q,
      height: 0x40000 / Q,
    },
  });
}

/*
 * Merman_UpdateMove (merman.c:212-444).
 */
function updateMove(e, ctx) {
  const rng = ctx && typeof ctx.rng === 'function' ? ctx.rng : () => 0;

  switch (e.subState) {
    case SUBMERGED:
      // if (entity->timer++ > 59) (merman.c:222)
      if (e.timer++ > 59) {
        e.timer = 0;
        e.subState = RISE;
        e.vx = 0;
        e.vy = -HALF; // -Q16(0.5)
        e.accelX = 0;
        e.accelY = 0;
      }
      break;

    case RISE:
      e.py += e.vy; // EntityMoveY(entity), merman.c:233
      if (roomY(e) < e.homeY) dampVelocityY(e, 16); // merman.c:234
      accelerateAndMove(e, MOVE_SPEED_LIMIT); // merman.c:235
      // if (entity->velY.whole > -Q16(0.25)) (merman.c:236)
      if (e.vy > -QUARTER) e.subState = CHOOSE;
      if (rng() & 1) {
        e.swimMode = 0;
        e.animIndex = 4;
      } else {
        e.swimMode = 1;
        e.animIndex = 5;
        e.flipX = targetRight(e, ctx.player);
      }
      break;

    case CHOOSE: {
      // s32 random = RandomNumberGenerator() & 3 (merman.c:251)
      const random = rng() & 3;
      if (random) {
        if (e.swimMode === 0) {
          e.accelY = 0;
          if (roomY(e) < e.homeY - 24) e.vy = HALF;
          else if (roomY(e) <= e.homeY + 8 && (rng() & 1)) e.vy = HALF;
          else e.vy = -HALF;
          e.accelX = 0;
          if (rng() & 1) e.vx = HALF;
          else e.vx = -HALF;
        } else {
          e.flipX = targetRight(e, ctx.player);
          e.vx = 0;
          e.accelX = 0;
          e.accelY = 0;
          if (roomY(e) < e.homeY - 24) e.vy = HALF;
          else if (roomY(e) <= e.homeY + 8 && (rng() & 1)) e.vy = HALF;
          else e.vy = -HALF;
        }
        e.subState = WAIT;
        e.timer = 0;
        waitAndSwim(e); // C `continue` re-enters at MERMAN_MOVE_WAIT
      } else {
        // distance = |Target_GetPixelX(entity) - posX| (merman.c:284-286)
        const distance = Math.abs(s16(targetPixelX(e, ctx.player)) - s16(e.px));
        if (distance <= 32) {
          e.vy = HALF;
          if (rng() & 1) e.vx = HALF;
          else e.vx = -HALF;
          e.accelX = 0;
          e.accelY = 0;
          e.timer = 0;
          e.subState = SWIM;
        } else {
          e.vx = random;
          e.accelX = random;
          e.vy = LEAP_VY; // -Q16(5.25)
          e.accelY = GRAVITY_0x2800; // 0x2800
          e.subState = LEAP;
          e.animIndex = 0;
          e.leapSplashed = random;
          e.swimMode = random;
          e.landSplashed = random;
        }
      }
      break;
    }

    case WAIT:
      waitAndSwim(e);
      break;

    case SWIM:
      moveEntity(e);
      clampSwimX(e);
      break;

    case LEAP: {
      const flags = moveOptionalCeiling(e, MOVE_LANDING_VELOCITY, MOVE_CEILING_OFFSET, 1);
      if (e.vy < 0 && e.leapSplashed === 0 && roomY(e) < e.homeY && !(flags & 0x80)) {
        e.leapSplashed = 1;
        spawnSplash(ctx, e, e.py - 32); // posY - 0x200000 (+ water offset)
      }
      if (e.vy > 0 && e.landSplashed === 0 && (flags & 0x40)) {
        e.landSplashed = 1;
        spawnSplash(ctx, e, e.py - 7); // posY - 0x70000 (+ water offset)
        e.subState = FALL_BACK;
      }
      if (flags & 4) {
        e.subState = WALK;
        e.accelX = 0;
        e.vy = TWO; // Q16(2)
        e.accelY = GRAVITY_0x1800; // 0x1800
        e.leapSplashed = 0;
        e.swimMode = 0;
        e.landSplashed = 0;
        e.walkCount = 0;
        e.animIndex = 2;
        e.flipX = targetRight(e, ctx.player);
        e.vx = e.flipX ? HALF : -HALF;
        e.timer = 0;
      }
      break;
    }

    case WALK: {
      const flags = moveOptionalCeiling(e, MOVE_LANDING_VELOCITY, MOVE_CEILING_OFFSET, 0);
      if ((flags & 0x44) === 0x40 && e.landSplashed === 0) {
        e.landSplashed = 1;
        spawnSplash(ctx, e, e.py - 7);
        e.subState = FALL_BACK;
      } else if (!(flags & 4)) {
        e.subState = FALL_BACK;
      } else if (e.timer++ > 59) {
        e.timer = 0;
        e.walkCount = s8(e.walkCount + 1);
        if (e.walkCount > 8) {
          e.vx = 0;
          e.accelX = 0;
          e.vy = -THREE; // -Q16(3)
          e.accelY = GRAVITY_0x1800;
          e.subState = FALL_BACK;
          e.animIndex = 0;
          e.leapSplashed = 0;
          e.landSplashed = 0;
        } else if (rng() & 3) {
          e.flipX = targetRight(e, ctx.player);
          e.vx = e.flipX ? HALF : -HALF;
        } else {
          e.state = STATE_ATTACK;
          e.subState = 0;
        }
      }
      break;
    }

    case FALL_BACK: {
      const flags = moveAndProbe(e, MOVE_CEILING_OFFSET, 0);
      if (e.vy > 0 && e.landSplashed === 0 && (flags & 0x40)) {
        e.landSplashed = 1;
        spawnSplash(ctx, e, e.py - 7);
      }
      break;
    }

    case JUMP_OUT: {
      const flags = moveOptionalCeiling(e, MOVE_LANDING_VELOCITY, MOVE_CEILING_OFFSET, 0);
      if ((flags & 0x44) === 0x40 && e.landSplashed === 0) {
        e.landSplashed = 1;
        spawnSplash(ctx, e, e.py - 7);
      }
      if (e.timer++ > 59) {
        e.timer = 0;
        if (!(flags & 4)) break;
        if (rng() & 3) {
          e.flipX = targetRight(e, ctx.player);
          e.vx = e.flipX ? HALF : -HALF;
        } else {
          e.state = STATE_ATTACK;
          e.subState = 0;
        }
      }
      if (flags & 4) e.landSplashed = 0;
      break;
    }

    default:
      break;
  }
}

/* Merman_UpdateAttack (merman.c:483-509). */
function updateAttack(e, ctx) {
  switch (e.subState) {
    case 0:
      startAttack(e);
      e.subState += 1;
      break;
    case 1:
      // if (entity->animStep > 3) (merman.c:492)
      if (e.animStep > 3) {
        playSound(ctx, 0x7a);
        spawnShot(e, ctx || {});
        e.subState += 1;
      }
      break;
    case 2:
      if (e.animDone) {
        if (e.spawnParam0 === 0) restartJump(e, ctx || {});
        else restartSwim(e, ctx || {});
      }
      break;
    default:
      break;
  }
  if (e.state === STATE_ATTACK && e.animKind === 'attack') advanceAttackAnim(e);
}

/*
 * MERMAN_STATE_SPAWNER (merman.c:109-138).  1-in-8 frames, at most three live
 * children, and only spawnParam0 == 1 produces a child.  The child is placed
 * 144..399 px across the visible screen (C: screen-local x minus camera x).
 */
function updateSpawner(e, ctx) {
  const rng = ctx && typeof ctx.rng === 'function' ? ctx.rng : () => 0;
  const zero = rng() & 7;
  if (zero !== 0) return;
  if (e.childCount > 2) return;
  const mode = e.spawnParam0;
  if (mode !== 1) return;

  e.childCount += 1;
  // merman.c:121 stores posX = ((rng & 0xFF) + 144) - bgX; a scrollWithBg
  // entity's room position is bgX + posX (bg_and_collision.c:1388-1391), so
  // the child lands at a fixed 144..399 room pixels regardless of camera.
  const childPx = 144 + (rng() & 0xff); // ((rng & 0xFF) + 144) - bgX + bgX
  const childPy = e.homeY + 32; // ((homeY + 32) - camY)
  const childUid = ctx && typeof ctx.nextUid === 'function'
    ? ctx.nextUid()
    : `${e.uid}:${e.childCount}`;
  const child = createMerman({
    uid: childUid,
    entityId: e.entityId,
    name: 'Merman',
    x: childPx,
    y: childPy,
    spawnIndex: zero,
    spawnParam0: mode,
    spawnParam1: zero, // zero == 0 after the early return
  }, e.template, { pixelWidth: e.roomW, pixelHeight: e.roomH });
  if (!child) return;

  child.spawner = e;
  child.homeX = e.homeX;
  child.homeY = e.homeY;
  child.waterSurfaceY = e.homeY; // spawner's Y is the known water line
  e.timer = 60; // merman.c:133

  if (ctx && typeof ctx.spawnEnemy === 'function') ctx.spawnEnemy(child);
  else {
    if (!Array.isArray(e.children)) e.children = [];
    e.children.push(child);
  }
}

function enterDeath(e) {
  // Merman_OnHit (merman.c:522-534): animation 1, timer 40, zero horizontal
  // motion, accelY Q16(0.125), state MERMAN_STATE_DEATH.
  e.state = STATE_DEATH;
  e.timer = DEATH_TIMER;
  e.vx = 0;
  e.accelX = 0;
  e.vy = 0;
  e.accelY = DEATH_ACCEL_Y;
  e.animIndex = 1;
  e.animKind = 'death';
  e.animDone = false;
  e.contactEnabled = false;
  e.defeated = true;
}

function updateFragmentDeath(e, ctx) {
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
    if (e.spawner) {
      e.spawner.childCount = Math.max(0, e.spawner.childCount - 1);
    }
  }
}

/* MERMAN_STATE_DEATH (merman.c:94-108). */
function updateDeath(e, ctx) {
  moveOptionalCeiling(e, MOVE_LANDING_VELOCITY, MOVE_CEILING_OFFSET, 0);
  updateFragmentDeath(e, ctx);
}

/*
 * EnemyMermanCreate sets the initial facing with Entity_IsTargetRight, which
 * needs the player; create() does not receive ctx, so the placed-water mode
 * resolves the same call on its first tick before any movement.
 */
function resolvePendingFacing(e, ctx) {
  if (!e.facingPending) return;
  e.facingPending = false;
  const right = targetRight(e, ctx && ctx.player);
  e.flipX = right;
  if (e.state === STATE_MOVE && e.subState === JUMP_OUT) {
    e.vx = right ? HALF : -HALF;
  }
}

export function createMerman(record, template, room) {
  const e = makeBase(record, template, room, 'Merman', 3, MERMAN_BOX);
  e.state = STATE_MOVE; // MERMAN_STATE_MOVE
  e.subState = SUBMERGED; // zero-initialised subState
  e.timer = 0;
  e.animIndex = 4; // Anim_StartIndexed(entity, 4, 0, 1)
  e.animKind = 'move';
  e.animStep = 0;
  e.animTimer = 0;
  e.animDone = false;
  e.homeX = 0; // ext.merman is zero-initialised in the C
  e.homeY = 0;
  e.waterSurfaceY = null;
  e.swimMode = 0;
  e.leapSplashed = 0;
  e.landSplashed = 0;
  e.walkCount = 0;
  e.unusedMode = 0;
  e.spawner = null;
  e.childCount = 0;

  const mode = e.spawnParam1;
  if (mode !== 0) {
    // Hidden spawner controller (merman.c:164-173).
    e.state = STATE_SPAWNER;
    e.hidden = true;
    e.contactEnabled = false;
    e.hitNoDamage = true; // HIT_NO_DAMAGE
    e.hitNoAttack = true; // HIT_NO_ATTACK
    e.homeX = e.px; // posX + background scroll -> room pixels
    e.homeY = e.py;
    return e;
  }

  e.state = STATE_MOVE;
  e.timer = 60; // merman.c:177
  e.contactEnabled = true; // Entity_EnableBoxes(entity, ...), merman.c:162

  if (e.spawnParam0 === 0) {
    // Placed Merman (merman.c:178-196).
    e.py = e.roomH; // Entity_SnapToGround, room-floor stand-in
    e.subState = JUMP_OUT;
    e.accelX = 0;
    e.vy = TWO; // Q16(2)
    e.accelY = GRAVITY_0x1800; // 0x1800
    e.leapSplashed = 0;
    e.swimMode = 0;
    e.landSplashed = 0;
    e.walkCount = 0;
    e.animIndex = 2; // Anim_StartIndexed(entity, 2, 0, 1)
    e.flipX = false;
    e.vx = -HALF; // flipX false -> -Q16(0.5)
    e.facingPending = true;
    e.timer = 0;
    e.unusedMode = 1;
  } else {
    e.unusedMode = 0;
    e.facingPending = false;
  }
  return e;
}

export function tickMerman(e, ctx) {
  if (!e || e.dead) return;
  const c = ctx || {};

  if (e.hp <= 0 && e.state !== STATE_DEATH) {
    enterDeath(e);
    return;
  }
  if (e.state === STATE_ANIM_ONLY) return;

  if (e.state !== STATE_SPAWNER) {
    resolvePendingFacing(e, c);
    // merman.c:73-83
    e.hidden = isOutsideScreen(e, 4, c);
    if (isOutsideRoom(e)) {
      e.state = STATE_DEATH;
      e.timer = 1;
    }
  }

  if (e.hitFlash > 0 && e.hp > 0) {
    // Enemy_IsStunned (src/engine/enemy_common.c:276-294): hit check, no AI.
    e.contactEnabled = e.state !== STATE_DEATH
      && e.state !== STATE_SPAWNER
      && e.state !== STATE_ANIM_ONLY;
    return;
  }

  e.contactEnabled = false;
  switch (e.state) {
    case STATE_MOVE:
      updateMove(e, c);
      break;
    case STATE_ATTACK:
      updateAttack(e, c);
      break;
    case STATE_DEATH:
      updateDeath(e, c);
      return;
    case STATE_SPAWNER:
      updateSpawner(e, c);
      return;
    default:
      return;
  }

  if (e.state !== STATE_DEATH && e.state !== STATE_SPAWNER) {
    e.contactEnabled = true; // Enemy_CheckHitPlayer, merman.c:142
  }
}

export function mermanBox(e) {
  const half = e.box.w / 2;
  return {
    x1: e.px - half,
    y1: e.py - e.box.h,
    x2: e.px + half,
    y2: e.py,
  };
}

// Exposed only so the test can build the placeholder attack timeline and the
// C-derived substate identifiers from the same values.
export const MERMAN_TIMING = {
  attackSteps: ATTACK_STEPS,
  attackStepTicks: ATTACK_STEP_TICKS,
  deathTimer: DEATH_TIMER,
  shotBurstTimer: SHOT_BURST_TIMER,
  shotCrossingTicks: SHOT_CROSSING_TICKS,
  subStates: {
    submerged: SUBMERGED,
    rise: RISE,
    choose: CHOOSE,
    wait: WAIT,
    swim: SWIM,
    leap: LEAP,
    walk: WALK,
    fallBack: FALL_BACK,
    jumpOut: JUMP_OUT,
  },
};
