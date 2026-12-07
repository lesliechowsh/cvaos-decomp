/*
 * Winged Skeleton (enemy template id 20).
 *
 * Ported from src/enemy/winged_skeleton.c:
 *   EnemyWingedSkeletonCreate       (lines 174-198)
 *   EnemyWingedSkeletonUpdate       (lines 85-172)
 *   WingedSkeleton_UpdateFly        (lines 318-386)
 *   WingedSkeleton_UpdateAttack     (lines 395-453)
 *   WingedSkeleton_OnHit            (lines 460-480, HP <= 0 transition only)
 *   WingedSkeleton_ThrowShot        (lines 489-519)
 *   WingedSkeletonShot_Update       (lines 529-581, descriptor only)
 *   WingedSkeleton_SpawnDeathPieces (lines 587-609, visual effects)
 *   spawner branch                  (lines 130-165)
 *
 * Scope: the full flight / attack / death / spawner state machine, the shot's
 * spawn parameters, and the spawner's child placement.  The shot and death
 * pieces are emitted through the caller's spawnProjectile / spawnEffect hooks;
 * their per-frame update lives outside this module (the JS runtime owns the
 * projectile update loop, see game/js/engine.js).
 *
 * Coordinate convention follows game/js/port/enemies.js: px/py are the
 * entity anchor in room pixels, +y is down, the origin is the room's
 * top-left corner.  The ROM works in screen pixels plus bg->xPos/yPos; the
 * caller's camera offset is added/subtracted where the C reads bgInfo[1].
 *
 * PENDING_ROM
 * -----------
 * 1. Animation step lengths.  The C names animation scripts 0-8
 *    (Anim_StartIndexed calls at lines 177, 209, 214, 330, 342, 356, 364,
 *    403, 409, 417, 431, 447, 647) and gates actions on `animStep > 2`
 *    (lines 422, 435) and `animDone` (lines 340, 414, 445), but the per-step
 *    frame counts live in the ROM sprite sheet (sWingedSkeletonSpriteSheet,
 *    data_118B48.s:4580) and are not exported to this repository.  This port
 *    substitutes ANIM_STEP_FRAMES = 8 for each sprite-sheet AnimScript step
 *    duration and the minimum step count that can express the C gates
 *    (4 steps; 5 for scripts 6 and 7 which need animStep > 2).  These numbers
 *    replace sprite-sheet data, not any numeric constant in the C file.
 * 2. Hit box size.  Hit_Enable(entity, 8, ...) at line 182 takes its boxes
 *    from the sprite animation frames; BOX below is a stand-in for that
 *    missing frame data (compare BOX in game/js/port/enemies.js).
 *
 * LIMITATIONS (runtime data the repository does not carry; not ROM-value
 * placeholders, but the caller should know about them)
 * - Spawner y placement reads bgInfo[1].yVel (lines 143-152).  The JS enemy
 *   ctx carries cameraPx only; ctx.cameraPy / ctx.bgYVelocity are accepted
 *   when the caller has them and default to 0 (see updateSpawner).
 * - TRACK0/1/2 probe Tile_Classify at the wall ahead (lines 229/235/252/258/
 *   275/281).  The BG collision map is absent; ctx.tileClassify may be
 *   supplied, otherwise the room border is used as the wall (see
 *   classifyTile).
 * - Enemy_IsStunned (lines 103-108) has no counterpart: the JS runtime owns
 *   hit flash / invulnerability, and the caller's tick wrapper applies it.
 */

const Q = 65536;

// PENDING_ROM: see note 1 above.
const ANIM_STEP_FRAMES = 8;
const ANIM_STEPS = [4, 4, 4, 4, 4, 4, 5, 5, 4];

// PENDING_ROM: see note 2 above.  Sprite-frame hit box, not present in the C.
const BOX = { w: 16, h: 24 };

// sEntityVisibilityPattern, src/data/entity_screen.c (1 = hidden).
const VISIBILITY = [
  0, 1, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0,
  1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, 0, 1, 0, 0, 0, 1,
];

/* Main states, wingsed_skeleton.c:42-48 (entity->state). */
const STATE_FLY = 'fly'; // WINGED_SKELETON_STATE_FLY = 0
const STATE_ATTACK = 'attack'; // WINGED_SKELETON_STATE_ATTACK = 1
const STATE_DEATH = 'death'; // WINGED_SKELETON_STATE_DEATH = 2
const STATE_SPAWNER = 'spawner'; // WINGED_SKELETON_STATE_SPAWNER = 3
const STATE_ANIM_ONLY = 'animOnly'; // WINGED_SKELETON_STATE_ANIM_ONLY = 4

/* entity->subState of WingedSkeleton_UpdateFly, lines 51-57. */
const FLY_APPROACH = 0;
const FLY_TURN_START = 1;
const FLY_TURN = 2;
const FLY_TRACK = 3;
const FLY_LEAVE = 4;

/* entity->subState of WingedSkeleton_UpdateAttack, lines 60-68. */
const ATTACK_CHOOSE = 0;
const ATTACK_RAISE = 1;
const ATTACK_THROW = 2;
const ATTACK_END = 3;
const ATTACK_THROW_2_START = 10;
const ATTACK_THROW_2 = 11;
const ATTACK_THROW_2_END = 12;

const s16 = (value) => ((Math.trunc(value) & 0xffff) ^ 0x8000) - 0x8000;
const s8 = (value) => ((Math.trunc(value) & 0xff) ^ 0x80) - 0x80;

function animStart(e, script, loop) {
  // Anim_StartIndexed (src/engine/math_anim.c:909): resets step/timer/done.
  e.animScript = script;
  e.animStep = 0;
  e.animTimer = 0;
  e.animDone = false;
  e.animLoop = loop;
}

function animUpdate(e) {
  // Anim_StepList (src/engine/math_anim.c:449): count animTimer up to the
  // step duration, then advance; a loop wraps and a one-shot stops on its
  // last step.  animDone is set when the script reaches its end.
  if (e.animScript < 0) return;
  const steps = ANIM_STEPS[e.animScript] || 0;
  if (steps <= 0) return;
  if (e.animDone && !e.animLoop) return; // ANIM_FLAG_FINISHED
  e.animTimer += 1;
  if (e.animTimer < ANIM_STEP_FRAMES) return;
  e.animTimer = 0;
  e.animStep += 1;
  if (e.animStep < steps) return;
  if (e.animLoop) {
    e.animStep = 0;
  } else {
    e.animStep = steps - 1;
  }
  e.animDone = true;
}

/* ANIMATE() macro, winged_skeleton.c:204-214. */
function animateFlightIdle(e, rng) {
  if (e.animScript === 2) {
    if (e.animStep === 0 && e.animTimer === 0 && (rng() % 3) === 0) {
      animStart(e, 0, false);
    }
  } else if (e.animScript === 0 && e.animDone) {
    animStart(e, 2, true);
  }
}

// pos.part16.integer is the high word of the signed 16.16 position, i.e.
// floor for negative coordinates as well.
const intPart = (value) => Math.floor(value);

function targetDistanceX(e, player) {
  // Entity_GetTargetDistanceX (src/engine/enemy_common.c:1027): entity minus
  // target in whole pixels, narrowed to s16.  A missing target falls back to
  // the entity itself, i.e. 0.
  if (!player) return 0;
  const distance = intPart(e.px) - intPart(player.px);
  return s16(distance);
}

function targetDistanceY(e, player) {
  // Entity_GetTargetDistanceY (src/engine/enemy_common.c:1055).
  if (!player) return 0;
  const distance = intPart(e.py) - intPart(player.py);
  return s16(distance);
}

function targetDistance(e, player) {
  // Entity_GetTargetDistance (src/engine/entity_common.c:668): DIFF_INT
  // truncates the 16.16 difference toward zero, then the Euclidean length is
  // narrowed to s16.
  const dx = player ? Math.trunc(player.px - e.px) : 0;
  const dy = player ? Math.trunc(player.py - e.py) : 0;
  return s16(Math.trunc(Math.sqrt(dx * dx + dy * dy)));
}

function move(e) {
  // EntityMove (src/engine/entity_common.c:917).
  e.px += e.vx;
  e.py += e.vy;
}

/*
 * Tile_Classify (src/engine/entity_common.c:695) is only used to detect the
 * wall ahead (TRACK0/1/2 macros).  The caller may provide ctx.tileClassify
 * with the same return codes (0/1 empty, 2 plain solid, 3 solid with bit 3).
 * Without the exported BG collision map the room border is treated as the
 * wall tile and the open interior as a plain solid (2), which is the closest
 * stand-in available to this module; this is a runtime adapter, not ROM data.
 */
function classifyTile(ctx, x, y) {
  if (typeof ctx.tileClassify === 'function') return ctx.tileClassify(x, y);
  const roomW = Number.isFinite(ctx.roomW) ? ctx.roomW : Infinity;
  const roomH = Number.isFinite(ctx.roomH) ? ctx.roomH : Infinity;
  if (x < 0 || x >= roomW || y < 0 || y >= roomH) return 0;
  return 2;
}

/*
 * TRACK0/1/2 (winged_skeleton.c:216-283).  The three copies are identical;
 * the original duplicates them to keep register allocation stable.
 */
function trackTarget(e, player, ctx) {
  if (!player) return;
  const dy = targetDistanceY(e, player);
  if (Math.abs(dy) <= 0x10) return; // 0x10 px
  const dx = targetDistanceX(e, player);
  const t = Math.abs(dx) + 8;
  if (Math.abs(t - Math.abs(dy)) > 0x1f) return; // 0x1F px
  if (e.flipX) {
    if (dx >= 0) return;
    if (classifyTile(ctx, intPart(e.px) + 0x15, intPart(e.py) - 9) !== 2) e.blocked = 1;
  } else {
    if (dx <= 0) return;
    if (classifyTile(ctx, intPart(e.px) - 0x15, intPart(e.py) - 9) !== 2) e.blocked = 1;
  }
}

/*
 * TURN(next) macro, winged_skeleton.c:285-312.  Only fires on an animation
 * step boundary (ANIM552 == 0 means animStep == 0 and animTimer == 0).  A
 * target ahead in the current facing direction switches to the attack state
 * with the supplied attack subState; otherwise the blocked flag is cleared.
 */
function turnOrAttack(e, player, nextSub) {
  if (e.animStep !== 0 || e.animTimer !== 0) return;
  const dx = targetDistanceX(e, player);
  if (e.flipX) {
    if (dx < 0) {
      e.state = STATE_ATTACK;
      e.sub = nextSub;
      return;
    }
    e.blocked = 0;
  } else {
    if (dx > 0) {
      e.state = STATE_ATTACK;
      e.sub = nextSub;
      return;
    }
    e.blocked = 0;
  }
}

/* WingedSkeleton_UpdateFly, lines 318-386. */
function updateFly(e, player, ctx) {
  switch (e.sub) {
    case FLY_APPROACH:
      move(e);
      animateFlightIdle(e, ctx.rng);
      // Line 327: turn in when the target is roughly diagonal,
      // |dx| <= |dy| + 0x20.
      if (e.animStep === 0 && e.animTimer === 0
          && Math.abs(targetDistanceX(e, player))
             <= Math.abs(targetDistanceY(e, player)) + 0x20) {
        e.sub = FLY_TURN_START;
        animStart(e, 3, false);
        e.animDone = false;
        break;
      }
      if (e.blocked === 0) trackTarget(e, player, ctx);
      else turnOrAttack(e, player, ATTACK_THROW_2_START);
      break;

    case FLY_TURN_START:
      if (e.animDone) {
        animStart(e, 4, true);
        e.sub += 1;
      }
      move(e);
      break;

    case FLY_TURN:
      move(e);
      // Lines 349-368: at the start of the turn loop, switch to TRACK once
      // the target is more than 0x10 px behind the current horizontal
      // velocity.  Target_GetPixelX is the target's integer pixel x.
      if (e.animStep === 0 && e.animTimer === 0) {
        const pixelDelta = intPart(player ? player.px : e.px) - intPart(e.px);
        if (e.vx > 0) {
          if (pixelDelta < -0x10) {
            e.sub = FLY_TRACK;
            animStart(e, 2, true);
            e.animDone = false;
            break;
          }
        } else if (pixelDelta > 0x10) {
          e.sub = FLY_TRACK;
          animStart(e, 2, true);
          e.animDone = false;
          break;
        }
      }
      if (e.blocked === 0) trackTarget(e, player, ctx);
      else turnOrAttack(e, player, ATTACK_CHOOSE);
      break;

    case FLY_TRACK:
      move(e);
      animateFlightIdle(e, ctx.rng);
      if (e.blocked === 0) trackTarget(e, player, ctx);
      else turnOrAttack(e, player, ATTACK_THROW_2_START);
      break;

    case FLY_LEAVE:
      move(e);
      break;

    default:
      break;
  }
}

/* WingedSkeleton_ThrowShot, lines 489-519. */
function throwShot(e, ctx) {
  if (typeof ctx.spawnProjectile !== 'function') return;
  // The C sets the child's posX.part16.integer to owner +- 0x15 and
  // posY.part16.integer to owner - 9 (the fractional part of the fresh child
  // is zero), velX = +-Q16(2) (0x20000), velY = Q16(2), no acceleration, and
  // copies the owner's spawnIndex / palette / attack.
  ctx.spawnProjectile({
    type: 'wingedSkeletonShot',
    px: intPart(e.px) + (e.flipX ? 0x15 : -0x15),
    py: intPart(e.py) - 9,
    vx: e.flipX ? 2 : -2,
    vy: 2,
    gravity: 0,
    damage: e.attack,
    ownerUid: e.uid,
    flipX: e.flipX,
    anim: 8,
    // WingedSkeletonShot_Update (winged_skeleton.c:529-581): while flying the
    // attack box cycles HITBOX(0,-4,4,4) / (12,-16,4,4) / (24,-28,4,4) with
    // timer % 3, mirrored by flipX.  Contact uses hit type 8 and reaction 1,
    // never consumes the shot, and EntityIsOutsideScreen(entity, 1) deletes
    // it.  Landing starts a 0x3C-frame blink-out, which needs the BG
    // collision map (PENDING_ROM).
    boxes: [
      { x1: 0, y1: -4, x2: 4, y2: 0 },
      { x1: 12, y1: -16, x2: 16, y2: -12 },
      { x1: 24, y1: -28, x2: 28, y2: -24 },
    ],
    hitType: 8,
    reaction: 1,
    destroyOnHit: false,
    offscreenMargin: 1,
    // JS runtime cap in place of the Blink-out state.
    ttl: 240,
  });
}

/* WingedSkeleton_UpdateAttack, lines 395-453. */
function updateAttack(e, player, ctx) {
  switch (e.sub) {
    case ATTACK_CHOOSE:
      // Line 400: Entity_GetTargetDistance(entity) > 0x50.
      if (targetDistance(e, player) > 0x50) {
        e.sub = ATTACK_RAISE;
        animStart(e, 5, false);
        e.animDone = false;
      } else {
        e.sub = ATTACK_THROW;
        animStart(e, 6, false);
        e.animDone = false;
      }
      break;

    case ATTACK_RAISE:
      if (e.animDone) {
        e.sub = ATTACK_THROW;
        animStart(e, 6, false);
        e.animDone = false;
      }
      break;

    case ATTACK_THROW:
      // Lines 421-429: throw on the frame after animStep reaches 3
      // (animStep > 2); animation 6 then continues to its end.
      if (e.animStep > 2) {
        e.sub += 1; // ATTACK_END
        throwShot(e, ctx);
        e.animDone = false;
      }
      break;

    case ATTACK_THROW_2_START:
      animStart(e, 7, true);
      e.sub = ATTACK_THROW_2;
      break;

    case ATTACK_THROW_2:
      // Lines 434-442: same animStep > 2 throw, animation 7 loops.
      if (e.animStep > 2) {
        e.sub += 1; // ATTACK_THROW_2_END
        e.animDone = false;
        throwShot(e, ctx);
      }
      break;

    case ATTACK_END:
    case ATTACK_THROW_2_END:
      if (e.animDone) {
        animStart(e, 1, true);
        e.state = STATE_FLY;
        e.sub = FLY_LEAVE;
      }
      break;

    default:
      break;
  }
}

/* WingedSkeleton_SpawnDeathPieces, lines 587-609.  Visual only. */
function spawnDeathPieces(e, ctx) {
  for (let i = 0; i <= 6; i += 1) {
    // The random rolls are taken even when the caller has no effect hook so
    // the shared RNG stream keeps the same shape as the ROM.
    const vx = ((ctx.rng() & 0x3ffff) - 0x20000) / Q; // 16.16
    const vy = (-(ctx.rng() & 0xffff) - 0x4000) / Q; // 16.16
    const ttl = (ctx.rng() % 4) + 0x28; // 0x28..0x2B frames
    if (typeof ctx.spawnEffect !== 'function') continue;
    ctx.spawnEffect({
      type: 'wingedSkeletonPiece',
      frame: i + 0x24, // frames 0x24..0x2A
      px: e.px,
      py: e.py,
      vx,
      vy,
      gravity: 0x1800 / Q, // 0x1800 = 0.09375 px/frame^2
      flipX: e.flipX,
      ttl,
    });
  }
}

/* Death branch, lines 117-129, plus Enemy_UpdateFragmentDeath (line 358). */
function updateDeath(e, ctx) {
  e.timer = 1;
  if (e.hp <= 0 && !e.deathPiecesSpawned) {
    e.deathPiecesSpawned = true;
    spawnDeathPieces(e, ctx);
  }
  // Enemy_UpdateFragmentDeath: hidden from the visibility pattern, then the
  // u8 timer is decremented; a signed value <= 0 requests deletion.  The
  // timer is reset to 1 every frame, so the body disappears on this tick.
  e.hidden = (VISIBILITY[e.timer] || 0) !== 0;
  e.timer = (e.timer - 1) & 0xff;
  if (s8(e.timer) <= 0) {
    // Lines 123-128: decrement the spawner's live count when this child is
    // deleted.
    const spawner = e.spawner;
    if (spawner && spawner.entityId === e.entityId && spawner.childCount !== 0) {
      spawner.childCount -= 1;
    }
    e.dead = true;
    e.deadTimer = 0;
  }
}

/* Spawner branch, lines 130-165. */
function updateSpawner(e, ctx, player, cameraX, cameraY) {
  e.contactEnabled = false;
  // Line 131: 1-in-32 chance per frame, below the spawnParam0 limit.
  if ((ctx.rng() & 0x1f) !== 0) return;
  if (e.childCount >= e.spawnParam0) return;
  if (typeof ctx.spawnEnemy !== 'function' || typeof ctx.nextUid !== 'function') return;

  // The C compares the player's screen x (16.16) against 0x1FFFFF (32 px)
  // and 0xD00000 (208 px); the head appears 256 px / -16 px from the view.
  const playerScreenX = player ? player.px - cameraX : 0;
  let screenX;
  if (playerScreenX * Q <= 0x1fffff) {
    screenX = 0x100; // 0x1000000 in 16.16
  } else if (playerScreenX * Q <= 0xd00000 && (ctx.rng() & 1)) {
    screenX = 0x100;
  } else {
    screenX = -0x10; // -0x100000 in 16.16
  }

  // Lines 143-152 read bgInfo[1].yVel; cameras with no vertical velocity use
  // the 0x30..0x6F band, rising cameras use -0x40..0x0F and falling cameras
  // 0x90..0xCF.
  const bgYVelocity = Number.isFinite(ctx.bgYVelocity) ? ctx.bgYVelocity : 0;
  let screenY;
  if (bgYVelocity < 0) {
    screenY = (ctx.rng() % 0x50) - 0x40;
  } else if (bgYVelocity > 0) {
    screenY = (ctx.rng() & 0x3f) + 0x90;
  } else {
    screenY = (ctx.rng() & 0x3f) + 0x30;
  }

  const child = createWingedSkeleton({
    uid: ctx.nextUid(),
    entityId: e.entityId,
    name: 'Winged Skeleton',
    x: cameraX + screenX,
    y: cameraY + screenY,
    spawnParam0: 0,
    spawnParam1: 0,
  }, e.template, { pixelWidth: e.roomW, pixelHeight: e.roomH });
  child.spawner = e;
  e.childCount += 1;
  ctx.spawnEnemy(child);
}

export function createWingedSkeleton(record, template, room) {
  const px = Number(record.x) || 0;
  const py = Number(record.y) || 0;
  const e = {
    uid: record.uid,
    entityId: record.entityId,
    kind: record.entityId,
    name: 'Winged Skeleton',
    template: template || null,
    px,
    py,
    vx: 0,
    vy: 0,
    accelX: 0,
    accelY: 0,
    flipX: false,
    state: STATE_FLY,
    sub: FLY_APPROACH,
    stage: 0,
    timer: 0,
    animScript: -1,
    animStep: 0,
    animTimer: 0,
    animDone: false,
    animLoop: false,
    hp: template ? template.hp : 1,
    maxHp: template ? template.hp : 1,
    attack: template ? template.attack : 1,
    defense: template ? template.defense : 0,
    box: { w: BOX.w, h: BOX.h },
    contactEnabled: false,
    hidden: false,
    hitFlash: 0,
    invuln: 0,
    dead: false,
    deadTimer: 0,
    roomW: room.pixelWidth,
    roomH: room.pixelHeight,
    spawnParam0: record.spawnParam0 || 0,
    spawnParam1: record.spawnParam1 || 0,
    homeX: px,
    blocked: 0,
    spawner: null,
    childCount: 0,
    pendingCreateRoll: false,
    deathPiecesSpawned: false,
  };

  // EnemyWingedSkeletonCreate lines 177-178: start looped animation 2 and
  // advance it once.
  animStart(e, 2, true);
  animUpdate(e);

  if (e.spawnParam1 !== 0) {
    // Lines 184-190: hidden spawner, HIT_NO_DAMAGE | HIT_NO_ATTACK.
    e.state = STATE_SPAWNER;
    e.hidden = true;
    e.contactEnabled = false;
  } else {
    // Lines 191-197: fly state, facing target, random horizontal velocity.
    // Entity_IsTargetRight and RandomNumberGenerator both need information
    // the create contract does not carry (player, ctx.rng), so the roll is
    // taken on the first tick, before the state machine runs.
    e.state = STATE_FLY;
    e.sub = FLY_APPROACH;
    e.pendingCreateRoll = true;
  }
  return e;
}

export function tickWingedSkeleton(e, ctx) {
  if (e.dead) {
    e.contactEnabled = false;
    return;
  }

  const player = ctx.player || null;
  const cameraX = Number.isFinite(ctx.cameraPx) ? ctx.cameraPx : 0;
  const cameraY = Number.isFinite(ctx.cameraPy) ? ctx.cameraPy : 0;

  if (e.pendingCreateRoll) {
    e.pendingCreateRoll = false;
    // EnemyWingedSkeletonCreate lines 194-196: flipX = target is to the
    // right; velX = (rng & 0x3FFF) + 0xC000 with the facing sign, i.e.
    // 0xC000..0xFFFF in 16.16 (0.75..0.99998 px/frame).
    if (player) e.flipX = intPart(e.px) - intPart(player.px) < 0;
    const speed = ((ctx.rng() & 0x3fff) + 0xc000) / Q;
    e.vx = e.flipX ? speed : -speed;
  }

  // EnemyWingedSkeletonUpdate lines 93-102.
  if (e.state !== STATE_SPAWNER) {
    const screenX = e.px - cameraX;
    const screenY = e.py - cameraY;
    // EntityIsOutsideScreen(entity, 4): sOffscreenMargins[4] = {48, 48}
    // (src/data/entity_screen.c stores the s16 pairs as little-endian bytes).
    if (screenX < -48 || screenX > 288 || screenY < -48 || screenY > 208) {
      e.state = STATE_DEATH;
      e.timer = 1;
    }
  }

  // Lines 103-108 (Enemy_IsStunned) have no counterpart in the JS runtime;
  // damage/stun state is owned by the caller.

  // WingedSkeleton_OnHit lines 471-479: HP <= 0 enters the death state.
  if (e.hp <= 0 && e.state !== STATE_DEATH && e.state !== STATE_SPAWNER) {
    e.state = STATE_DEATH;
    e.sub = 0;
  }

  switch (e.state) {
    case STATE_FLY:
      updateFly(e, player, ctx);
      break;
    case STATE_ATTACK:
      updateAttack(e, player, ctx);
      break;
    case STATE_DEATH:
      updateDeath(e, ctx);
      break;
    case STATE_SPAWNER:
      updateSpawner(e, ctx, player, cameraX, cameraY);
      return;
    case STATE_ANIM_ONLY:
      animUpdate(e);
      return;
    default:
      break;
  }

  // Lines 170-171: animate the body and check the contact hit boxes.  The
  // caller's collision pass consumes contactEnabled and e.attack.
  animUpdate(e);
  e.contactEnabled = e.state === STATE_FLY || e.state === STATE_ATTACK;
}

export function wingedSkeletonBox(e) {
  const half = e.box.w / 2;
  return {
    x1: e.px - half,
    y1: e.py - e.box.h,
    x2: e.px + half,
    y2: e.py,
  };
}
