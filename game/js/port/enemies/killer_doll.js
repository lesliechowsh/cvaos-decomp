/*
 * Killer Doll (enemy template id 31).
 *
 * Ported from src/enemy/killer_doll.c:
 *   EnemyKillerDollCreate          (lines 60-81)
 *   KillerDoll_ResetActive         (lines 118-131)
 *   KillerDoll_UpdateActive        (lines 142-349)
 *   KillerDoll_ResolveMovementBounds (lines 559-621)
 *   EnemyKillerDollUpdate          (lines 625-654)
 *   KillerDoll_UpdateDeath         (lines 660-676)
 *   KillerDoll_OnContact           (lines 695-698)
 *   KillerDoll_OnHit               (lines 355-376, HP <= 0 transition only)
 *   KillerDoll_SpawnDeathParts     (lines 704-721, spawn requests only)
 *   KillerDoll_UpdateBestiaryPreview (lines 682-690)
 *
 * Scope: the sleep / wake / rise / float / turn / charge / fall state
 * machine, its three countdowns, movement integration, room-bound bounce and
 * the death state.  Body parts are emitted through ctx.spawnEffect; their
 * per-part update (KillerDollPart_Update) belongs to the effect layer.
 *
 * Coordinate convention follows game/js/port/enemies.js: px/py are the
 * entity anchor in room pixels, +y is down, the origin is the room's
 * top-left corner.  py is the foot position (EnemyKillerDollCreate snaps the
 * body to the ground; the JS runtime already places ground enemies on the
 * room floor, see engine.js loadRoomEntities).
 *
 * PENDING_ROM
 * -----------
 * 1. Animation step lengths.  The C names animation scripts 0-6 through the
 *    ANIM macro (killer_doll.c:135; calls at 156, 161, 178, 210, 236, 255,
 *    300, 311, 393, 686) and waits on `animDone` (lines 167, 237), but the
 *    per-step frame counts are stored in sKillerDollSpriteSheet
 *    (data_118B48.s:4916) and are not exported here.  ANIM_STEP_FRAMES = 8
 *    and the step counts below stand in for that sprite-sheet data; the C
 *    itself carries no frame-duration constant.
 * 2. Hit box size.  Entity_EnableBoxes(entity, ...) at line 79 takes the box
 *    from the sprite animation frames; BOX below replaces that missing frame
 *    data (same PENDING_ROM convention as game/js/port/enemies.js).
 *
 * LIMITATIONS (runtime data the repository does not carry; not ROM-value
 * placeholders, but the caller should know about them)
 * - KillerDoll_ResolveMovementBounds (lines 559-621) reads bgInfo[1] tile
 *   metadata and Collision_GetPush*; the fall state calls
 *   Collision_GetTileOnScreenWide (line 296).  The JS ctx has no BG map, so
 *   this module accepts ctx.tileAt(x, y) (tile flags, 0 = empty) and the four
 *   ctx.pushLeft/pushRight/pushUp/pushDown helpers when present, and
 *   otherwise uses the room edges as bounds and the room height as the floor.
 * - Entity_SnapToGround (line 124) is a no-op here: the runtime already places
 *   ground enemies at the room floor (engine.js loadRoomEntities).
 * - KillerDollPart_Update (lines 416-553) belongs to the effect layer; only
 *   the five spawn requests are emitted.  The effect layer must decrement
 *   e.deathPartCount when a part disappears.
 */

const Q = 65536;
const ANGLE_360 = 0x10000;

// PENDING_ROM: see note 1 above.
const ANIM_STEP_FRAMES = 8;
const ANIM_STEPS = [4, 4, 4, 4, 4, 4, 4];

// PENDING_ROM: see note 2 above.
const BOX = { w: 16, h: 28 };

/* Main states, killer_doll.c:37-42.  STATE_START (0) is transient in Create. */
const STATE_ACTIVE = 'active'; // KILLER_DOLL_STATE_ACTIVE = 1
const STATE_PREVIEW = 'preview'; // KILLER_DOLL_STATE_PREVIEW = 2
const STATE_DEATH = 'death'; // KILLER_DOLL_STATE_DEATH = 255

/* entity->subState of KillerDoll_UpdateActive, lines 45-53. */
const SUB_SLEEP = 0;
const SUB_WAKE = 1;
const SUB_RISE = 2;
const SUB_FLOAT = 3;
const SUB_TURN = 4;
const SUB_CHARGE = 5;
const SUB_FALL = 6;

const s16 = (value) => ((Math.trunc(value) & 0xffff) ^ 0x8000) - 0x8000;
const s8 = (value) => ((Math.trunc(value) & 0xff) ^ 0x80) - 0x80;

function animStart(e, script, loop) {
  // Anim_StartIndexed (src/engine/math_anim.c:909).
  e.animScript = script;
  e.animStep = 0;
  e.animTimer = 0;
  e.animDone = false;
  e.animLoop = loop;
}

function animEnsure(e, script, loop) {
  // ANIM macro, killer_doll.c:135: only start when the script changes.
  if (e.animScript !== script) animStart(e, script, loop);
}

function animUpdate(e) {
  // Anim_StepList (src/engine/math_anim.c:449).
  if (e.animScript < 0) return;
  const steps = ANIM_STEPS[e.animScript] || 0;
  if (steps <= 0) return;
  if (e.animDone && !e.animLoop) return;
  e.animTimer += 1;
  if (e.animTimer < ANIM_STEP_FRAMES) return;
  e.animTimer = 0;
  e.animStep += 1;
  if (e.animStep < steps) return;
  if (e.animLoop) e.animStep = 0;
  else e.animStep = steps - 1;
  e.animDone = true;
}

/*
 * Sin (src/engine/core.c:112) reads a quarter-wave table of
 * sin(90 degrees * i / 1024) scaled by 0x10000, after rounding the 16-bit
 * angle to the nearest table entry.  The analytic form below produces the
 * same values (16.16, 0x10000 = 1.0).
 */
function sin16(angle) {
  // C rounds the angle to the 16-entry table index before the lookup:
  // table[i] = Q_16_16(sin(90 degrees * i / 1024)), where Q_16_16 truncates.
  // The quarter-wave lookup is equivalent to sin(2*pi * i / 4096) for
  // i = (angle + 8) >> 4.
  const a = (angle + 8) & 0xffff;
  const index = a >> 4; // 0..4095
  const value = Math.sin((index / 4096) * Math.PI * 2) * 0x10000;
  return value >= 0 ? Math.floor(value) : -Math.floor(-value);
}

/*
 * FixedMultiply (src/engine/math_anim.c:62): both operands truncated to
 * 8 fractional bits, 16.16 result.
 */
function fixedMultiply(a, b) {
  if (a === 0 || b === 0) return 0;
  if (a === 0x10000) return b;
  if (b === 0x10000) return a;
  const at = a < 0 ? -((-a) >> 8) : a >> 8;
  const bt = b < 0 ? -((-b) >> 8) : b >> 8;
  const result = Math.trunc((at * bt) / 0x100); // C integer division truncates
  return (result << 8) | 0;
}

/*
 * GBA BIOS ArcTan2 (asm/libagbsyscall.s:6, SWI 0x0A): atan2(y, x) scaled so
 * 0x10000 is a full turn, 0x4000 is +y (down on screen).
 */
function arcTan2(x, y) {
  if (x === 0 && y === 0) return 0;
  return Math.round((Math.atan2(y, x) / (Math.PI * 2)) * 0x10000) & 0xffff;
}

// pos.part16.integer is the high word of the signed 16.16 position, i.e.
// floor for negative coordinates as well.
const intPart = (value) => Math.floor(value);

function targetDistanceX(e, player) {
  // Entity_GetTargetDistanceX: entity minus target, whole pixels, s16.
  if (!player) return 0;
  return s16(intPart(e.px) - intPart(player.px));
}

function targetDistanceY(e, player) {
  // Entity_GetTargetDistanceY: entity minus target, whole pixels, s16.
  if (!player) return 0;
  return s16(intPart(e.py) - intPart(player.py));
}

function targetWithinRange(e, player, rangePx) {
  // Entity_IsTargetWithinRange (src/engine/enemy_common.c:1146).
  if (!player) return false;
  const dx = Math.abs(player.px - e.px) * Q;
  const dy = Math.abs(player.py - e.py) * Q;
  return dx <= rangePx * Q && dy <= rangePx * Q;
}

function faceTarget(e, player) {
  // Entity_FaceTarget (src/engine/enemy_common.c:966) compares the 16.16
  // positions, not their integer pixels: flipX true = target to the right;
  // equal x keeps the current facing.
  if (!player) return;
  if (player.px !== e.px) {
    e.flipX = e.px < player.px;
  }
}

function targetAngleAbove16(e, player) {
  // Entity_GetTargetAngleAbove16 (src/engine/enemy_common.c:920):
  // ArcTan2(targetX - entityX, targetY - entityY - 16), using integer pixels.
  const tx = player ? intPart(player.px) : intPart(e.px);
  const ty = player ? intPart(player.py) : intPart(e.py);
  const x = s16(tx - intPart(e.px));
  const y = s16(ty - intPart(e.py) - 16);
  return arcTan2(x, y);
}

function setZeroMotion(e) {
  e.accelX = 0;
  e.vx = 0;
  e.accelY = 0;
  e.vy = 0;
}

/*
 * KillerDoll_ResolveMovementBounds, lines 559-621.  The C uses
 * bgInfo[1].pBgMetadata width/height and Collision_GetPushLeft/Right/Up/Down.
 * Without the exported map the room border is the bound and the push helpers
 * are read from ctx when supplied.
 */
function resolveMovementBounds(e, ctx) {
  // First X pass (lines 568-594).  limit = metadata[0] << 5; for a 1-cell
  // map the C uses 30.  The runtime adapter uses roomW / 8.
  let tile = Math.trunc(e.px / 8);
  let limit = Number.isFinite(e.roomW) ? Math.trunc(e.roomW / 8) : 0x1e;
  if (limit === 0) limit = 0x1e;
  if (tile < 0 || tile >= limit) {
    e.vx = -e.vx;
    e.px += e.vx * 2;
    e.flipX = !e.flipX;
  } else {
    let correction = 0;
    if (e.vx >= 0 && typeof ctx.pushLeft === 'function') {
      correction = ctx.pushLeft(e.px + 8, e.py - 16);
    } else if (e.vx < 0 && typeof ctx.pushRight === 'function') {
      correction = ctx.pushRight(e.px - 8, e.py - 16);
    }
    if (correction !== 0) {
      e.px += correction;
      e.vx = 0; // `outside` is zero in this branch
      e.flipX = !e.flipX;
    }
  }

  // Y pass (lines 596-620).  limit = metadata[1] << 5; 1-cell maps use 26.
  tile = Math.trunc(e.py / 8);
  limit = Number.isFinite(e.roomH) ? Math.trunc(e.roomH / 8) : 0x1a;
  if (limit === 0) limit = 0x1a;
  if (tile < 0 || tile >= limit) {
    e.vy = -e.vy;
    e.py += e.vy * 2;
  } else {
    let correction = 0;
    if (e.vy >= 0 && typeof ctx.pushUp === 'function') {
      correction = ctx.pushUp(e.px, e.py + 1);
    } else if (e.vy < 0 && typeof ctx.pushDown === 'function') {
      correction = ctx.pushDown(e.px, e.py - 32);
    }
    if (correction !== 0) {
      e.py += correction;
      e.vy = 0; // `outsideY` is zero in this branch
    }
  }
}

/*
 * Collision_GetTileOnScreenWide for the fall state (line 296).  The C tests
 * tile == 0 (empty).  Fallback when no map is provided: the room floor stops
 * the doll.
 */
function tileOnScreen(e, ctx) {
  const x = intPart(e.px);
  const y = intPart(e.py);
  if (typeof ctx.tileAt === 'function') return ctx.tileAt(x, y);
  return e.py < e.roomH ? 0 : 1;
}

/* KillerDoll_UpdateActive, lines 142-349. */
function updateActive(e, ctx) {
  const player = ctx.player || null;
  const rng = ctx.rng;

  // Target_GetX / Target_GetY at lines 144-145 only fill the target cache;
  // helpers below read ctx.player directly.

  // Lines 146-151: all three counters count down, each only when nonzero.
  if (e.lungeTimer !== 0) e.lungeTimer = (e.lungeTimer - 1) & 0xffff;
  if (e.turnTimer !== 0) e.turnTimer = (e.turnTimer - 1) & 0xffff;
  if (e.restTimer !== 0) e.restTimer = (e.restTimer - 1) & 0xffff;

  switch (e.sub) {
    case SUB_SLEEP:
      // Lines 155-165: wake when the target is within 0x3C0000 (60 px) and
      // not exactly at the doll's fixed-point position.
      animEnsure(e, 0, true);
      if (player
          && targetWithinRange(e, player, 0x3c0000 / Q)
          && (player.px !== e.px || player.py !== e.py)) {
        animStart(e, 1, false);
        e.timer = 0;
        e.sub += 1; // SUB_WAKE
      }
      break;

    case SUB_WAKE:
      // Lines 166-174: when the wake animation completes, rise at
      // velY = -Q16(0.25).
      if (e.animDone) {
        animEnsure(e, 2, false); // ANIM(entity, 2, 0)
        e.vy = -(0x4000 / Q); // -Q16(0.25) = -0x4000 -> -0.25 px/frame
        e.timer = 0;
        e.sub += 1; // SUB_RISE
      }
      break;

    case SUB_RISE:
      // Lines 175-184: `timer++ > 0x20`, so the rise lasts 34 updates.  The
      // -0.25 px/frame velocity set by WAKE is integrated each frame.
      {
        const previous = e.timer;
        e.timer = (e.timer + 1) & 0xff;
        if (previous > 0x20) {
          animStart(e, 4, true);
          e.vy = 0;
          e.timer = 0;
          e.sub = SUB_TURN;
          e.spriteLayer = 3;
        }
      }
      break;

    case SUB_FLOAT:
      // Lines 185-227.
      if (e.stage === 0) {
        setZeroMotion(e);
        if ((rng() & 3) === 0) {
          faceTarget(e, player);
          e.flipX = !e.flipX;
          e.vx = 0.25; // Q16(0.25) = 0x4000
          if (targetDistanceX(e, player) < 0) e.vx = -e.vx;
        } else {
          e.vx = 0x8800 / Q; // 0x8800 = 0.53125 px/frame
          e.vy = 0x8800 / Q;
          if (targetDistanceX(e, player) > 0) e.vx = -e.vx;
          if (targetDistanceY(e, player) > 0) e.vy = -e.vy;
        }
        animEnsure(e, 4, true);
        e.stage += 1;
      } else if (e.stage === 1) {
        if (!e.flipX && e.vx > 0) e.flipX = true;
        if (e.flipX && e.vx < 0) e.flipX = false;
        resolveMovementBounds(e, ctx);
      }
      break;

    case SUB_TURN:
      // Lines 228-248.  Only stage 0 exists; stage stays 0.
      if (e.stage === 0) {
        setZeroMotion(e);
        animEnsure(e, 3, false);
        if (e.animDone) {
          e.sub = SUB_FLOAT;
          e.stage = 0;
          e.lungeTimer = (e.lungeTimer + 0x20) & 0xffff;
          e.restTimer = (e.restTimer + 0x20) & 0xffff;
          e.turnTimer = ((rng() % 0x100) + 0x20) & 0xffff;
          faceTarget(e, player);
        }
      }
      break;

    case SUB_CHARGE:
      // Lines 249-284.  Stage 0 falls through into stage 1 in the same
      // update, exactly like the switch in the C.
      switch (e.stage) {
        case 0: {
          animEnsure(e, 5, false);
          const angle = targetAngleAbove16(e, player);
          // velX = FixedMultiply(Sin(angle + 0x14000), 0x10000);
          // velY = FixedMultiply(Sin(angle + ANGLE_360), 0x10000);
          e.vx = fixedMultiply(sin16((angle + 0x14000) & 0xffff), 0x10000) / Q;
          e.vy = fixedMultiply(sin16((angle + ANGLE_360) & 0xffff), 0x10000) / Q;
          // timer = ABS((Target_GetX - posX.whole) / velX.whole).  A zero
          // horizontal velocity leaves the C division undefined; this port
          // stores 0.
          const dx = player ? player.px - e.px : 0;
          e.timer = e.vx !== 0 ? Math.trunc(Math.abs(dx / e.vx)) & 0xff : 0;
          e.stage += 1;
          // fall through
        }
        // eslint-disable-next-line no-fallthrough
        case 1: {
          const previous = s8(e.timer);
          e.timer = (e.timer - 1) & 0xff;
          if (previous === 0) e.stage += 1;
          break;
        }
        case 2:
          if (!e.flipX || targetDistanceX(e, player) >= 0) {
            e.sub = SUB_TURN;
            e.stage = 0;
          } else {
            e.sub = SUB_FLOAT;
            e.stage = 0;
          }
          e.lungeTimer = ((rng() % 0x800) + 0x80) & 0xffff;
          e.turnTimer = (e.turnTimer + 0x20) & 0xffff;
          e.restTimer = (e.restTimer + 0x20) & 0xffff;
          break;
        default:
          break;
      }
      break;

    case SUB_FALL:
      // Lines 285-317.
      switch (e.stage) {
        case 0:
          e.spriteLayer = 9;
          setZeroMotion(e);
          e.stage = 0;
          // fall through
        // eslint-disable-next-line no-fallthrough
        case 1:
          // Collision_GetTileOnScreenWide(px, py) == 0: drop one integer
          // pixel per frame, else land and start the landing animation.
          if (tileOnScreen(e, ctx) === 0) {
            e.py += 1; // posY.part16.integer++ adds exactly 1.0 px
          } else {
            animEnsure(e, 6, false); // ANIM(entity, 6, 0)
            e.timer = ((rng() % 0x40) + 0x40) & 0xff; // 0x40..0x7F
            e.stage += 1;
          }
          break;
        case 2:
          // `--timer == 0xFF` on a u8 timer: one extra frame past zero.
          e.timer = (e.timer - 1) & 0xff;
          if (e.timer === 0xff) {
            e.lungeTimer = (e.lungeTimer + 0x20) & 0xffff;
            e.turnTimer = (e.turnTimer + 0x20) & 0xffff;
            e.restTimer = ((rng() % 0x400) + 0x200) & 0xffff;
            animEnsure(e, 1, false); // ANIM(entity, 1, 0)
            e.sub = SUB_WAKE;
            e.stage = 0;
          }
          break;
        default:
          break;
      }
      break;

    default:
      break;
  }

  // Lines 320-323: integrate velocity, then acceleration.
  e.px += e.vx;
  e.py += e.vy;
  e.vx += e.accelX;
  e.vy += e.accelY;

  // Lines 324-348: while floating, the countdowns choose the next behaviour.
  // The three ifs run in order, so a later one wins when several are due.
  if (e.sub === SUB_FLOAT) {
    if (e.restTimer === 0) {
      e.sub = SUB_FALL;
      e.stage = 0;
    }
    if (e.turnTimer === 0) {
      e.sub = SUB_TURN;
      e.stage = 0;
    }
    if (s16(e.lungeTimer) === 0) {
      if ((e.flipX && targetDistanceX(e, player) < 0)
          || (!e.flipX && targetDistanceX(e, player) > 0)) {
        if (targetWithinRange(e, player, 0x280000 / Q)) {
          e.sub = SUB_CHARGE;
          e.stage = 0;
        }
      }
    }
  }
}

/* KillerDoll_SpawnDeathParts, lines 704-721.  Visual effects only. */
function spawnDeathParts(e, ctx) {
  e.hidden = true;
  for (let i = 0; i < 5; i += 1) {
    if (typeof ctx.spawnEffect !== 'function') continue;
    const created = ctx.spawnEffect({
      type: 'killerDollPart',
      index: i,
      px: e.px,
      py: e.py,
      flipX: e.flipX,
      spriteLayer: e.spriteLayer,
      ownerUid: e.uid,
    });
    if (created !== false) e.deathPartCount += 1;
  }
}

/* KillerDoll_OnHit lines 364-375 / UpdateDeath lines 660-676. */
function beginDeath(e, ctx) {
  e.state = STATE_DEATH;
  e.sub = 1;
  e.deathPartCount = 0;
  spawnDeathParts(e, ctx);
  // Lines 373-374: delete at once when no part could be allocated.
  if (e.deathPartCount === 0) {
    e.dead = true;
    e.deadTimer = 0;
  }
}

function updateDeath(e) {
  // subState 1 waits for the live body parts to reach zero.  The effect
  // layer owns e.deathPartCount and decrements it when a part disappears.
  if (e.deathPartCount === 0) {
    e.dead = true;
    e.deadTimer = 0;
  }
}

export function createKillerDoll(record, template, room) {
  const px = Number(record.x) || 0;
  const py = Number(record.y) || 0;
  const e = {
    uid: record.uid,
    entityId: record.entityId,
    kind: record.entityId,
    name: 'Killer Doll',
    template: template || null,
    px,
    py,
    vx: 0,
    vy: 0,
    accelX: 0,
    accelY: 0,
    flipX: false,
    state: STATE_ACTIVE,
    sub: SUB_SLEEP,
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
    contactEnabled: true, // Entity_EnableBoxes at create (line 79)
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
    spriteLayer: 9,
    lungeTimer: 0,
    turnTimer: 0,
    restTimer: 0,
    pendingInit: true,
    deathPartCount: 0,
  };

  // KillerDoll_LoadGraphics lines 107-109: start looped animation 0 and
  // advance it once.  EnemyKillerDollCreate lines 79-80 then enable the
  // boxes and call KillerDoll_ResetActive.
  animStart(e, 0, true);
  animUpdate(e);

  // KillerDoll_ResetActive lines 128-130 roll three random countdowns.
  // There is no rng in the create contract, so the rolls happen on the first
  // tick before the counters are decremented, mirroring a create-time roll.
  e.state = STATE_ACTIVE;
  e.stage = 0;
  e.sub = SUB_SLEEP;
  e.pendingInit = true;
  return e;
}

export function tickKillerDoll(e, ctx) {
  if (e.dead) {
    e.contactEnabled = false;
    return;
  }

  const player = ctx.player || null;
  const rng = ctx.rng;

  if (e.state === STATE_PREVIEW) {
    // KillerDoll_UpdateBestiaryPreview, lines 682-690.
    if (e.sub === 0) {
      animStart(e, 0, true);
      e.sub += 1;
    }
    animUpdate(e);
    return;
  }

  if (e.pendingInit) {
    e.pendingInit = false;
    // Lines 128-130: rng % 0x800 + 0x80, rng % 0x100 + 0x20,
    // rng % 0x200 + 0x100.
    e.lungeTimer = ((rng() % 0x800) + 0x80) & 0xffff;
    e.turnTimer = ((rng() % 0x100) + 0x20) & 0xffff;
    e.restTimer = ((rng() % 0x200) + 0x100) & 0xffff;
  }

  // KillerDoll_OnHit lines 364-375: HP <= 0 starts the death state.
  if (e.hp <= 0 && e.state !== STATE_DEATH) {
    beginDeath(e, ctx);
  }

  if (e.state === STATE_ACTIVE) {
    updateActive(e, ctx);
  } else if (e.state === STATE_DEATH) {
    updateDeath(e);
  }

  if (e.state !== STATE_DEATH) {
    // EnemyKillerDollUpdate lines 649-653: animate and check hit boxes.
    animUpdate(e);
  }
  // Entity_DamagePlayerOnContact(entity, 0, 0, 0): damage source is
  // entity->attack at the entity position (lines 695-698).
  e.contactEnabled = e.state === STATE_ACTIVE;
}

export function killerDollBox(e) {
  const half = e.box.w / 2;
  return {
    x1: e.px - half,
    y1: e.py - e.box.h,
    x2: e.px + half,
    y2: e.py,
  };
}
