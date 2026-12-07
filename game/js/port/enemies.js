/*
 * Enemy behaviour ported from the decompiled C, in room pixels.
 *
 * The original spawns every entity from RoomEntityRecord through
 * sEnemyData[entityId].updateFunc (src/engine/room_entities.c:175).  This
 * module keeps the same split: createEnemy() corresponds to the enemy's
 * create function (EnemyZombieCreate / EnemyBatCreate / EnemySkeletonCreate)
 * and tickEnemy() to its update function.
 *
 * Coordinate convention matches the ROM: px is the entity's centre, py is its
 * feet, +y points down, the origin is the room's top-left corner.
 *
 * Implemented enemies (Castle Corridor slice):
 *   Zombie         src/enemy/zombie.c     emerge / walk / stop / sink, plus the
 *                                         hidden spawner that maintains a
 *                                         population
 *   Bat            src/enemy/bat.c        wait on the ceiling / drop / approach
 *                                         / swoop
 *   Skeleton       src/enemy/skeleton.c   patrol / combat movement / idle /
 *                                         throw (create in ghost_dancer.c:373)
 *   Winged Skeleton game/js/port/enemies/winged_skeleton.js
 *   Killer Doll     game/js/port/enemies/killer_doll.js
 *   Zombie Officer  game/js/port/enemies/zombie_officer.js
 *   Merman          game/js/port/enemies/merman.js
 *
 * The four later enemies live in their own modules and expose create / tick /
 * box functions; createEnemy() marks them with customTick (tickEnemy delegates
 * to it instead of the built-in dispatcher) and keepDeathState (damageEnemy
 * leaves hp <= 0 enemies alive so their own death state machine can finish).
 *
 * Any other enemy is reported as unported by the engine instead of being
 * given invented behaviour.
 *
 * Hit box sizes and animation frame counts live in the ROM's sprite sheets
 * (graphics resources), which this repository does not carry.  The values in
 * BOX/ANIM below are marked PENDING_ROM and live in one place so they can be
 * replaced by the exported sheet data later.
 */

import {
  createWingedSkeleton,
  tickWingedSkeleton,
} from './enemies/winged_skeleton.js';
import {
  createKillerDoll,
  tickKillerDoll,
} from './enemies/killer_doll.js';
import {
  createZombieOfficer,
  tickZombieOfficer,
} from './enemies/zombie_officer.js';
import {
  createMerman,
  tickMerman,
} from './enemies/merman.js';

export const PORTED_ENEMIES = new Set([
  'Zombie',
  'Bat',
  'Skeleton',
  'Winged Skeleton',
  'Killer Doll',
  'Zombie Officer',
  'Merman',
]);

const BOX = {
  Zombie: { w: 16, h: 34 },
  Bat: { w: 14, h: 12 },
  Skeleton: { w: 16, h: 38 },
};

// PENDING_ROM: animation lengths come from the sprite sheets.
const ANIM = {
  zombieEmerge: 45,
  zombieSink: 40,
  // PENDING_ROM: frames between WalkVelocity re-applications (the C calls it
  // whenever Anim_Update starts a new frame; animTimer is a u8 decremented by
  // Anim_Update itself, so only the real sprite sheets give the exact length).
  zombieWalkBeat: 8,
  skeletonThrowWindup: 18,
  skeletonThrowRelease: 12,
};

// Enemy fragment-death timers set by the OnHit handlers (not PENDING_ROM):
// Zombie_OnHit zombie.c:389 (0x28), Bat_UpdateDeath bat.c:236 (0x40),
// Skeleton_UpdateDeath skeleton.c:391 (0xFF; --timer == 0xFF wraps, i.e. the
// deletion request fires on the 256th decrement).
const DEATH_TIMERS = {
  Zombie: 0x28,
  Bat: 0x40,
  Skeleton: 0xff,
};

// Skeleton ext.skeleton.flags (include/structs/entity_work.h:1879-1883).
const SKELETON_FLAG_LINKED_PART = 1;
const SKELETON_FLAG_LINKED_THROW = 2;
const SKELETON_FLAG_ATTACHED_PART = 4;
const SKELETON_FLAG_FLOURISH = 0x20;

const Q = 65536;

export function createEnemy(record, template, room, player) {
  const px = Number(record.x) || 0;
  const py = Number(record.y) || 0;
  const base = {
    uid: record.uid,
    kind: record.entityId,
    name: record.name,
    template: template || null,
    px,
    py,
    vx: 0,
    vy: 0,
    accelX: 0,
    accelY: 0,
    flipX: false,
    // RoomEntity_Spawn (src/engine/room_entities.c:203-209) faces the entity
    // by its X relative to the player.  The engine does not pass the player to
    // createEnemy yet, so the first tick fills this in from ctx.player.
    initializedFlip: false,
    hp: template ? template.hp : 1,
    maxHp: template ? template.hp : 1,
    defense: template ? template.defense : 0,
    attack: template ? template.attack : 1,
    hitFlash: 0,
    invuln: 0,
    state: 'idle',
    sub: 0,
    stage: 0,
    timer: 0,
    animTimer: 0,
    dead: false,
    deadTimer: 0,
    hidden: false,
    spawnParam0: record.spawnParam0 || 0,
    spawnParam1: record.spawnParam1 || 0,
    homeX: px,
    box: BOX[record.name] || { w: 16, h: 16 },
    roomW: room.pixelWidth,
    roomH: room.pixelHeight,
  };

  let e = null;
  if (record.name === 'Zombie') {
    e = createZombie(base);
  } else if (record.name === 'Bat') {
    e = createBat(base);
  } else if (record.name === 'Skeleton') {
    e = createSkeleton(base);
  } else if (record.name === 'Winged Skeleton') {
    e = createWingedSkeleton(record, template, room);
    e.customTick = tickWingedSkeleton;
    e.keepDeathState = true;
  } else if (record.name === 'Killer Doll') {
    e = createKillerDoll(record, template, room);
    e.customTick = tickKillerDoll;
    e.keepDeathState = true;
  } else if (record.name === 'Zombie Officer') {
    e = createZombieOfficer(record, template, room);
    e.customTick = tickZombieOfficer;
    e.keepDeathState = true;
  } else if (record.name === 'Merman') {
    e = createMerman(record, template, room);
    e.customTick = tickMerman;
    e.keepDeathState = true;
  }
  if (!e) return null;

  if (player && Number.isFinite(Number(player.px))) {
    e.flipX = e.px < Number(player.px);
    e.initializedFlip = true;
  } else if (e.initializedFlip === undefined) {
    e.initializedFlip = false;
  }
  return e;
}

/* ------------------------------------------------------------------------- */
/* Zombie — src/enemy/zombie.c                                               */
/* ------------------------------------------------------------------------- */

// Entity_MoveWithCollision is called with a wall offset of 8 (zombie.c:236);
// without the BG tilemap the room sides stand in for the collision walls.
const ZOMBIE_ROOM_MARGIN = 8;

function createZombie(e) {
  if (e.spawnParam1 !== 0) {
    // EnemyZombieCreate zombie.c:144-151: spawnParam1 != 0 turns the record
    // into the hidden controller that keeps spawnParam0 zombies alive
    // (ZOMBIE_STATE_SPAWNER, HIT_NO_DAMAGE | HIT_NO_ATTACK).
    e.state = 'zombieSpawner';
    e.hidden = true;
    e.contactEnabled = false;
    e.childCount = 0;
    return e;
  }
  // EnemyZombieCreate zombie.c:158-176: emergence animation, then
  // flipX = Entity_IsTargetRight (handled by createEnemy / first tick).
  e.state = 'zombieEmerge';
  e.timer = ANIM.zombieEmerge;
  e.sub = 0;
  e.contactEnabled = false;
  return e;
}

// WalkVelocity (zombie.c:194-200): velX = flipX ? Q16(2) : -Q16(2),
// velY = Q16(1), accelY = 0x2800.
function zombieWalkVelocity(e) {
  e.vx = e.flipX ? 2 : -2;
  e.vy = 1;
  e.accelY = 0x2800 / Q;
}

// EntityDampVelocityX(entity, 4) (entity_common.c:971-974):
// velX = velX * 3 / 4, using the C's 16.16 integer arithmetic (truncating).
function zombieDampVelocityX(e) {
  const raw = Math.round(e.vx * Q);
  e.vx = Math.trunc((raw * 3) / 4) / Q;
}

// BeginSinking (zombie.c:201-208): restore the pre-move position and enter
// ZOMBIE_WALK_STOP with timer 0 before the 60-tick pause and the sink.
function zombieBeginStop(e, previousX, previousY) {
  e.state = 'zombieStop';
  e.px = previousX;
  e.py = previousY;
  e.timer = 0;
  e.animTimer = 0;
}

// EnemyZombieUpdate FRAGMENT_DEATH zombie.c:84-92: any child removal
// decrements the controller's live count.
function zombieRetireChild(e) {
  if (e.spawner && !e.spawnerRetired && e.spawner.state === 'zombieSpawner') {
    e.spawnerRetired = true;
    if (e.spawner.childCount > 0) e.spawner.childCount -= 1;
  }
}

function tickZombie(e, ctx) {
  const player = ctx.player || null;
  const cameraPx = Number.isFinite(ctx.cameraPx) ? ctx.cameraPx : 0;
  const cameraPy = Number.isFinite(ctx.cameraPy) ? ctx.cameraPy : 0;
  const rng = ctx.rng;

  // EnemyZombieUpdate zombie.c:63-72: a child outside the margin-4 screen
  // window (sOffscreenMargins[4] = {48, 48}) enters fragment death with
  // hp = 0 and pays no reward.  The spawner itself is exempt.
  if (e.state !== 'zombieSpawner' && !e.dead) {
    const screenX = e.px - cameraPx;
    const screenY = e.py - cameraPy;
    if (screenX < -48 || screenX > 288 || screenY < -48 || screenY > 208) {
      zombieRetireChild(e);
      e.hp = 0;
      e.dead = true;
      e.deadTimer = 1;
      e.contactEnabled = false;
      return;
    }
  }

  switch (e.state) {
    case 'zombieSpawner': {
      // Zombie spawner zombie.c:98-125: one-in-32 chance per frame and the
      // child appears in screen space 0..239 (scrollWithBg), at least 32 px
      // from the player.  The C rejection loop has no retry cap.
      e.contactEnabled = false;
      if ((rng() & 31) === 0 && e.childCount < e.spawnParam0) {
        let screenX;
        if (player) {
          // The C compares the player's screen posX with the candidate.
          const playerScreenX = player.px - cameraPx;
          do {
            screenX = rng() % 240;
          } while (Math.abs(playerScreenX - screenX) <= 0x20);
        } else {
          screenX = rng() % 240;
        }
        const child = createEnemy({
          uid: ctx.nextUid(),
          entityId: e.kind,
          name: 'Zombie',
          x: cameraPx + screenX, // screen 0..239 + bg scroll = room pixels
          y: e.py,
          spawnParam0: 0,
          spawnParam1: 0,
        }, e.template, { pixelWidth: e.roomW, pixelHeight: e.roomH }, player);
        if (child) {
          child.spawner = e;
          e.childCount += 1;
          ctx.spawnEnemy(child);
        }
      }
      return;
    }

    case 'zombieEmerge':
      // Zombie_UpdateEmergingWalkingSinking ZOMBIE_WALK_EMERGE
      // (zombie.c:218-227): wait for the animation, then WalkVelocity and a
      // (rng & 511) + 600 walk timer.
      if (--e.timer <= 0) {
        e.state = 'zombieWalk';
        // Zombie_UpdateEmergingWalkingSinking picks walk animation 1 or 4
        // with rng & 1 (zombie.c:222-223).  Only the sprite script differs,
        // but the draw belongs to the shared RNG stream.
        e.emergeVariant = rng() & 1;
        zombieWalkVelocity(e);
        e.timer = (rng() & 511) + 600;
        e.animTimer = 0;
      }
      break;

    case 'zombieWalk': {
      // ZOMBIE_WALK_WALK (zombie.c:228-300):
      //   if (animTimer == 0) WalkVelocity();
      //   EntityDampVelocityX(entity, 4);
      //   Entity_MoveWithCollision(...);
      //   ... wall / slope / timer -> BeginSinking
      const previousX = e.px;
      const previousY = e.py;
      if (e.animTimer === 0) {
        zombieWalkVelocity(e);
        e.animTimer = ANIM.zombieWalkBeat;
      }
      e.animTimer -= 1;
      zombieDampVelocityX(e);
      e.px += e.vx;
      // The vertical half of Entity_MoveWithCollision lands on the BG floor,
      // which the placeholder room floor stands in for.
      if (e.px < ZOMBIE_ROOM_MARGIN || e.px > e.roomW - ZOMBIE_ROOM_MARGIN) {
        zombieBeginStop(e, previousX, previousY);
        break;
      }
      if (e.timer-- <= 0) { // C post-decrement (zombie.c:249)
        zombieBeginStop(e, previousX, previousY);
        break;
      }
      break;
    }

    case 'zombieStop':
      // ZOMBIE_WALK_STOP (zombie.c:301-309): timer post-increment, > 59, i.e.
      // 60 updates before Anim_StartIndexed(2) and the sink.
      if (e.timer++ > 59) {
        e.state = 'zombieSink';
        e.timer = ANIM.zombieSink;
      }
      break;

    case 'zombieSink':
      // ZOMBIE_WALK_SINK (zombie.c:310-317): wait for animation 2, then enter
      // FRAGMENT_DEATH with hp = 0 and timer = 1 (no reward drop).
      if (--e.timer <= 0) {
        zombieRetireChild(e);
        e.dead = true;
        e.deadTimer = 1;
      }
      break;

    default:
      break;
  }

  // HIT_NO_ATTACK is set in EMERGE and SINK only (zombie.c:133-136); the walk
  // and stop states keep the contact boxes enabled.
  e.contactEnabled = !e.hidden
    && (e.state === 'zombieWalk' || e.state === 'zombieStop');
}

/* ------------------------------------------------------------------------- */
/* Bat — src/enemy/bat.c                                                     */
/* ------------------------------------------------------------------------- */

// Entity_FaceTarget (enemy_common.c:966-973): keep the facing when X matches.
function faceTarget(e, player) {
  if (!player) return;
  if (player.px !== e.px) e.flipX = e.px < player.px;
}

// Bat_IsTargetBelow (bat.c:300-307): width x height rectangle whose top edge
// is the bat's feet, centred on the bat's X.
function batTargetBelow(e, player, width, height) {
  if (!player) return false;
  const left = Math.trunc(e.px) - (width >> 1);
  const top = Math.trunc(e.py);
  return player.px >= left && player.px <= left + width
    && player.py >= top && player.py <= top + height;
}

function createBat(e) {
  // EnemyBatCreate (bat.c:44-81) snaps the bat to the ceiling; without the BG
  // tilemap the spawn point itself stands in for the ceiling hook
  // (PENDING_ROM).  Entity_EnableBoxes (bat.c:79) enables the contact boxes
  // immediately, including while waiting.
  e.state = 'batWait';
  e.sub = 0;
  e.stage = 0;
  e.bobPhase = 0;
  e.timer = 0;
  e.contactEnabled = true;
  return e;
}

function tickBat(e, ctx) {
  const player = ctx.player || null;
  const cameraPx = Number.isFinite(ctx.cameraPx) ? ctx.cameraPx : 0;

  if (!player) {
    e.contactEnabled = true;
    return;
  }

  if (e.state === 'batWait') {
    // Bat_UpdateWaiting (bat.c:87-99): face the target every frame, then wake
    // once the target is inside both the 0xE0 x 0xA0 and 0xC0 x 0x70 boxes.
    faceTarget(e, player);
    const wide = batTargetBelow(e, player, 0xe0, 0xa0);
    if (!wide && typeof ctx.rng === 'function') {
      // Bat_UpdateWaiting only consumes this roll outside the 0xE0 x 0xA0
      // box; it selects the wake animation and never starts the drop
      // (bat.c:98-108).
      ctx.rng();
    }
    if (!wide || !batTargetBelow(e, player, 0xc0, 0x70)) {
      e.contactEnabled = true;
      return;
    }
    e.state = 'batDrop';
    e.stage = 0;
    e.timer = 0x20;
    // The C changes state in Bat_UpdateWaiting and runs the first flight
    // update on the next tick; the velocities below are therefore still zero
    // until the drop stage runs.  Keeping the same tick here (instead of
    // returning) matches "the drop integrates on the frame it starts".
  }

  if (e.state === 'batDrop') {
    // BAT_FLIGHT_DROP (bat.c:144-164).
    if (e.stage === 0) {
      faceTarget(e, player); // bat.c:151
      // velX = Q16(0.5), set from facing, then negated (bat.c:149-153).
      e.vx = e.flipX ? -0.5 : 0.5;
      e.vy = 0.125; // Q16(0.125)
      e.accelX = 0;
      e.accelY = 0;
      e.stage = 1;
    }
    // (u8)--timer == 0xFF (bat.c:158): 0x20 counts down through 1, 0 and
    // wraps to 0xFF on the 33rd decrement.
    e.timer = (e.timer - 1) & 0xff;
    if (e.timer === 0xff) {
      e.state = 'batApproach';
      e.stage = 0;
    }
  } else if (e.state === 'batApproach') {
    // BAT_FLIGHT_APPROACH (bat.c:166-185).
    if (e.stage === 0) {
      // velX = Q16(0.375) through Entity_SetVelocityXFromFacing
      // (entity_common.c:1657-1663): +0.375 when flipX, else -0.375.
      e.vx = e.flipX ? 0.375 : -0.375;
      e.vy = 0.375;
      e.stage = 1;
    }
    if (Math.abs(Math.trunc(player.py) - Math.trunc(e.py)) <= 0x27) {
      e.state = 'batSwoop';
      e.stage = 0;
    }
  } else if (e.state === 'batSwoop') {
    // BAT_FLIGHT_SWOOP (bat.c:187-210).
    if (e.stage === 0) {
      e.vx = e.flipX ? 0.75 : -0.75; // Q16(0.75), negated when !flipX
      e.vy = 0x200 / Q;
      e.accelX = (e.flipX ? 1 : -1) * (0x50 / Q);
      e.accelY = 0x25 / Q;
      e.bobPhase = 0;
      e.stage = 1;
    }
    e.py += Math.sin((e.bobPhase / Q) * Math.PI * 2) / 4; // Sin(bobPhase)/4
    e.bobPhase = (e.bobPhase + 0x200) & 0xffff;
    // bat.c:206-208 compares the screen X against velX.part16 - 0x28 ..
    // + 0xF0; velX is below 1 px/tick here, so the window is -40..240 in
    // screen space, i.e. camera-relative in room pixels.
    const screenX = e.px - cameraPx;
    if (screenX < -0x28 || screenX > 0xf0) {
      e.dead = true;
      e.deadTimer = 0;
      e.contactEnabled = false;
      return;
    }
  }

  // Bat_UpdateFlight integration (bat.c:213-216).
  e.px += e.vx;
  e.py += e.vy;
  e.vx += e.accelX;
  e.vy += e.accelY;
  e.contactEnabled = true; // Entity_EnableBoxes keeps the boxes live.
}

/* ------------------------------------------------------------------------- */
/* Skeleton — src/enemy/skeleton.c (create in ghost_dancer.c:373)            */
/* ------------------------------------------------------------------------- */

function s16(value) {
  return (value << 16) >> 16;
}

// Entity_IsTargetInCenteredBox (enemy_common.c:1158-1175) /
// Target_IsNearEntity (entity_common.c:1776-1787): a width x height box
// centred on the entity; Entity_IsInRect (entity_motion.c:305-316) includes
// the far edges.
function targetInCenteredBox(e, player, width, height) {
  if (!player) return false;
  const left = Math.trunc(e.px) - (width >> 1);
  const top = Math.trunc(e.py) - (height >> 1);
  return player.px >= left && player.px <= left + width
    && player.py >= top && player.py <= top + height;
}

function createSkeleton(e) {
  // EnemySkeletonCreate (ghost_dancer.c:373-436): patrol range homeX +- 0x20,
  // Entity_EnableBoxes, and both branches of the final random check put the
  // skeleton in SKELETON_STATE_COMBAT_MOVEMENT (lines 430-433).
  e.state = 'skelCombat';
  e.sub = 0;
  e.stage = 0;
  e.timer = 0;
  e.walkSpeed = 0x8000 / Q;
  e.cooldown = 0;
  e.throwUrge = 0;
  e.skeletonFlags = SKELETON_FLAG_LINKED_PART | SKELETON_FLAG_ATTACHED_PART;
  e.homeX = e.px;
  e.patrolLeft = e.px - 0x20;
  e.patrolRight = e.px + 0x20;
  e.contactEnabled = true;
  return e;
}

function skeletonWalk(e) {
  // Entity_Walk (entity_common.c:362-415): velX = speed when flipX, else
  // -speed; restore the position when the walk is blocked.
  const previousX = e.px;
  e.px += e.flipX ? e.walkSpeed : -e.walkSpeed;
  if (e.px < 8 || e.px > e.roomW) {
    e.px = previousX;
  }
}

function tickSkeletonPatrol(e, player) {
  // Skeleton_UpdatePatrol (skeleton.c:81-123).
  if (e.sub === 0) {
    e.sub = 1; // Anim_StartIndexed(entity, 1, 0, 1)
    return;
  }
  const x = Math.trunc(e.px);
  const distance = s16(e.homeX - x);
  if (e.flipX) {
    if (s16(e.patrolRight) < x || distance < -40) e.flipX = false;
  } else if (s16(e.patrolLeft) > x || distance > 40) {
    e.flipX = true;
  }

  // Entity_Walk(entity, 0x6000, ...) then Entity_ClampXToRoom(entity, 1):
  // 8 px inset on the left, the room edge on the right.
  e.px += e.flipX ? 0x6000 / Q : -0x6000 / Q;
  let blocked = false;
  if (e.px < 8) {
    e.px = 8;
    blocked = true;
  } else if (e.px > e.roomW) {
    e.px = e.roomW;
    blocked = true;
  }
  if (blocked) e.flipX = !e.flipX;

  if (targetInCenteredBox(e, player, 512, 128)) {
    e.vx = 0;
    e.state = 'skelCombat';
    e.stage = 0;
    e.sub = 0;
  }
}

function tickSkeletonCombat(e, player, rng) {
  // Skeleton_UpdateCombatMovement (skeleton.c:129-258).  The C falls through
  // subStates 0 -> 1 -> 2 in one update.
  if (!player) return;

  if (e.sub === 0) {
    // Vertical > 0x40 and horizontal > 0x200 sends the skeleton back to
    // patrol (skeleton.c:140-156).
    const dy = Math.abs(s16(Math.trunc(e.py) - Math.trunc(player.py)));
    if (dy > 0x40) {
      const dx = Math.abs(s16(Math.trunc(e.px) - Math.trunc(player.px)));
      if (dx > 0x200) {
        e.state = 'skelPatrol';
        e.stage = 0;
        e.sub = 0;
        return;
      }
    }
    rng(); // RandomNumberGenerator() % 32 (discarded, skeleton.c:157)
    e.cooldown = 1; // skeleton.c:160
    e.sub = 1;
    e.stage = 0;
  }

  if (e.sub === 1) {
    faceTarget(e, player); // skeleton.c:164
    e.walkSpeed = 0x8000 / Q; // skeleton.c:165
    if (!e.flipX) e.vx = -e.vx; // skeleton.c:166-167
    // skeleton.c:168: Entity_IsTargetInCenteredBox(rng() % 64 + 0x80, 0x80)
    const boxWidth = (rng() % 64) + 0x80;
    if (targetInCenteredBox(e, player, boxWidth, 0x80)) {
      e.walkSpeed = -e.walkSpeed;
    }
    e.timer = (rng() % 8) + 1; // skeleton.c:182
    e.sub = 2;
    e.stage = 0;
  }

  if (e.sub === 2) {
    if (e.cooldown > 0) e.cooldown -= 1; // skeleton.c:186-187
    // skeleton.c:188-191: flourish roll while a linked / attached part is
    // held (the attached part is the bone the skeleton throws).
    if ((e.skeletonFlags & (SKELETON_FLAG_LINKED_THROW
        | SKELETON_FLAG_ATTACHED_PART)) !== 0) {
      if ((rng() % 16) === 0) e.skeletonFlags |= SKELETON_FLAG_FLOURISH;
      else e.skeletonFlags &= ~SKELETON_FLAG_FLOURISH;
    }
    // skeleton.c:192: walkSpeed -= walkSpeed >> 4 (16.16, arithmetic shift).
    const raw = Math.round(e.walkSpeed * Q);
    e.walkSpeed = (raw - (raw >> 4)) / Q;

    if (e.timer === 0) {
      // skeleton.c:210-228: in throw range and off cooldown, throw; the
      // attached-part flag selects SKELETON_STATE_THROW over attack prep.
      if (e.cooldown === 0 && targetInCenteredBox(e, player, 0xc4, 0x80)) {
        e.state = 'skelWindup';
        e.timer = ANIM.skeletonThrowWindup;
        e.vx = 0;
        return;
      }
      // skeleton.c:229-247: otherwise accumulate throwUrge, and when the
      // target is far away on X either idle or keep walking.
      e.throwUrge += 1;
      if ((rng() % 40) < e.throwUrge) {
        const dx = Math.abs(s16(Math.trunc(e.px) - Math.trunc(player.px)));
        if (dx > 0x30) {
          e.throwUrge = 0;
          if ((rng() % 50) <= 14) {
            e.state = 'skelIdle';
            e.timer = 0x3c;
            e.sub = 0;
          }
          return;
        }
        e.throwUrge >>= 1;
      }
      e.sub -= 1; // skeleton.c:248: back to subState 1
      e.stage = 0;
    } else {
      e.timer -= 1; // skeleton.c:253
    }
    skeletonWalk(e); // skeleton.c:255
  }
}

// Skeleton_UpdateThrow release (skeleton.c:332-376): the bone appears when
// animation 3/4 reaches step 2; the exact frame is PENDING_ROM (ANIM above).
function spawnSkeletonBone(e, ctx) {
  if (typeof ctx.spawnProjectile !== 'function') return;
  ctx.spawnProjectile({
    type: 'bone',
    // SkeletonProjectile_Update LAUNCH (skeleton.c:483-513).
    px: Math.trunc(e.px),
    py: Math.trunc(e.py) - 0x1e, // posY.part16.integer - 0x1E
    vx: e.flipX ? 0x8aaa / Q : -0x8aaa / Q, // +-0x8AAA (skeleton.c:499-502)
    vy: -3, // -Q16(3)
    accelX: e.flipX ? -0x1000 / Q : 0x1000 / Q, // +-0x1000 (skeleton.c:487-494)
    gravity: 0x1800 / Q, // skeleton.c:538
    damage: e.attack, // entity->attack = parent->attack (skeleton.c:481)
    ownerUid: e.uid,
    // SkeletonProjectile_DamagePlayerOnContact (skeleton.c:862-873).
    reaction: 1,
    // HitBox_SetAttackRaw(entity, HITBOX(-1, -1, 2, 2)) (skeleton.c:480).
    box: { x1: -1, y1: -1, x2: 1, y2: 1 },
    // IsBelow (skeleton.c:450-455) deletes the bone at screen y > 0xAA; it is
    // not a ttl.  The runtime projectile loop currently only understands
    // ttl / room bounds, so these two fields are for the main-thread hook.
    deleteBelowScreenY: 0xaa,
    destroyOnHit: false, // hitting the player does not consume the bone
  });
}

function tickSkeleton(e, ctx) {
  const player = ctx.player || null;
  const rng = typeof ctx.rng === 'function' ? ctx.rng : () => 0;
  // Entity_EnableBoxes (ghost_dancer.c:419) plus Enemy_CheckHitPlayer
  // (ghost_dancer.c:463): the contact boxes stay live in every alive state.
  e.contactEnabled = true;

  if (e.state === 'skelPatrol') {
    tickSkeletonPatrol(e, player);
  } else if (e.state === 'skelCombat') {
    tickSkeletonCombat(e, player, rng);
  } else if (e.state === 'skelIdle') {
    // Skeleton_UpdateIdle (skeleton.c:264-282): --timer == 0.
    if (--e.timer === 0) {
      e.state = 'skelCombat';
      e.stage = 0;
      e.sub = 0;
    }
  } else if (e.state === 'skelWindup') {
    // SKELETON_STATE_THROW / ATTACK_PREPARATION stand-in until the sprite
    // animation data exists: wait, release the bone, then return to combat.
    if (--e.timer <= 0) {
      spawnSkeletonBone(e, ctx);
      e.state = 'skelThrow';
      e.timer = ANIM.skeletonThrowRelease;
    }
  } else if (e.state === 'skelThrow') {
    if (--e.timer <= 0) {
      e.state = 'skelCombat';
      e.stage = 0;
      e.sub = 0;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Dispatcher                                                                */
/* ------------------------------------------------------------------------- */

export function tickEnemy(e, ctx) {
  if (e.invuln > 0) e.invuln -= 1;
  if (e.dead) return;

  // Enemy_IsStunned (src/engine/enemy_common.c:276-294) calls
  // Enemy_UpdateHitFlash, which decrements the counter and still reports the
  // enemy as stunned on the tick it reaches zero, so the AI resumes on the
  // next tick.  A dying enemy (hp <= 0) is not stunned; the host keeps
  // fading its flash so the death animation does not stay lit.
  if (e.hitFlash > 0) {
    e.hitFlash -= 1;
    if (e.hp > 0) return;
  }

  // First tick fallback for RoomEntity_Spawn's flipX (see createEnemy).
  if (!e.initializedFlip && ctx && ctx.player) {
    e.flipX = e.px < ctx.player.px;
    e.initializedFlip = true;
  }

  if (typeof e.customTick === 'function') {
    // The later enemy modules own contactEnabled and their death states.
    e.customTick(e, ctx);
  } else {
    e.contactEnabled = false;

    if (e.name === 'Zombie') tickZombie(e, ctx);
    else if (e.name === 'Bat') tickBat(e, ctx);
    else if (e.name === 'Skeleton') tickSkeleton(e, ctx);
  }

  // Room bounds: the ROM clamps enemies to the room (Entity_ClampXToRoom).
  if (!e.hidden) {
    e.px = Math.max(2, Math.min(e.roomW - 2, e.px));
  }
}

export function enemyBox(e) {
  const half = e.box.w / 2;
  return { x1: e.px - half, y1: e.py - e.box.h, x2: e.px + half, y2: e.py };
}

export function damageEnemy(e, damage, facing, rng) {
  if (!e || e.dead || e.hidden) return 0;
  // Same-type hit immunity: Hit_CheckPlayerAttack records the player's attack
  // type 2 (player_soma.c:1002) and sets hitTimer = sHitTimers[2] + 1
  // (hitbox.c:294-311, 349-358; anim_text_hit_tables.c:678-680), i.e. 8 + 1
  // = 9 ticks before the same source can hit this enemy again.
  if (e.invuln > 0) return 0;

  const applied = Math.max(1, Math.trunc(damage));
  e.hp = Math.max(0, e.hp - applied);
  // C OnHit callbacks only subtract HP and set hitFlashTimer = 8; there is no
  // knockback velocity (Zombie_OnHit zombie.c:372-390, Enemy_TakeDamage
  // entity_common.c:1733-1747).
  e.hitFlash = 8;
  e.invuln = 9;

  if (e.hp <= 0) {
    if (e.keepDeathState) {
      // The module's tick sees hp <= 0 and runs its own death state machine.
      return applied;
    }
    zombieRetireChild(e);
    e.dead = true;
    e.deadTimer = DEATH_TIMERS[e.name] !== undefined ? DEATH_TIMERS[e.name] : 0x40;
    e.state = 'dead';
  }
  return applied;
}
