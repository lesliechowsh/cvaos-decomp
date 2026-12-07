/*
 * Soma, ported from src/player/player_soma.c and src/player/player_core.c.
 *
 * The simulation runs at the ROM's 60 Hz tick and in room pixels: px is the
 * body centre, py is the feet, +y points down.  Distances and speeds are in
 * pixels per tick, matching the 16.16 values in the C sources:
 *
 *   max ground/air speed  0x18000  = 1.5
 *   jump velocity         0x4F400  = 4.953125   (Soma_HandleJumpInput)
 *   air jump velocity     Q16(4.125)            (Soma_TryAirJump)
 *   air jump accelY       0x1400                (Soma_TryAirJump)
 *   backdash velocity     Q16(3.75)             (TryBackdash)
 *   backdash decel        +-0x2800 per tick     (PLAYER_STATE_NORMAL, 2760)
 *   gravity               0x1A00   = 0.1015625  (Soma_UpdateVerticalMovement)
 *   pre-fall drift        Q16(0.125) = 0x2000
 *   fall acceleration     +0x400 per tick, capped at Q16(0.0625) = 0x1000
 *   fall accel floor      -Q16(0.125) = -0x2000 (PLAYER_FALL_ACCEL_MIN)
 *   max fall speed        Q16(8)                (Soma_Update)
 *   jump release          velY clamped to -Q16(0.25) = -0x4000
 *
 * Attack timing and hit box dimensions are stored in the weapon sprite sheet
 * inside the ROM's graphics resources (PENDING_ROM); ATTACK below holds the
 * single placeholder used by the demo.  Damage is the real formula.
 */

import { playerAttackPower, contactDamageToPlayer } from './combat.js';

const MOVE_MAX = 0x18000 / 65536;                 // Q16(1.5)
const JUMP_VELOCITY = -0x4f400 / 65536;           // -0x4F400
const AIR_JUMP_VELOCITY = -4.125;                 // -Q16(4.125)
const AIR_JUMP_ACCEL_Y = 0x1400 / 65536;          // 0x1400
const BACKDASH_VELOCITY = 3.75;                   // Q16(3.75)
const BACKDASH_DECEL = 0x2800 / 65536;            // 0x2800
const GRAVITY = 0x1a00 / 65536;                   // 0x1A00
const PRE_FALL_DRIFT = 0x2000 / 65536;            // Q16(0.125)
const FALL_ACCEL_STEP = 0x400 / 65536;            // 0x400
const FALL_ACCEL_MAX = 0x1000 / 65536;            // Q16(0.0625)
const FALL_ACCEL_MIN = -0x2000 / 65536;           // PLAYER_FALL_ACCEL_MIN (-Q16(0.125))
const MAX_FALL = 8;                               // Q16(8)
const GROUND_DECEL = 0x4000 / 65536;              // 0x4000
const AIR_DECEL = 0x4000 / 65536;                 // 0x4000
const JUMP_RELEASE_VEL = -0x4000 / 65536;         // -Q16(0.25)
const HURT_GROUND_DECEL = 0x8000 / 65536;         // Decel(entity, 0x8000)
const HURT_KNOCKBACK_VEL_X = 0x18000 / 65536;     // Q16(1.5)
const HURT_KNOCKBACK_VEL_Y = -0x20000 / 65536;    // -Q16(2)
const HURT_KNOCKBACK_ACCEL_X = 0x200 / 65536;     // 0x200
const HURT_KNOCKBACK_ACCEL_Y = -0x1000 / 65536;   // -0x1000
const DEATH_VEL_X = 0x10000 / 65536;              // Q16(1)
const DEATH_VEL_Y = -0x18000 / 65536;             // -Q16(1.5)
const DEATH_ACCEL_X = 0x200 / 65536;              // 0x200
const DEATH_ACCEL_Y = 0x2000 / 65536;             // Q16(0.125)

// PENDING_ROM: weapon animation and frame hit box.  A short sword in the
// ROM's sprite sheet covers roughly this box; replace from the sheet export.
const ATTACK = { windup: 4, active: 8, total: 18, reach: 26, height: 40, cooldown: 6 };

// PENDING_ROM: PLAYER_STATE_GROUND_HURT ends on PLAYER_ACTION_ANIM_FINISHED
// (player_soma.c:2976-2990) and the frame lengths of sprite scripts 0xE/0x10
// are only in the ROM sprite sheet, which the repository does not carry.
// 16 ticks is the stand-in.  It must stay below GROUND_HURT_HIT_TIMER: the
// ROM's 50 tick SetHitTimer is not the hurt length, it is the window in which
// the player can walk out of the attacker, and a lock equal to it re-hits the
// player on the first free frame and stun-locks on continuous contact.
const HURT_LOCK = 16;

// PENDING_ROM: length of backdash animation 0x15.  The ROM keeps the
// BACKDASHING flag until the animation finishes; this placeholder only decides
// when the flag clears.  The horizontal speed itself decays every tick.
const BACKDASH_FRAMES = 18;

/*
 * Hit immunity by attack type.  sHitTimers (src/data/anim_text_hit_tables.c:
 * 678-680) is { 0, 0, 8, 28, 30, 0, 0, 0, 80, 60, 120, 0 }; the ported enemies
 * use type 8 for contact and type 10 for bone-like projectiles.
 */
const HIT_TIMER_CONTACT = 80;   // sHitTimers[8]
const HIT_TIMER_BONE = 120;     // sHitTimers[10]
const GROUND_HURT_HIT_TIMER = 50; // SetHitTimer(entity, 8, 50) in Soma_Update

export const SOMA_INIT = {
  maxHp: 320,
  maxMp: 80,
  hp: 320,
  mp: 80,
  str: 10,
  con: 12,
  int: 11,
  lck: 9,
  level: 1,
  exp: 0,
};

const LEVEL_UP = {
  hp: 12,
  mp: [5, 5, 6, 8, 10, 11, 12, 12, 13, 13, 13, 14, 15, 16, 16, 16, 17, 18, 19, 20],
  str: [1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 2, 2, 1, 1, 1, 1, 1, 1],
  con: [1, 1, 1, 2, 2, 2, 2, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1],
  int: [1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 1],
};

export function createSoma({ weapon, armor } = {}) {
  const equipmentAttack = weapon ? weapon.attack : 0;
  const equipmentDefense = armor ? armor.defense : 0;
  return {
    px: 0,
    py: 0,
    vx: 0,
    vy: 0,
    accelX: 0,
    accelY: 0,
    facing: 1, // 1 = right, -1 = left (C stores flipX, the inverse)
    onGround: false,
    airTime: 0,
    hp: SOMA_INIT.hp,
    maxHp: SOMA_INIT.maxHp,
    mp: SOMA_INIT.mp,
    maxMp: SOMA_INIT.maxMp,
    level: SOMA_INIT.level,
    exp: SOMA_INIT.exp,
    str: SOMA_INIT.str,
    con: SOMA_INIT.con,
    int: SOMA_INIT.int,
    lck: SOMA_INIT.lck,
    attack: SOMA_INIT.str + equipmentAttack,
    defense: (SOMA_INIT.con >> 1) + equipmentDefense,
    equipmentAttack,
    equipmentDefense,
    gold: 0,
    action: 'idle',
    attackTimer: 0,
    attackCooldown: 0,
    attackHitUids: new Set(),
    backdashTimer: 0,
    invuln: 0, // projection of the longest per-type hit timer
    hurtTimer: 0,
    hurtKind: null, // 'ground' | 'knockback'
    // Per-attack-type immunity countdowns (EntityHit.hitBy/hitTimer).
    hitImmunity: {},
    lastHitSourcePx: 0,
    dead: false,
    deadTimer: 0,
    // Ability souls start empty: the Castle Corridor's ability container
    // (CORRIDOR_05, "Ability soul 1") is the ROM's first one and unlocks
    // ability 0, the backdash checked by TryBackdash.
    abilities: new Set(),
    redSouls: [],
    blueSouls: [],
    yellowSouls: [],
    abilitySouls: [],
    equippedRedSoul: null,
    soulCooldown: 0,
    items: {},
    // enemy contact tracking for the per-attack hit set
    attackFacing: 1,
  };
}

// sSomaStandingBodyBox { x = 250 (-6), y = 224 (-32), width = 12, height = 28 }
// (src/data/soma_probes.c:36); HitBox_UpdatePlayerRects computes
// bottom = top + height (src/engine/hitbox.c:669-673), so the body ends 4 px
// above the feet.
export function somaBox(s) {
  return { x1: s.px - 6, y1: s.py - 32, x2: s.px + 6, y2: s.py - 4 };
}

/* ApplyAccelX (include/player_physics.h:450-461): add accelX to velX and stop
 * on a zero crossing. */
function applyAccelX(s) {
  const old = s.vx;
  const next = old + s.accelX;
  s.vx = next;
  if ((old >= 0 && next < 0) || (old <= 0 && next > 0)) {
    s.vx = 0;
    s.accelX = 0;
  }
}

/* Decel (include/player_physics.h:490-506). */
function decelX(s, k) {
  s.accelX = s.vx < 0 ? k : -k;
  applyAccelX(s);
}

/* GroundControl (include/player_physics.h:530-549): left wins when both
 * directions are held, and the sprite flips on the ground. */
function groundControl(s, dir) {
  if (dir < 0) {
    s.facing = -1;
    s.vx = -MOVE_MAX;
    s.accelX = 0;
    return;
  }
  if (dir > 0) {
    s.facing = 1;
    s.vx = MOVE_MAX;
    s.accelX = 0;
    return;
  }
  s.accelX = s.vx < 0 ? GROUND_DECEL : -GROUND_DECEL;
  applyAccelX(s);
}

/* AirControl (include/player_physics.h:508-528).  Only an airborne entity
 * takes the held-direction branch; unlike GroundControl it does not flip the
 * sprite.  The no-direction branch is the 0x4000 deceleration. */
function airControl(s, dir, max) {
  if (!s.onGround) {
    if (dir < 0) {
      s.vx = -max;
      s.accelX = 0;
      return;
    }
    if (dir > 0) {
      s.vx = max;
      s.accelX = 0;
      return;
    }
  }
  s.accelX = s.vx < 0 ? AIR_DECEL : -AIR_DECEL;
  applyAccelX(s);
}

function heldDir(input) {
  if (input.left) return -1;
  if (input.right) return 1;
  return 0;
}

/* Hit_UpdateTimers (src/engine/hitbox.c:711-733) on the port's per-type
 * countdowns.  s.invuln keeps the engine's projection meaningful. */
function tickHitImmunity(s) {
  let longest = 0;
  for (const key of Object.keys(s.hitImmunity)) {
    const left = s.hitImmunity[key] - 1;
    if (left > 0) {
      s.hitImmunity[key] = left;
      if (left > longest) longest = left;
    } else {
      delete s.hitImmunity[key];
    }
  }
  s.invuln = longest;
}

function syncInvuln(s) {
  let longest = 0;
  for (const key of Object.keys(s.hitImmunity)) {
    if (s.hitImmunity[key] > longest) longest = s.hitImmunity[key];
  }
  s.invuln = longest;
}

/* The hit timer that gates a new hit of the given attack type. */
export function somaIsImmuneTo(s, hitType) {
  return (s.hitImmunity[hitType] | 0) > 0;
}

/* TryBackdash (src/player/player_soma.c:2322-2342). */
function canBackdash(s, input) {
  return Boolean(input.dashPressed)
    && !input.up
    && s.abilities.has(0)
    && s.onGround
    && s.backdashTimer <= 0;
}

function startBackdash(s) {
  s.backdashTimer = BACKDASH_FRAMES;
  s.attackTimer = 0;
  // !flipX (facing right) -> -Q16(3.75).
  s.vx = -s.facing * BACKDASH_VELOCITY;
  s.accelX = 0;
  s.action = 'dash';
}

/* Soma_HandleWeaponAttackInput (src/player/player_soma.c:1657-1687) plus the
 * port's PENDING_ROM attack window. */
function startAttack(s, ctx) {
  s.attackTimer = ATTACK.total;
  s.attackCooldown = ATTACK.total + ATTACK.cooldown;
  s.attackFacing = s.facing;
  s.attackHitUids.clear();
  // The weapon animation replaces the backdash animation; in the ROM the
  // BACKDASHING flag is inert during PLAYER_STATE_WEAPON_ATTACK.
  s.backdashTimer = 0;
  s.action = 'attack';
  ctx.onAttack();
}

/* Soma_HandleJumpInput (src/player/player_soma.c:1408-1489) and
 * Soma_TryAirJump (1369-1401). */
function handleJumpInput(s, input) {
  if (s.attackTimer > 0) return; // PLAYER_ACTION_ANY_ATTACK (1415)
  if (s.onGround || s.airTime <= 3) {
    s.vy = JUMP_VELOCITY;
    s.accelY = 0;
    s.onGround = false;
    s.airTime = 0x10;
    s.action = 'jump';
  } else if (s.abilities.has(2) && !s.airJumpUsed) {
    s.vy = AIR_JUMP_VELOCITY;
    s.accelY = AIR_JUMP_ACCEL_Y;
    s.airJumpUsed = true;
    s.action = 'jump';
  }
}

/* Soma_StartDeath (src/player/player_soma.c:2241-2260).  The ROM recoils
 * backwards relative to flipX: facing right (flipX 0) gives -Q16(1). */
function startDeath(s) {
  s.dead = true;
  s.deadTimer = 0;
  s.hurtTimer = 0;
  s.hurtKind = null;
  s.attackTimer = 0;
  s.backdashTimer = 0;
  s.vx = -s.facing * DEATH_VEL_X;
  s.vy = DEATH_VEL_Y;
  s.accelX = 0;
  s.accelY = DEATH_ACCEL_Y;
  s.action = 'dead';
}

/* Player_UpdateDeath (src/player/player_soma.c:2267-2298): decelerate X by
 * 0x200 and add accelY to Y, both stopping without crossing zero. */
function tickDeath(s, roomH) {
  s.deadTimer += 1;
  s.accelX = s.vx < 0 ? DEATH_ACCEL_X : -DEATH_ACCEL_X;
  const oldX = s.vx;
  s.vx += s.accelX;
  if ((oldX >= 0 && s.vx < 0) || (oldX <= 0 && s.vx > 0)) {
    s.vx = 0;
    s.accelX = 0;
  }
  const oldY = s.vy;
  s.vy += s.accelY;
  if ((oldY >= 0 && s.vy < 0) || (oldY <= 0 && s.vy > 0)) {
    s.vy = 0;
    s.accelY = 0;
  }
  if (s.vy > MAX_FALL) s.vy = MAX_FALL;
  s.px += s.vx;
  s.py += s.vy;
  if (s.py >= roomH) {
    s.py = roomH;
    s.vy = 0;
    s.accelY = 0;
  }
  s.action = 'dead';
}

/*
 * One 60 Hz tick.  `input` uses held booleans plus the edge flags
 * jumpPressed / attackPressed / dashPressed / soulPressed, which the engine
 * derives from the previous frame's input.
 */
export function tickSoma(s, input, ctx) {
  const { roomH, platforms } = ctx;

  if (s.dead) {
    tickDeath(s, roomH);
    return;
  }

  tickHitImmunity(s);
  if (s.attackCooldown > 0) s.attackCooldown -= 1;
  if (s.soulCooldown > 0) s.soulCooldown -= 1;
  // PENDING_ROM: the backdash flag lives for the animation's length.
  if (s.backdashTimer > 0) s.backdashTimer -= 1;

  const wasHurt = s.hurtKind !== null;
  const wasAttacking = s.attackTimer > 0;

  if (wasHurt) {
    if (s.hurtKind === 'ground') {
      // Soma_UpdateGroundHurt (2976-2990): Decel(entity, 0x8000) then leave
      // when the animation finishes.  HURT_LOCK is the animation placeholder.
      decelX(s, HURT_GROUND_DECEL);
      s.hurtTimer -= 1;
      if (s.hurtTimer <= 0) s.hurtKind = null;
    } else {
      // Soma_UpdateKnockback (1694-1737): add the stored accelX and stop on a
      // zero crossing; the state ends when the airborne flag clears, with no
      // timer of its own.
      applyAccelX(s);
      if (s.onGround) s.hurtKind = null;
    }
  } else if (wasAttacking) {
    // PLAYER_STATE_WEAPON_ATTACK (2773-2809): AirControl + ApplyAccelX.
    // Horizontal control is not disabled: on the ground the 0x4000
    // deceleration keeps the running inertia, in the air held left/right
    // snap velX to +-0x18000.
    airControl(s, heldDir(input), MOVE_MAX);
    // The animation-finished branch comes first in the ROM; while the
    // placeholder attack timer is still running, a new backdash cancels the
    // attack (2802-2806).  Movement for this tick was already applied above.
    if (canBackdash(s, input)) startBackdash(s);
  } else {
    // PLAYER_STATE_NORMAL (2681-2772): TryBackdash (2721) runs before
    // horizontal control, and a backdash uses its own 0x2800 deceleration
    // (2747-2761).
    if (canBackdash(s, input)) startBackdash(s);
    if (s.backdashTimer > 0) {
      s.accelX = s.vx < 0 ? BACKDASH_DECEL : -BACKDASH_DECEL;
      applyAccelX(s);
    } else {
      groundControl(s, heldDir(input));
    }

    // Soma_HandleWeaponAttackInput (2767) runs before Soma_HandleJumpInput
    // (2769); HandleJumpInput returns under ANY_ATTACK (1415), so a jump and
    // an attack pressed on the same tick only produce the attack.
    if (input.attackPressed && s.attackTimer <= 0 && s.attackCooldown <= 0) {
      startAttack(s, ctx);
    }
    if (s.attackTimer <= 0 && input.jumpPressed) {
      handleJumpInput(s, input);
    }
  }

  // Soma_UpdateJumpControl (1496-1529).  The hurt states only call
  // Soma_UpdateVerticalMovement, so release/held jump control is skipped.
  if (!wasHurt && !s.onGround) {
    if (s.vy < JUMP_RELEASE_VEL && !input.jump) {
      s.vy = JUMP_RELEASE_VEL;
      s.accelY = FALL_ACCEL_MIN;
    }
    if (s.vy >= -0x1bfff / 65536 && s.vy <= 0x1fff / 65536 && input.jump) {
      s.accelY -= 0x800 / 65536;
      if (s.accelY < FALL_ACCEL_MIN) s.accelY = FALL_ACCEL_MIN;
    }
  }

  if (s.attackTimer > 0) {
    s.attackTimer -= 1;
    if (s.attackTimer <= 0) s.action = 'idle';
  }

  // Red soul cast (Soma_CastEquippedRedSoul).
  if (input.soulPressed && !wasHurt && s.soulCooldown <= 0) {
    castRedSoul(s, ctx);
  }

  // Vertical movement (Soma_UpdateVerticalMovement):
  //   if (velY <= 0x1FFF) velY += Q16(0.125);
  //   velY += 0x1A00;
  //   if (velY > 0) { velY += accelY; accelY += 0x400; cap at 0x1000 }
  if (!s.onGround) {
    // The airborne branch of Soma_UpdateVerticalMovement clears
    // PLAYER_ACTION_BACKDASHING (1240-1242), so a jump or a ledge ends the
    // dash even before the animation would.
    s.backdashTimer = 0;
    if (s.vy <= 0x1fff / 65536) s.vy += PRE_FALL_DRIFT;
    s.vy += GRAVITY;
    if (s.vy > 0) {
      s.vy += s.accelY;
      s.accelY += FALL_ACCEL_STEP;
      if (s.accelY > FALL_ACCEL_MAX) s.accelY = FALL_ACCEL_MAX;
    }
    if (s.vy > MAX_FALL) s.vy = MAX_FALL;
    if (s.airTime <= 0xf) s.airTime += 1;
  } else {
    s.vy = 0;
    s.accelY = 0;
  }

  // Integrate.  The ROM applies velX before velY and then resolves collision.
  // Side edges are not clamped here: the engine tests them for a room
  // transition and only clamps when there is no neighbour on that side.
  s.px += s.vx;
  s.py += s.vy;

  // Floor and one-way platforms.  With the BG tilemap missing, the room's
  // bottom edge stands in for the collision map (PENDING_ROM).
  const previousY = s.py - s.vy;
  let landed = false;
  if (s.py >= roomH) {
    s.py = roomH;
    landed = true;
  }
  if (!landed && s.vy >= 0) {
    for (const platform of platforms) {
      if (Math.abs(s.px - platform.px) > platform.halfWidth + 6) continue;
      const top = platform.py;
      if (previousY <= top + 0.01 && s.py >= top) {
        s.py = top;
        landed = true;
        break;
      }
    }
  }
  if (landed) {
    if (!s.onGround) {
      s.onGround = true;
      s.airTime = 0;
      s.airJumpUsed = false;
      s.action = 'idle';
      ctx.onLand();
    }
    s.vy = 0;
    s.accelY = 0;
  } else if (s.py < roomH) {
    s.onGround = false;
  }

  // Animation state for the renderer.
  if (s.hurtKind !== null) s.action = 'hurt';
  else if (s.attackTimer > 0) s.action = 'attack';
  else if (s.backdashTimer > 0) s.action = 'dash';
  else if (!s.onGround) s.action = s.vy < 0 ? 'jump' : 'fall';
  else if (Math.abs(s.vx) > 0.05) s.action = 'run';
  else s.action = 'idle';

  // Attack hit window (the sprite frame's attack box).
  if (somaAttackActive(s)) ctx.onAttackActive(s);
}

// True during the windup..windup+active frames, the window in which the
// weapon's attack box is live.
export function somaAttackActive(s) {
  if (s.attackTimer <= 0) return false;
  const elapsed = ATTACK.total - s.attackTimer;
  return elapsed >= ATTACK.windup && elapsed < ATTACK.windup + ATTACK.active;
}

export function somaAttackBox(s) {
  const dir = s.attackFacing || s.facing;
  const x1 = dir > 0 ? s.px : s.px - ATTACK.reach;
  const x2 = dir > 0 ? s.px + ATTACK.reach : s.px;
  return { x1, y1: s.py - ATTACK.height, x2, y2: s.py - 2, dir };
}

/*
 * Player_ApplyContactDamage + the damage-reaction switch in Soma_Update.
 *
 * `source` is { attack, px, reaction, hitType }: the attack value, the
 * attacker's room x, the ROM hitReaction (0 = normal contact, 1 = knockback,
 * 2 = no reaction, 3 = impulse knockback) and the hitbox type that indexes
 * sHitTimers (8 for enemy contact, 10 for bone-like projectiles).  Fields
 * missing from older call sites use the Entity_OnPlayerContactDamage defaults
 * (type 8, reaction 0).
 */
export function hurtSoma(s, source, ctx) {
  if (s.dead || ctx.phase !== 'playing') return null;
  const hitType = Number.isInteger(source.hitType) ? source.hitType : 8;
  if (somaIsImmuneTo(s, hitType)) return null;

  const damage = contactDamageToPlayer(source.attack, s.defense, {
    resistances: 0,
    attributes: 0,
  });
  s.hp = Math.max(0, s.hp - damage);
  s.lastHitSourcePx = Number.isFinite(source.px) ? source.px : s.px;

  let reaction = Number.isInteger(source.reaction) ? source.reaction : 0;
  // Player_ApplyContactDamage (player_core.c:453-456): a reaction-0 hit for
  // more than a quarter of max HP is promoted to the knockback reaction.
  if (reaction === 0 && damage > (s.maxHp >> 2)) reaction = 1;

  // The successful hit records its attack type in the target's hit block
  // (AddHit -> sHitTimers[type] + 1; the +1 is consumed by the same frame's
  // Hit_UpdateTimers, leaving the table value).
  if (hitType === 8) s.hitImmunity[8] = HIT_TIMER_CONTACT;
  else if (hitType === 10) s.hitImmunity[10] = HIT_TIMER_BONE;

  // Soma_Update (2554-2560): death is resolved before the reaction switch.
  if (s.hp <= 0) {
    startDeath(s);
    syncInvuln(s);
    return { damage, hp: 0, dead: true };
  }

  if (reaction === 0 && s.onGround) {
    // Grounded reaction 0: PLAYER_STATE_GROUND_HURT (2621-2641).  The 50
    // frame type-8 timer from SetHitTimer(entity, 8, 50) overrides the 80
    // frame table value.
    s.hurtKind = 'ground';
    s.hurtTimer = HURT_LOCK;
    s.attackTimer = 0;
    s.backdashTimer = 0;
    s.vy = 0;
    s.accelY = 0;
    s.action = 'hurt';
    s.hitImmunity[8] = GROUND_HURT_HIT_TIMER;
  } else if (reaction !== 2) {
    // PLAYER_STATE_KNOCKBACK (2642-2670): away from hitSourceX at Q16(1.5)
    // with a 0x200 counter acceleration, lifted at Q16(2) with accelY
    // -0x1000; the state is airborne.
    const away = s.px < s.lastHitSourcePx ? -1 : 1;
    s.vx = away * HURT_KNOCKBACK_VEL_X;
    s.accelX = -away * HURT_KNOCKBACK_ACCEL_X;
    s.vy = HURT_KNOCKBACK_VEL_Y;
    s.accelY = HURT_KNOCKBACK_ACCEL_Y;
    s.onGround = false;
    s.hurtKind = 'knockback';
    s.hurtTimer = 0; // landing ends this state; no timer (player_soma.c:1718)
    s.attackTimer = 0;
    s.backdashTimer = 0;
    s.action = 'hurt';
  }
  // reaction 2 (2607): damage and hit immunity apply, but no reaction state.

  syncInvuln(s);
  return { damage, hp: s.hp, dead: s.dead };
}

/* Player_ApplyEarnedLevels: +12 max HP, the MP/stat gain row every 5 levels,
 * and +1 LCK per level (src/player/player_level.c:122-135). */
export function gainExperience(s, amount) {
  s.exp = Math.min(99999999, s.exp + Math.max(0, Math.trunc(amount)));
  let gained = 0;
  while (s.level < 99) {
    const next = (s.level + 1) * (s.level + 2) * (3 * (s.level + 1) + 8);
    if (next > s.exp) break;
    const row = Math.trunc(s.level / 5);
    s.maxHp += LEVEL_UP.hp;
    s.maxMp += LEVEL_UP.mp[Math.min(row, LEVEL_UP.mp.length - 1)];
    s.str += LEVEL_UP.str[Math.min(row, LEVEL_UP.str.length - 1)];
    s.con += LEVEL_UP.con[Math.min(row, LEVEL_UP.con.length - 1)];
    s.int += (s.level & 3) ? LEVEL_UP.int[Math.min(row, LEVEL_UP.int.length - 1)] : 1;
    s.lck += 1;
    s.level += 1;
    gained += 1;
  }
  if (gained) {
    s.attack = s.str + s.equipmentAttack;
    s.defense = (s.con >> 1) + s.equipmentDefense;
  }
  return gained;
}

/* Soma_CastEquippedRedSoul.  The MP cost and base attack are sSomaRedSoulInfo
 * fields; the launch velocity is sRedSoulShotInfo[param] in 16.16. */
function castRedSoul(s, ctx) {
  if (s.equippedRedSoul === null) return;
  const info = ctx.redSouls.find((row) => row.index === s.equippedRedSoul);
  if (!info) return;
  const cost = Math.max(0, info.mpCost | 0);
  if (s.mp < cost) return;
  s.mp -= cost;
  s.soulCooldown = 30;
  const shot = ctx.redShots.find((row) => row.index === (info.param | 0)) || ctx.redShots[0] || null;
  const power = playerAttackPower(5, s, info);
  const dir = s.facing;
  const vx = ((shot ? shot.velX : 0x10000) / 65536) * dir;
  const vy = (shot ? shot.velY : -0x20000) / 65536;
  const gravity = (shot ? shot.accelY : 0x2000) / 65536;
  ctx.onSoulCast({
    soulIndex: s.equippedRedSoul,
    name: info.name || 'Red Soul',
    px: s.px + dir * 10,
    py: s.py - 20,
    vx,
    vy,
    gravity,
    damage: power,
    // RedSoulInfo.attackAttributes (0x0C), read by ResolveDamage's flags & 8
    // branch (src/engine/enemy_common.c:790-796).
    attributes: info.attackAttributes | 0,
    ttl: 120,
  });
}
