import { getGlowTexture, getFlameTexture } from './textures.js';

/*
 * Procedural actors for the 2.5D demo: Soma, the enemy bestiary archetypes,
 * candles, save/warp points, pickups and breakable props.
 *
 * Everything is assembled from shared primitives and per-rig materials so hit
 * flashes can be independent. The module reads the engine state but never
 * writes it.
 */

const ACTOR_Z = 0.52;
const ENEMY_CAPACITY_WARN = 48;

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash1(value) {
  const v = Math.sin(value * 127.1 + 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

// Soul containers use the same four color families as the ROM pickup palette
// (Soul_GetPickupPalette): red, blue, yellow and the white ability orb.
const SOUL_PICKUP_COLORS = {
  red: 0xff5f6d,
  blue: 0x5fb2ff,
  yellow: 0xffd45e,
  ability: 0xf2f0ff,
};

function itemColor(name) {
  const n = String(name || '').toLowerCase();
  if (/potion|elixir|heal|tonic/.test(n)) return 0x6ef0a0;
  if (/armor|plate|mail|robe|clothes|dress|cape|cloak|leather/.test(n)) return 0x6fd4d0;
  if (/sword|blade|katana|lance|spear|axe|hammer|knife|rapier|club|whip|vjaya|yasutsuna|cestus|falchion|sabre|saber|claymore|javelin/.test(n)) return 0xffc266;
  if (/soul/.test(n)) return 0xb384ff;
  if (/gold|coin|money/.test(n)) return 0xffd45e;
  if (/map/.test(n)) return 0x8fb8ff;
  if (/charm|ring|amulet|pendant/.test(n)) return 0xff9ad5;
  return 0x9fe3ff;
}

const ARCHETYPE_BY_KEYWORD = [
  ['medusa', ['medusa', 'gorgon', 'catoblepas', 'cockatrice', 'basilisk']],
  ['flyer', ['bat', 'crow', 'harpy', 'gargoyle', 'siren', 'fish', 'merman', 'triton', 'dragon', 'sky', 'needle', 'fleaman', 'peeping', 'eye', 'moth']],
  ['zombie', ['zombie', 'mudman', 'corpse']],
  ['skeleton', ['skeleton', 'skull', 'bone', 'dead', 'gladiator', 'kicker', 'waiter', 'creaking', 'headhunter']],
  ['ghost', ['ghost', 'spirit', 'phantom', 'ectoplasm', 'wraith', 'dancer', 'nightmare', 'succubus', 'lilith', 'valkyrie', 'persephone', 'une', 'witch', 'curly', 'chronomage']],
  ['armor', ['armor', 'golem', 'butcher', 'disc', 'great', 'rock', 'iron', 'bomber', 'final guard']],
  ['doll', ['doll', 'mimic', 'ukoback']],
  ['blob', ['slime', 'worm', 'tsuchinoko', 'mandragora']],
  ['brute', ['minotaur', 'were', 'devil', 'demon', 'imp', 'kyoma', 'nemesis', 'death', 'legion', 'balore', 'graham', 'belmont', 'bael', 'stolas', 'manticore', 'ripper', 'man eater']],
];

const ID_ARCHETYPE = new Map([
  [0x00, 'flyer'], [0x01, 'zombie'], [0x02, 'skeleton'], [0x05, 'skeleton'],
  [0x07, 'flyer'], [0x09, 'flyer'], [0x0B, 'flyer'], [0x0C, 'zombie'],
  [0x0D, 'skeleton'], [0x0E, 'ghost'], [0x13, 'ghost'], [0x14, 'skeleton'],
  [0x1D, 'ghost'], [0x1E, 'skeleton'], [0x1F, 'doll'], [0x20, 'zombie'],
  [0x21, 'skeleton'], [0x29, 'ghost'], [0x33, 'medusa'], [0x39, 'medusa'],
  [0x44, 'blob'], [0x4F, 'blob'], [0x51, 'flyer'], [0x53, 'skeleton'],
  [0x59, 'skeleton'], [0x5C, 'skeleton'], [0x5D, 'skeleton'], [0x6C, 'brute'],
  [0x6D, 'brute'], [0x6E, 'brute'], [0x6F, 'brute'],
]);

function archetypeFor(name, entityId) {
  const n = String(name || '').toLowerCase();
  for (const [archetype, keywords] of ARCHETYPE_BY_KEYWORD) {
    for (const keyword of keywords) {
      if (n.includes(keyword)) return archetype;
    }
  }
  if (Number.isFinite(entityId) && ID_ARCHETYPE.has(entityId)) return ID_ARCHETYPE.get(entityId);
  return 'ghost';
}

function scaleFor(name) {
  const n = String(name || '').toLowerCase();
  if (/giant|big |great |death|legion|balore|graham|belmont|white dragon|minotaur|final guard/.test(n)) return 1.35;
  if (/knight|armor|golem|butcher|brute|were/.test(n)) return 1.12;
  if (/doll|bat|curly|imp/.test(n)) return 0.78;
  return 1;
}

export function createActors(THREE, scene, data) {
  if (!THREE || !scene) throw new Error('createActors: THREE and scene are required');

  const root = new THREE.Group();
  root.name = 'actors';
  scene.add(root);

  /* ------------------------------------------------------------------ */
  /* Shared primitives                                                   */
  /* ------------------------------------------------------------------ */

  const GEO = {
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.SphereGeometry(1, 12, 9),
    sphereLow: new THREE.SphereGeometry(1, 8, 6),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 8),
    cylinderLow: new THREE.CylinderGeometry(1, 1, 1, 5),
    cone: new THREE.ConeGeometry(1, 1, 8),
    coneLow: new THREE.ConeGeometry(1, 1, 5),
    plane: new THREE.PlaneGeometry(1, 1),
    octahedron: new THREE.OctahedronGeometry(1, 0),
    torus: new THREE.TorusGeometry(1, 0.08, 6, 18),
  };

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0);
  wingShape.lineTo(1.15, 0.38);
  wingShape.lineTo(1.02, 0.06);
  wingShape.lineTo(1.28, -0.16);
  wingShape.lineTo(0.68, -0.22);
  wingShape.lineTo(0.9, -0.46);
  wingShape.lineTo(0.12, -0.2);
  wingShape.closePath();
  GEO.wing = new THREE.ShapeGeometry(wingShape, 4);

  const glowTexture = getGlowTexture();
  const flameTexture = getFlameTexture();

  const tmpDummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const tmpColorB = new THREE.Color();

  /* ------------------------------------------------------------------ */
  /* Rig helpers                                                         */
  /* ------------------------------------------------------------------ */

  function addMesh(parent, geometry, material, t = {}) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(t.x || 0, t.y || 0, t.z || 0);
    mesh.scale.set(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1);
    mesh.rotation.set(t.rx || 0, t.ry || 0, t.rz || 0);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    parent.add(mesh);
    return mesh;
  }

  function pivot(parent, x, y, z) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    parent.add(group);
    return group;
  }

  function rigMaterial(rig, color, opts = {}) {
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.rough ?? 0.8,
      metalness: opts.metal ?? 0.05,
      flatShading: opts.flat ?? true,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: Boolean(opts.transparent),
      opacity: opts.opacity ?? 1,
      side: opts.side ?? THREE.FrontSide,
      depthWrite: opts.depthWrite ?? true,
    });
    material.userData.baseEmissive = material.emissive.clone();
    material.userData.baseEmissiveIntensity = material.emissiveIntensity;
    material.userData.baseOpacity = material.opacity;
    rig.mats.push(material);
    return material;
  }

  function rigBasic(rig, params) {
    const material = new THREE.MeshBasicMaterial(params);
    material.userData.baseOpacity = material.opacity;
    rig.extraMats.push(material);
    return material;
  }

  function baseRig(archetype) {
    const rig = {
      archetype,
      root: new THREE.Group(),
      flip: new THREE.Group(),
      mats: [],
      extraMats: [],
      extraGeos: [],
      phase: hash1(Math.random() * 1000) * Math.PI * 2,
      z: ACTOR_Z,
      baseScale: 1,
      spawn: 0,
      dying: false,
      deathT: 0,
      flashing: false,
      last: { x: 0, y: 0, facing: 1 },
      anim: null,
    };
    rig.root.add(rig.flip);
    return rig;
  }

  function setFlash(rig, active) {
    if (active === rig.flashing) return;
    rig.flashing = active;
    for (const material of rig.mats) {
      if (active) {
        material.emissive.setRGB(1, 1, 1);
        material.emissiveIntensity = 2.8;
      } else {
        material.emissive.copy(material.userData.baseEmissive);
        material.emissiveIntensity = material.userData.baseEmissiveIntensity;
      }
    }
  }

  function beginDying(rig) {
    if (rig.dying) return;
    rig.dying = true;
    rig.deathT = 0;
    for (const material of rig.mats) {
      material.transparent = true;
      material.depthWrite = false;
    }
    for (const material of rig.extraMats) {
      material.transparent = true;
      material.depthWrite = false;
    }
  }

  function advanceDying(rig, dt, time) {
    rig.deathT += dt;
    const t = clamp(rig.deathT / 0.8, 0, 1);
    const last = rig.last;
    rig.root.position.set(last.x, last.y + t * 0.9, rig.z);
    rig.root.rotation.z = -t * 1.35;
    const scale = rig.baseScale * (1 - t * 0.82);
    rig.root.scale.setScalar(scale * (0.985 + Math.sin(time * 21) * 0.015));
    const fade = 1 - t;
    for (const material of rig.mats) material.opacity = fade * material.userData.baseOpacity;
    for (const material of rig.extraMats) {
      material.opacity = fade * (material.userData?.baseOpacity ?? 1);
    }
    return t >= 1;
  }

  function disposeRig(rig) {
    for (const material of rig.mats) material.dispose();
    for (const material of rig.extraMats) material.dispose();
    for (const geometry of rig.extraGeos) geometry.dispose();
    rig.root.removeFromParent();
  }

  /* ------------------------------------------------------------------ */
  /* Player: Soma                                                        */
  /* ------------------------------------------------------------------ */

  let playerRig = null;

  function buildPlayer() {
    const rig = baseRig('soma');
    rig.z = ACTOR_Z + 0.02;
    const flip = rig.flip;
    const tilt = pivot(flip, 0, 0, 0);
    rig.tilt = tilt;

    const coat = rigMaterial(rig, 0x14141c, { rough: 0.62, metal: 0.08, emissive: 0x05060a, emissiveIntensity: 0.35 });
    const coatEdge = rigMaterial(rig, 0x232331, { rough: 0.72, metal: 0.06 });
    const shirt = rigMaterial(rig, 0xd8d2c6, { rough: 0.88 });
    const skin = rigMaterial(rig, 0xc7ab9c, { rough: 0.72 });
    const hair = rigMaterial(rig, 0xe8e4da, { rough: 0.86, emissive: 0x2a2b30, emissiveIntensity: 0.55 });
    const leather = rigMaterial(rig, 0x2d2119, { rough: 0.82 });
    const steel = rigMaterial(rig, 0xb7c3cf, { rough: 0.3, metal: 0.85, emissive: 0x0b0f16, emissiveIntensity: 0.5 });
    const gold = rigMaterial(rig, 0x9a7a44, { rough: 0.4, metal: 0.75 });

    // torso and coat
    addMesh(tilt, GEO.box, coat, { y: 1.08, sx: 0.5, sy: 0.62, sz: 0.32 });
    addMesh(tilt, GEO.box, coatEdge, { y: 0.86, sx: 0.52, sy: 0.16, sz: 0.34 });
    addMesh(tilt, GEO.box, shirt, { y: 1.23, z: 0.175, sx: 0.2, sy: 0.34, sz: 0.03 });
    addMesh(tilt, GEO.box, coatEdge, { y: 1.31, sx: 0.4, sy: 0.12, sz: 0.35 });
    // white scarf / cravat
    addMesh(tilt, GEO.box, shirt, { y: 1.42, z: 0.11, sx: 0.24, sy: 0.09, sz: 0.18 });
    const scarfTail = pivot(tilt, 0, 1.4, -0.16);
    addMesh(scarfTail, GEO.box, shirt, { y: -0.19, sx: 0.1, sy: 0.36, sz: 0.05 });
    rig.scarf = scarfTail;

    // long coat tails
    const coatTail = pivot(tilt, 0, 0.95, -0.18);
    addMesh(coatTail, GEO.box, coat, { y: -0.34, sx: 0.5, sy: 0.7, sz: 0.28 });
    addMesh(coatTail, GEO.box, coatEdge, { y: -0.62, sx: 0.46, sy: 0.12, sz: 0.3 });
    rig.coatTail = coatTail;

    // head and white hair
    const head = pivot(tilt, 0.02, 1.56, 0.02);
    addMesh(head, GEO.sphere, skin, { sx: 0.135, sy: 0.155, sz: 0.13 });
    addMesh(head, GEO.sphere, hair, { y: 0.055, z: -0.015, sx: 0.165, sy: 0.16, sz: 0.155 });
    addMesh(head, GEO.box, hair, { x: -0.07, y: -0.2, z: -0.045, sx: 0.22, sy: 0.46, sz: 0.15, rz: 0.08 });
    addMesh(head, GEO.box, hair, { x: 0.085, y: 0.03, z: 0.095, sx: 0.07, sy: 0.24, sz: 0.09, rz: -0.28 });
    addMesh(head, GEO.box, hair, { x: -0.1, y: 0.0, z: 0.09, sx: 0.06, sy: 0.2, sz: 0.08, rz: 0.32 });
    addMesh(head, GEO.box, hair, { x: 0.07, y: -0.3, z: 0.01, sx: 0.06, sy: 0.34, sz: 0.08, rz: -0.06 });
    addMesh(head, GEO.box, hair, { x: -0.13, y: -0.28, z: -0.02, sx: 0.05, sy: 0.3, sz: 0.07, rz: 0.12 });
    rig.head = head;

    // arms: sword arm in front (positive z), off arm behind
    const armF = pivot(tilt, 0.03, 1.36, 0.18);
    addMesh(armF, GEO.box, coat, { y: -0.28, sx: 0.13, sy: 0.56, sz: 0.14 });
    addMesh(armF, GEO.sphereLow, skin, { y: -0.58, sx: 0.075, sy: 0.08, sz: 0.075 });
    const armB = pivot(tilt, 0.0, 1.36, -0.18);
    addMesh(armB, GEO.box, coat, { y: -0.28, sx: 0.13, sy: 0.56, sz: 0.14 });
    addMesh(armB, GEO.sphereLow, skin, { y: -0.58, sx: 0.075, sy: 0.08, sz: 0.075 });
    rig.armF = armF;
    rig.armB = armB;

    // long sword
    const sword = pivot(armF, 0, -0.6, 0);
    sword.rotation.z = 0.14;
    addMesh(sword, GEO.box, gold, { y: -0.03, sx: 0.3, sy: 0.05, sz: 0.09 });
    addMesh(sword, GEO.box, leather, { y: 0.08, sx: 0.06, sy: 0.18, sz: 0.06 });
    addMesh(sword, GEO.box, steel, { y: -0.64, sx: 0.055, sy: 1.16, sz: 0.026 });
    addMesh(sword, GEO.cone, steel, { y: -1.3, sx: 0.03, sy: 0.14, sz: 0.026, rz: Math.PI });
    rig.sword = sword;
    sword.rotation.z = 1.05;

    // legs
    const legF = pivot(tilt, 0.04, 0.8, 0.1);
    addMesh(legF, GEO.box, coat, { y: -0.36, sx: 0.16, sy: 0.7, sz: 0.17 });
    addMesh(legF, GEO.box, leather, { x: 0.045, y: -0.76, sx: 0.24, sy: 0.12, sz: 0.18 });
    const legB = pivot(tilt, -0.04, 0.8, -0.1);
    addMesh(legB, GEO.box, coatEdge, { y: -0.36, sx: 0.16, sy: 0.7, sz: 0.17 });
    addMesh(legB, GEO.box, leather, { x: 0.04, y: -0.76, sx: 0.24, sy: 0.12, sz: 0.18 });
    rig.legF = legF;
    rig.legB = legB;

    // pale-blue sword arc, visible only while attacking
    const slashMaterial = rigBasic(rig, {
      color: 0xbfe3ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const slashGeometry = new THREE.RingGeometry(0.98, 1.24, 22, 1, -0.75, 1.9);
    rig.extraGeos.push(slashGeometry);
    const slash = new THREE.Mesh(slashGeometry, slashMaterial);
    slash.position.set(0.26, 1.14, 0.32);
    slash.visible = false;
    tilt.add(slash);
    rig.slash = slash;
    rig.slashMaterial = slashMaterial;

    rig.root.position.set(0, 0, rig.z);
    rig.spawn = 1;
    root.add(rig.root);
    playerRig = rig;
    return rig;
  }

  function syncPlayer(state, dt, time) {
    const p = state?.player;
    if (!p) return;
    const rig = playerRig || buildPlayer();
    const facing = (p.facing ?? 1) < 0 ? -1 : 1;
    rig.root.position.set(Number.isFinite(p.x) ? p.x : 0, Number.isFinite(p.y) ? p.y : 0, rig.z);
    rig.flip.scale.x = facing;

    const vx = Number(p.vx) || 0;
    const vy = Number(p.vy) || 0;
    const speed = Math.abs(vx);
    const onGround = p.onGround !== false;
    const run = onGround ? clamp(speed / 3.2, 0, 1) : 0;
    if (onGround && speed > 0.18) rig.phase += dt * (5.2 + speed * 1.5);
    else rig.phase += dt * 1.8;

    const swing = Math.sin(rig.phase);
    const breathe = Math.sin(time * 2.2) * 0.012;

    rig.legF.rotation.z = swing * 0.78 * run;
    rig.legB.rotation.z = -swing * 0.78 * run;
    rig.legF.rotation.x = 0;
    rig.legB.rotation.x = 0;
    rig.armB.rotation.z = -swing * 0.52 * run;
    rig.armB.rotation.x = -0.06;
    rig.tilt.position.y = onGround ? Math.abs(swing) * 0.035 * run : 0.02;
    rig.tilt.rotation.z = -0.075 * run;
    rig.tilt.rotation.y = 0;
    rig.head.rotation.z = Math.sin(time * 1.3) * 0.02;

    let armAngle = 0.08 + swing * 0.16 * run;
    let attacking = false;
    let attackProgress = 0;
    const attackTimer = Number(p.attackTimer) || 0;
    if (attackTimer > 0) {
      attacking = true;
      attackProgress = 1 - clamp(attackTimer / 0.3, 0, 1);
      const windup = smoothstep(0, 0.22, attackProgress);
      const cut = smoothstep(0.16, 0.62, attackProgress);
      armAngle = lerp(2.15, 0.2, cut) + windup * 0.15;
      rig.tilt.rotation.y = lerp(-0.25, 0.35, cut);
      rig.armB.rotation.z = -0.5 - cut * 0.3;
      rig.coatTail.rotation.z = -0.2 - cut * 0.25;
    }
    if (!onGround) {
      const rising = vy > 0.2;
      rig.legF.rotation.z = rising ? 0.72 : -0.3;
      rig.legB.rotation.z = rising ? -0.42 : 0.32;
      rig.armB.rotation.z = rising ? -0.75 : 0.55;
      armAngle = rising ? 0.45 : 0.9;
      rig.coatTail.rotation.z = rising ? -0.5 : -0.18;
      rig.tilt.rotation.z = rising ? 0.06 : -0.05;
    }
    if ((Number(p.dashTimer) || 0) > 0) {
      rig.tilt.rotation.z = -0.32;
      rig.coatTail.rotation.z = -0.62;
      rig.legF.rotation.z = 0.7;
      rig.legB.rotation.z = -0.5;
    }
    rig.armF.rotation.z = armAngle;
    rig.sword.rotation.z = attacking ? 1.2 : 1.05;
    rig.coatTail.rotation.z = attacking ? rig.coatTail.rotation.z : -0.1 - run * 0.16 + breathe;
    rig.scarf.rotation.z = -0.15 - run * 0.25 + Math.sin(time * 2.6) * 0.04;
    rig.scarf.rotation.x = Math.sin(time * 3.1) * 0.05;

    rig.slash.visible = attacking;
    if (attacking) {
      rig.slashMaterial.opacity = Math.sin(clamp(attackProgress, 0, 1) * Math.PI) * 0.4;
      rig.slash.rotation.z = -1.1 + attackProgress * 2.4;
      rig.slash.scale.setScalar(0.9 + attackProgress * 0.18);
    }

    const dead = state.phase === 'dead';
    if (dead) {
      rig.tilt.rotation.z = -1.25;
      rig.tilt.position.y = 0.1;
      rig.slash.visible = false;
      rig.armF.rotation.z = 0.6;
      rig.legF.rotation.z = 0.3;
      rig.legB.rotation.z = -0.3;
    }

    const invuln = Number(p.invuln) || 0;
    // Low-frequency, short-duty blink: a full 3D model vanishing for half the
    // time reads as a bug, while a brief flicker still says "invulnerable".
    const blink = invuln > 0 && Number(p.hp) > 0 && (time * 9) % 1 < 0.22;
    rig.flip.visible = !blink;
  }

  /* ------------------------------------------------------------------ */
  /* Enemy builders                                                      */
  /* ------------------------------------------------------------------ */

  function buildSkeleton(variant) {
    const rig = baseRig('skeleton');
    const bone = rigMaterial(rig, variant.knight ? 0xa9a59a : 0xd6cebb, { rough: 0.9, emissive: 0x16130e, emissiveIntensity: 0.3 });
    const dark = rigMaterial(rig, 0x3b3530, { rough: 0.92 });
    const rust = rigMaterial(rig, 0x6e5a44, { rough: 0.68, metal: 0.5 });
    const blade = rigMaterial(rig, 0x8b8c8a, { rough: 0.48, metal: 0.65 });
    const eye = rigBasic(rig, { color: variant.knight ? 0xff4d2a : 0xff7a35, toneMapped: false });

    const legL = pivot(rig.flip, 0.13, 0.8, 0.06);
    addMesh(legL, GEO.cylinderLow, bone, { y: -0.4, sx: 0.065, sy: 0.8, sz: 0.065 });
    addMesh(legL, GEO.box, bone, { x: 0.03, y: -0.81, sx: 0.19, sy: 0.09, sz: 0.1 });
    const legR = pivot(rig.flip, -0.11, 0.8, -0.06);
    addMesh(legR, GEO.cylinderLow, bone, { y: -0.4, sx: 0.065, sy: 0.8, sz: 0.065 });
    addMesh(legR, GEO.box, bone, { x: 0.03, y: -0.81, sx: 0.19, sy: 0.09, sz: 0.1 });

    addMesh(rig.flip, GEO.box, bone, { y: 0.86, sx: 0.3, sy: 0.16, sz: 0.2 });
    addMesh(rig.flip, GEO.box, bone, { y: 1.16, sx: 0.4, sy: 0.44, sz: 0.22 });
    addMesh(rig.flip, GEO.cylinderLow, bone, { y: 1.18, sx: 0.045, sy: 0.68, sz: 0.045 });
    addMesh(rig.flip, GEO.box, bone, { y: 1.42, sx: 0.5, sy: 0.09, sz: 0.16 });
    addMesh(rig.flip, GEO.box, dark, { y: 1.1, z: 0.115, sx: 0.16, sy: 0.24, sz: 0.02 });

    const skull = new THREE.Group();
    skull.position.set(0, 1.63, 0.02);
    rig.flip.add(skull);
    addMesh(skull, GEO.sphere, bone, { sx: 0.18, sy: 0.2, sz: 0.17 });
    addMesh(skull, GEO.box, bone, { y: -0.13, z: 0.06, sx: 0.18, sy: 0.08, sz: 0.14 });
    addMesh(skull, GEO.box, eye, { y: 0.02, z: 0.155, sx: 0.17, sy: 0.035, sz: 0.02 });

    const armL = pivot(rig.flip, 0.26, 1.4, 0.1);
    addMesh(armL, GEO.cylinderLow, bone, { y: -0.32, sx: 0.055, sy: 0.64, sz: 0.055 });
    addMesh(armL, GEO.sphereLow, bone, { y: -0.66, sx: 0.065, sy: 0.075, sz: 0.065 });
    const armR = pivot(rig.flip, 0.24, 1.4, -0.1);
    addMesh(armR, GEO.cylinderLow, bone, { y: -0.32, sx: 0.055, sy: 0.64, sz: 0.055 });
    addMesh(armR, GEO.sphereLow, bone, { y: -0.66, sx: 0.065, sy: 0.075, sz: 0.065 });

    const weapon = pivot(armR, 0, -0.68, 0);
    weapon.rotation.z = 0.95;
    addMesh(weapon, GEO.box, rust, { y: -0.02, sx: 0.24, sy: 0.05, sz: 0.07 });
    addMesh(weapon, GEO.box, blade, { y: -0.5, sx: 0.055, sy: 0.92, sz: 0.02 });
    addMesh(weapon, GEO.coneLow, blade, { y: -1.0, sx: 0.032, sy: 0.12, sz: 0.02, rz: Math.PI });

    const wings = [];
    if (variant.winged) {
      const wingMat = rigMaterial(rig, 0x3a3548, { rough: 0.9, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false });
      for (const side of [-1, 1]) {
        const wingPivot = pivot(rig.flip, -0.12, 1.36, side * 0.12);
        const wing = addMesh(wingPivot, GEO.wing, wingMat, { rz: 2.25, sx: side, sy: 1 });
        wings.push(wingPivot);
      }
    }

    rig.parts = { legL, legR, armL, armR, skull, wings, weapon };
    rig.anim = (e, dt, time, r) => {
      const swing = Math.sin(r.phase);
      legL.rotation.z = swing * 0.55;
      legR.rotation.z = -swing * 0.55;
      armL.rotation.z = -swing * 0.3 - 0.12;
      armR.rotation.z = swing * 0.22 + 0.3;
      skull.rotation.z = Math.sin(time * 2.6 + r.phase) * 0.05;
      skull.rotation.y = Math.sin(time * 0.9 + r.phase) * 0.12;
      for (let i = 0; i < wings.length; i += 1) {
        wings[i].rotation.z = Math.sin(time * 6.5 + r.phase + i) * 0.28;
      }
    };
    return rig;
  }

  function buildZombie(variant) {
    const rig = baseRig('zombie');
    const skin = rigMaterial(rig, variant.officer ? 0x8f9a6b : 0x80935f, { rough: 0.9 });
    const cloth = rigMaterial(rig, variant.officer ? 0x354252 : 0x4a4436, { rough: 0.95 });
    const clothDark = rigMaterial(rig, 0x2b2a27, { rough: 0.95 });
    const eye = rigBasic(rig, { color: 0xd8ff87, toneMapped: false });

    const legL = pivot(rig.flip, 0.12, 0.78, 0.06);
    addMesh(legL, GEO.box, clothDark, { y: -0.38, sx: 0.16, sy: 0.72, sz: 0.16 });
    addMesh(legL, GEO.box, clothDark, { x: 0.04, y: -0.76, sx: 0.22, sy: 0.1, sz: 0.17 });
    const legR = pivot(rig.flip, -0.12, 0.78, -0.06);
    addMesh(legR, GEO.box, clothDark, { y: -0.38, sx: 0.16, sy: 0.72, sz: 0.16 });
    addMesh(legR, GEO.box, clothDark, { x: 0.04, y: -0.76, sx: 0.22, sy: 0.1, sz: 0.17 });

    const torso = pivot(rig.flip, 0, 0.8, 0);
    torso.rotation.z = -0.16;
    addMesh(torso, GEO.box, cloth, { y: 0.3, sx: 0.5, sy: 0.58, sz: 0.32 });
    addMesh(torso, GEO.box, clothDark, { y: 0.12, sx: 0.53, sy: 0.14, sz: 0.34 });
    const head = pivot(torso, 0.04, 0.68, 0.02);
    head.rotation.z = -0.12;
    addMesh(head, GEO.sphereLow, skin, { sx: 0.17, sy: 0.19, sz: 0.16 });
    addMesh(head, GEO.box, eye, { y: 0.02, z: 0.15, sx: 0.16, sy: 0.035, sz: 0.02 });
    if (variant.officer) {
      addMesh(head, GEO.box, clothDark, { y: 0.14, sx: 0.3, sy: 0.1, sz: 0.3 });
      addMesh(head, GEO.box, clothDark, { y: 0.2, sx: 0.2, sy: 0.08, sz: 0.2 });
    }
    const armL = pivot(torso, 0.22, 0.5, 0.16);
    armL.rotation.z = 1.02;
    addMesh(armL, GEO.box, cloth, { y: -0.3, sx: 0.13, sy: 0.58, sz: 0.13 });
    addMesh(armL, GEO.sphereLow, skin, { y: -0.62, sx: 0.075, sy: 0.09, sz: 0.075 });
    const armR = pivot(torso, 0.2, 0.5, -0.16);
    armR.rotation.z = 1.28;
    addMesh(armR, GEO.box, cloth, { y: -0.3, sx: 0.13, sy: 0.58, sz: 0.13 });
    addMesh(armR, GEO.sphereLow, skin, { y: -0.62, sx: 0.075, sy: 0.09, sz: 0.075 });

    rig.parts = { legL, legR, torso, head, armL, armR };
    rig.anim = (e, dt, time, r) => {
      const swing = Math.sin(r.phase);
      legL.rotation.z = swing * 0.34;
      legR.rotation.z = -swing * 0.28;
      torso.rotation.z = -0.16 + Math.sin(time * 1.4 + r.phase) * 0.05;
      armL.rotation.z = 1.02 + Math.sin(time * 2.1 + r.phase) * 0.1;
      armR.rotation.z = 1.28 + Math.cos(time * 1.9 + r.phase) * 0.12;
      head.rotation.z = -0.12 + Math.sin(time * 1.7 + r.phase) * 0.08;
    };
    return rig;
  }

  function buildFlyer(variant) {
    const rig = baseRig('flyer');
    const hide = rigMaterial(rig, variant.fish ? 0x2c4b5c : 0x2c2438, { rough: 0.8 });
    const wingMat = rigMaterial(rig, variant.fish ? 0x3b6d77 : 0x3d3450, {
      rough: 0.9, transparent: true, opacity: 0.88, side: THREE.DoubleSide, depthWrite: false,
    });
    const eye = rigBasic(rig, { color: 0xff5b3d, toneMapped: false });
    const body = pivot(rig.flip, 0, 1.32, 0);
    addMesh(body, GEO.sphere, hide, { sx: 0.26, sy: 0.22, sz: 0.22 });
    if (variant.fish) {
      addMesh(body, GEO.cone, hide, { x: -0.34, sx: 0.16, sy: 0.36, sz: 0.16, rz: Math.PI / 2 });
      addMesh(body, GEO.box, wingMat, { x: -0.05, y: 0.2, sx: 0.3, sy: 0.22, sz: 0.02, rz: 0.4 });
    } else {
      addMesh(body, GEO.coneLow, hide, { x: 0.02, y: 0.2, sx: 0.06, sy: 0.14, sz: 0.05 });
      addMesh(body, GEO.coneLow, hide, { x: -0.12, y: 0.2, sx: 0.05, sy: 0.12, sz: 0.04 });
      addMesh(body, GEO.box, eye, { y: 0.02, z: 0.2, x: 0.08, sx: 0.1, sy: 0.03, sz: 0.02 });
    }
    const wings = [];
    for (const side of [-1, 1]) {
      const wingPivot = pivot(body, -0.08, 0.04, side * 0.12);
      const wing = addMesh(wingPivot, GEO.wing, wingMat, { rz: 1.9 + side * 0.2, sx: side, sy: 0.85 });
      wings.push(wingPivot);
    }
    rig.parts = { body, wings };
    rig.anim = (e, dt, time, r) => {
      const flap = Math.sin(time * 11 + r.phase) * 0.62;
      wings[0].rotation.z = flap;
      wings[1].rotation.z = -flap;
      body.position.y = 1.32 + Math.sin(time * 3.2 + r.phase) * 0.1;
      body.rotation.x = Math.sin(time * 2.3 + r.phase) * 0.08;
    };
    return rig;
  }

  function buildMedusa() {
    const rig = baseRig('medusa');
    const scaleMat = rigMaterial(rig, 0x3f6b52, { rough: 0.78, metal: 0.08 });
    const scaleDark = rigMaterial(rig, 0x28483a, { rough: 0.85 });
    const skin = rigMaterial(rig, 0xb9c4a4, { rough: 0.7 });
    const eye = rigBasic(rig, { color: 0xffe066, toneMapped: false });

    addMesh(rig.flip, GEO.cone, scaleMat, { y: 0.68, sx: 0.46, sy: 1.35, sz: 0.38 });
    addMesh(rig.flip, GEO.cone, scaleDark, { y: 0.24, sx: 0.52, sy: 0.45, sz: 0.44 });
    addMesh(rig.flip, GEO.box, scaleMat, { y: 1.22, sx: 0.34, sy: 0.4, sz: 0.24 });
    const head = pivot(rig.flip, 0.02, 1.58, 0.02);
    addMesh(head, GEO.sphere, skin, { sx: 0.17, sy: 0.2, sz: 0.16 });
    addMesh(head, GEO.box, eye, { y: 0.02, z: 0.15, sx: 0.16, sy: 0.04, sz: 0.02 });
    const armL = pivot(rig.flip, 0.18, 1.3, 0.13);
    armL.rotation.z = 0.7;
    addMesh(armL, GEO.box, skin, { y: -0.28, sx: 0.09, sy: 0.5, sz: 0.09 });
    const armR = pivot(rig.flip, 0.16, 1.3, -0.13);
    armR.rotation.z = 1.05;
    addMesh(armR, GEO.box, skin, { y: -0.28, sx: 0.09, sy: 0.5, sz: 0.09 });

    // living snake hair, instanced for a single draw call
    const snakeGeometry = new THREE.ConeGeometry(0.045, 0.5, 5);
    rig.extraGeos.push(snakeGeometry);
    const snakeMaterial = rigMaterial(rig, 0x4f7d5f, { rough: 0.8 });
    const snakeCount = 7;
    const snakes = new THREE.InstancedMesh(snakeGeometry, snakeMaterial, snakeCount);
    snakes.frustumCulled = false;
    snakes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    head.add(snakes);
    const snakePhase = Array.from({ length: snakeCount }, (_, i) => hash1(i * 7.1) * Math.PI * 2);

    rig.parts = { head, armL, armR, snakes, snakePhase };
    rig.anim = (e, dt, time, r) => {
      const sway = Math.sin(time * 1.6 + r.phase);
      rig.flip.rotation.z = sway * 0.04;
      head.rotation.z = Math.sin(time * 1.1 + r.phase) * 0.08;
      armL.rotation.z = 0.7 + Math.sin(time * 1.7 + r.phase) * 0.12;
      armR.rotation.z = 1.05 + Math.cos(time * 1.4 + r.phase) * 0.12;
      for (let i = 0; i < snakeCount; i += 1) {
        const angle = (i / snakeCount) * Math.PI * 2;
        const wiggle = Math.sin(time * 3.1 + snakePhase[i]) * 0.28;
        tmpDummy.position.set(Math.cos(angle) * 0.15, 0.12 + Math.sin(angle) * 0.06, Math.sin(angle) * 0.12);
        tmpDummy.rotation.set(wiggle * 0.7, angle, wiggle);
        tmpDummy.scale.set(1, 1, 1);
        tmpDummy.updateMatrix();
        snakes.setMatrixAt(i, tmpDummy.matrix);
      }
      snakes.instanceMatrix.needsUpdate = true;
    };
    return rig;
  }

  function buildGhost(variant) {
    const rig = baseRig('ghost');
    const robeColor = variant.dark ? 0x6b4a86 : 0x9fb6d6;
    const robe = rigMaterial(rig, robeColor, {
      rough: 0.9, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false,
      emissive: robeColor, emissiveIntensity: 0.25,
    });
    const skin = rigMaterial(rig, 0xdfe6ea, { rough: 0.8, transparent: true, opacity: 0.8, depthWrite: false });
    const eye = rigBasic(rig, { color: variant.dark ? 0xff4d6a : 0x9fe6ff, toneMapped: false });
    const glowMat = rigBasic(rig, {
      map: glowTexture, color: variant.dark ? 0xa050ff : 0x9fdcff, transparent: true, opacity: 0.36,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });

    const body = pivot(rig.flip, 0, 0.82, 0);
    addMesh(body, GEO.cone, robe, { y: 0.02, sx: 0.5, sy: 1.55, sz: 0.42 });
    addMesh(body, GEO.cone, robe, { y: -0.6, sx: 0.3, sy: 0.55, sz: 0.28, rz: Math.PI });
    const head = pivot(body, 0.02, 0.92, 0.02);
    addMesh(head, GEO.sphere, robe, { sx: 0.27, sy: 0.31, sz: 0.26 });
    addMesh(head, GEO.sphere, skin, { y: -0.06, z: 0.17, sx: 0.15, sy: 0.18, sz: 0.1 });
    addMesh(head, GEO.box, eye, { y: -0.02, z: 0.25, sx: 0.15, sy: 0.035, sz: 0.02 });
    const armL = pivot(body, 0.16, 0.35, 0.15);
    armL.rotation.z = 0.95;
    addMesh(armL, GEO.box, robe, { y: -0.3, sx: 0.09, sy: 0.55, sz: 0.09 });
    const armR = pivot(body, 0.14, 0.35, -0.15);
    armR.rotation.z = 0.7;
    addMesh(armR, GEO.box, robe, { y: -0.3, sx: 0.09, sy: 0.55, sz: 0.09 });
    const glow = addMesh(body, GEO.plane, glowMat, { y: 0.25, z: 0.36, sx: 1.1, sy: 1.4 });

    rig.parts = { body, head, armL, armR, glow, glowMat };
    rig.anim = (e, dt, time, r) => {
      body.position.y = 0.82 + Math.sin(time * 1.8 + r.phase) * 0.14;
      body.rotation.z = Math.sin(time * 0.9 + r.phase) * 0.09;
      head.rotation.z = Math.sin(time * 1.3 + r.phase) * 0.08;
      armL.rotation.z = 0.95 + Math.sin(time * 1.6 + r.phase) * 0.12;
      armR.rotation.z = 0.7 + Math.cos(time * 1.2 + r.phase) * 0.12;
      glowMat.opacity = 0.28 + Math.sin(time * 2.4 + r.phase) * 0.1;
    };
    return rig;
  }

  function buildArmor(variant) {
    const rig = baseRig('armor');
    const metal = rigMaterial(rig, variant.gold ? 0x8b7434 : 0x4b4f57, { rough: 0.42, metal: 0.72 });
    const dark = rigMaterial(rig, 0x272a30, { rough: 0.6, metal: 0.55 });
    const cloth = rigMaterial(rig, 0x4a1f22, { rough: 0.9 });
    const eye = rigBasic(rig, { color: 0xff4938, toneMapped: false });

    const legL = pivot(rig.flip, 0.16, 0.82, 0.1);
    addMesh(legL, GEO.box, dark, { y: -0.4, sx: 0.19, sy: 0.76, sz: 0.2 });
    addMesh(legL, GEO.box, metal, { y: -0.78, sx: 0.25, sy: 0.14, sz: 0.26 });
    const legR = pivot(rig.flip, -0.16, 0.82, -0.1);
    addMesh(legR, GEO.box, dark, { y: -0.4, sx: 0.19, sy: 0.76, sz: 0.2 });
    addMesh(legR, GEO.box, metal, { y: -0.78, sx: 0.25, sy: 0.14, sz: 0.26 });

    addMesh(rig.flip, GEO.box, cloth, { y: 0.98, sx: 0.48, sy: 0.32, sz: 0.28 });
    addMesh(rig.flip, GEO.box, metal, { y: 1.28, sx: 0.66, sy: 0.6, sz: 0.46 });
    addMesh(rig.flip, GEO.box, metal, { y: 1.52, sx: 0.78, sy: 0.14, sz: 0.5 });
    addMesh(rig.flip, GEO.box, dark, { y: 0.98, sx: 0.68, sy: 0.16, sz: 0.48 });
    const head = pivot(rig.flip, 0.02, 1.7, 0.02);
    addMesh(head, GEO.box, metal, { sx: 0.36, sy: 0.34, sz: 0.36 });
    addMesh(head, GEO.box, dark, { y: -0.01, z: 0.19, sx: 0.32, sy: 0.05, sz: 0.02 });
    addMesh(head, GEO.box, eye, { y: -0.01, z: 0.2, sx: 0.26, sy: 0.028, sz: 0.01 });
    addMesh(head, GEO.coneLow, metal, { y: 0.24, sx: 0.09, sy: 0.2, sz: 0.09 });

    const armL = pivot(rig.flip, 0.34, 1.48, 0.16);
    armL.rotation.z = 0.5;
    addMesh(armL, GEO.box, metal, { y: -0.3, sx: 0.18, sy: 0.62, sz: 0.18 });
    addMesh(armL, GEO.box, dark, { y: -0.6, sx: 0.16, sy: 0.12, sz: 0.16 });
    const armR = pivot(rig.flip, 0.32, 1.48, -0.16);
    armR.rotation.z = 0.9;
    addMesh(armR, GEO.box, metal, { y: -0.3, sx: 0.18, sy: 0.62, sz: 0.18 });
    addMesh(armR, GEO.box, dark, { y: -0.6, sx: 0.16, sy: 0.12, sz: 0.16 });

    const axe = pivot(armR, 0, -0.64, 0);
    axe.rotation.z = 0.3;
    addMesh(axe, GEO.cylinderLow, dark, { sx: 0.04, sy: 1.1, sz: 0.04 });
    addMesh(axe, GEO.box, metal, { x: 0.2, y: 0.36, sx: 0.42, sy: 0.34, sz: 0.06, rz: 0.1 });
    addMesh(axe, GEO.coneLow, metal, { x: 0.42, y: 0.36, sx: 0.18, sy: 0.24, sz: 0.06, rz: -Math.PI / 2 });

    rig.parts = { legL, legR, head, armL, armR, axe };
    rig.anim = (e, dt, time, r) => {
      const swing = Math.sin(r.phase);
      legL.rotation.z = swing * 0.36;
      legR.rotation.z = -swing * 0.36;
      armL.rotation.z = 0.5 - swing * 0.12;
      armR.rotation.z = 0.9 + swing * 0.14;
      head.rotation.z = Math.sin(time * 1.2 + r.phase) * 0.02;
      rig.flip.position.y = Math.abs(swing) * 0.025;
    };
    return rig;
  }

  function buildDoll() {
    const rig = baseRig('doll');
    const dress = rigMaterial(rig, 0x7a2f45, { rough: 0.85 });
    const porcelain = rigMaterial(rig, 0xe7dccb, { rough: 0.55 });
    const hair = rigMaterial(rig, 0x2a2026, { rough: 0.8 });
    const eye = rigBasic(rig, { color: 0xffe27a, toneMapped: false });

    addMesh(rig.flip, GEO.cone, dress, { y: 0.4, sx: 0.36, sy: 0.76, sz: 0.3 });
    addMesh(rig.flip, GEO.box, dress, { y: 0.78, sx: 0.28, sy: 0.3, sz: 0.22 });
    const head = pivot(rig.flip, 0, 1.1, 0);
    addMesh(head, GEO.sphere, porcelain, { sx: 0.22, sy: 0.24, sz: 0.2 });
    addMesh(head, GEO.sphere, hair, { y: 0.05, z: -0.03, sx: 0.24, sy: 0.22, sz: 0.22 });
    addMesh(head, GEO.sphereLow, hair, { x: -0.16, y: 0.02, z: 0.16, sx: 0.1, sy: 0.14, sz: 0.1 });
    addMesh(head, GEO.sphereLow, hair, { x: -0.16, y: 0.02, z: -0.16, sx: 0.1, sy: 0.14, sz: 0.1 });
    addMesh(head, GEO.box, eye, { y: -0.01, z: 0.2, sx: 0.18, sy: 0.03, sz: 0.02 });
    const armL = pivot(rig.flip, 0.24, 0.84, 0.08);
    addMesh(armL, GEO.box, porcelain, { y: -0.24, sx: 0.07, sy: 0.44, sz: 0.07 });
    const armR = pivot(rig.flip, 0.22, 0.84, -0.08);
    addMesh(armR, GEO.box, porcelain, { y: -0.24, sx: 0.07, sy: 0.44, sz: 0.07 });
    const legL = pivot(rig.flip, 0.1, 0.24, 0.05);
    addMesh(legL, GEO.box, porcelain, { y: -0.14, sx: 0.07, sy: 0.26, sz: 0.07 });
    const legR = pivot(rig.flip, -0.1, 0.24, -0.05);
    addMesh(legR, GEO.box, porcelain, { y: -0.14, sx: 0.07, sy: 0.26, sz: 0.07 });

    rig.parts = { head, armL, armR, legL, legR };
    rig.anim = (e, dt, time, r) => {
      const bob = Math.sin(time * 3.4 + r.phase);
      rig.flip.position.y = 0.1 + bob * 0.05;
      head.rotation.z = bob * 0.12;
      armL.rotation.z = 0.25 + bob * 0.18;
      armR.rotation.z = -0.2 - bob * 0.18;
      legL.rotation.z = bob * 0.1;
      legR.rotation.z = -bob * 0.1;
    };
    return rig;
  }

  function buildBlob() {
    const rig = baseRig('blob');
    const goo = rigMaterial(rig, 0x6a8a3c, { rough: 0.55, emissive: 0x16210c, emissiveIntensity: 0.5 });
    const gooDark = rigMaterial(rig, 0x4b642a, { rough: 0.6 });
    const eye = rigBasic(rig, { color: 0xfff08a, toneMapped: false });
    const body = pivot(rig.flip, 0, 0.34, 0);
    addMesh(body, GEO.sphere, goo, { sx: 0.5, sy: 0.34, sz: 0.4 });
    addMesh(body, GEO.sphereLow, gooDark, { x: -0.28, y: 0.1, sx: 0.24, sy: 0.2, sz: 0.3 });
    addMesh(body, GEO.sphereLow, gooDark, { x: 0.28, y: 0.06, sx: 0.2, sy: 0.16, sz: 0.26 });
    addMesh(body, GEO.box, eye, { y: 0.06, z: 0.36, x: 0.12, sx: 0.24, sy: 0.035, sz: 0.02 });
    rig.parts = { body };
    rig.anim = (e, dt, time, r) => {
      const squish = Math.sin(time * 2.7 + r.phase);
      body.scale.set(1 + squish * 0.06, 1 - squish * 0.08, 1);
      body.position.y = 0.34 + Math.abs(squish) * 0.03;
    };
    return rig;
  }

  function buildBrute(variant) {
    const rig = baseRig('brute');
    const hide = rigMaterial(rig, variant.flame ? 0x7a2f22 : 0x4a3b4d, { rough: 0.85 });
    const dark = rigMaterial(rig, 0x272029, { rough: 0.9 });
    const horn = rigMaterial(rig, 0xc9b78e, { rough: 0.7 });
    const eye = rigBasic(rig, { color: 0xff6a37, toneMapped: false });

    const legL = pivot(rig.flip, 0.2, 0.88, 0.1);
    addMesh(legL, GEO.box, hide, { y: -0.42, sx: 0.22, sy: 0.82, sz: 0.24 });
    const legR = pivot(rig.flip, -0.2, 0.88, -0.1);
    addMesh(legR, GEO.box, hide, { y: -0.42, sx: 0.22, sy: 0.82, sz: 0.24 });
    addMesh(rig.flip, GEO.box, hide, { y: 1.2, sx: 0.72, sy: 0.72, sz: 0.52 });
    addMesh(rig.flip, GEO.box, dark, { y: 0.96, sx: 0.74, sy: 0.2, sz: 0.54 });
    const head = pivot(rig.flip, 0.06, 1.68, 0.02);
    addMesh(head, GEO.sphereLow, hide, { sx: 0.26, sy: 0.24, sz: 0.24 });
    addMesh(head, GEO.box, eye, { y: 0.03, z: 0.22, sx: 0.24, sy: 0.04, sz: 0.02 });
    addMesh(head, GEO.coneLow, horn, { x: -0.12, y: 0.2, sx: 0.07, sy: 0.24, sz: 0.07, rz: 0.5 });
    addMesh(head, GEO.coneLow, horn, { x: 0.14, y: 0.2, sx: 0.07, sy: 0.24, sz: 0.07, rz: -0.5 });
    const armL = pivot(rig.flip, 0.38, 1.38, 0.18);
    addMesh(armL, GEO.box, hide, { y: -0.36, sx: 0.18, sy: 0.72, sz: 0.18 });
    addMesh(armL, GEO.sphereLow, hide, { y: -0.76, sx: 0.12, sy: 0.12, sz: 0.12 });
    const armR = pivot(rig.flip, 0.36, 1.38, -0.18);
    addMesh(armR, GEO.box, hide, { y: -0.36, sx: 0.18, sy: 0.72, sz: 0.18 });
    addMesh(armR, GEO.sphereLow, hide, { y: -0.76, sx: 0.12, sy: 0.12, sz: 0.12 });

    rig.parts = { legL, legR, head, armL, armR };
    rig.anim = (e, dt, time, r) => {
      const swing = Math.sin(r.phase * 0.8);
      legL.rotation.z = swing * 0.42;
      legR.rotation.z = -swing * 0.42;
      armL.rotation.z = 0.16 + swing * 0.25;
      armR.rotation.z = 0.12 - swing * 0.25;
      head.rotation.z = Math.sin(time * 1.5 + r.phase) * 0.05;
      rig.flip.position.y = Math.abs(swing) * 0.03;
    };
    return rig;
  }

  // Aria of Sorrow draws no health bar over normal enemies; damage feedback
  // is the hit flash and the damage number the engine emits.  The former
  // demo-only bar has been removed to stay faithful to the ROM.
  function createEnemyRig(enemy) {
    const name = String(enemy?.name || '');
    const id = Number(enemy?.entityId);
    const archetype = archetypeFor(name, id);
    const lower = name.toLowerCase();
    let rig;
    if (archetype === 'skeleton') {
      rig = buildSkeleton({ knight: /knight|gladiator|dead|headhunter/.test(lower), winged: /winged/.test(lower) });
    } else if (archetype === 'zombie') {
      rig = buildZombie({ officer: /officer|soldier/.test(lower) });
    } else if (archetype === 'flyer') {
      rig = buildFlyer({ fish: /fish|merman|triton|dragon/.test(lower) });
    } else if (archetype === 'medusa') {
      rig = buildMedusa();
    } else if (archetype === 'armor') {
      rig = buildArmor({ gold: /great|disc|bomber|final/.test(lower) });
    } else if (archetype === 'doll') {
      rig = buildDoll();
    } else if (archetype === 'blob') {
      rig = buildBlob();
    } else if (archetype === 'brute') {
      rig = buildBrute({ flame: /flame|demon|devil/.test(lower) });
    } else {
      rig = buildGhost({ dark: /nightmare|succubus|lilith|wraith|demon/.test(lower) });
    }
    rig.baseScale = scaleFor(name);
    rig.root.scale.setScalar(rig.baseScale * 0.72);
    const uidSeed = Number(enemy?.uid);
    rig.z = ACTOR_Z + 0.03 + hash1((Number.isFinite(uidSeed) ? uidSeed : 0) * 3.7) * 0.06;
    rig.root.position.z = rig.z;
    rig.archetype = archetype;
    return rig;
  }

  const enemyRigs = new Map();
  let enemyOrdinal = 0;

  function syncEnemies(state, dt, time) {
    const list = Array.isArray(state?.enemies) ? state.enemies : [];
    const seen = new Set();

    for (let i = 0; i < list.length; i += 1) {
      const enemy = list[i];
      if (!enemy) continue;
      const key = enemy.uid !== undefined && enemy.uid !== null
        ? String(enemy.uid)
        : `${enemy.name || 'enemy'}:${i}:${enemy.x}:${enemy.y}`;
      seen.add(key);
      let rig = enemyRigs.get(key);
      if (!rig) {
        if (enemyRigs.size >= ENEMY_CAPACITY_WARN) {
          // recycle the oldest rig rather than growing without bound
          const oldestKey = enemyRigs.keys().next().value;
          const oldest = enemyRigs.get(oldestKey);
          if (oldest) disposeRig(oldest);
          enemyRigs.delete(oldestKey);
        }
        rig = createEnemyRig(enemy);
        const uidNumber = Number(enemy.uid);
        rig.phase = hash1((Number.isFinite(uidNumber) ? uidNumber : enemyOrdinal) * 7.7 + enemyOrdinal) * Math.PI * 2;
        enemyOrdinal += 1;
        rig.root.visible = true;
        root.add(rig.root);
        enemyRigs.set(key, rig);
      }
      rig.last.x = Number.isFinite(enemy.x) ? enemy.x : rig.last.x;
      rig.last.y = Number.isFinite(enemy.y) ? enemy.y : rig.last.y;
      rig.last.facing = enemy.facing ?? rig.last.facing ?? 1;

      if (rig.dying) {
        // revived by a respawn: bring the rig back
        if (Number(enemy.hp) > 0 && enemy.state !== 'dead') {
          rig.dying = false;
          rig.deathT = 0;
          rig.root.rotation.z = 0;
          for (const material of rig.mats) {
            material.opacity = material.userData.baseOpacity;
            material.depthWrite = true;
          }
          for (const material of rig.extraMats) material.opacity = material.userData?.baseOpacity ?? 1;
        }
      }

      if (rig.dying) {
        if (Number(enemy.hp) <= 0 || enemy.state === 'dead') {
          if (advanceDying(rig, dt, time)) {
            disposeRig(rig);
            enemyRigs.delete(key);
          }
        }
        continue;
      }

      if (Number(enemy.hp) <= 0 || enemy.state === 'dead') {
        beginDying(rig);
        advanceDying(rig, dt, time);
        continue;
      }

      const x = Number.isFinite(enemy.x) ? enemy.x : rig.last.x;
      const y = Number.isFinite(enemy.y) ? enemy.y : rig.last.y;
      rig.root.position.set(x, y, rig.z);
      rig.flip.scale.x = (enemy.facing ?? 1) < 0 ? -1 : 1;
      rig.spawn = Math.min(1, rig.spawn + dt * 3.5);
      rig.root.scale.setScalar(rig.baseScale * (0.72 + 0.28 * smoothstep(0, 1, rig.spawn)));

      const speed = Math.abs(Number(enemy.vx) || 0);
      rig.phase += dt * (3.1 + speed * 1.5 + (enemy.state === 'chase' ? 1.8 : 0));
      if (rig.anim) rig.anim(enemy, dt, time, rig);

      setFlash(rig, (Number(enemy.hitFlash) || 0) > 0);
    }

    for (const [key, rig] of enemyRigs) {
      if (seen.has(key)) continue;
      if (!rig.dying) beginDying(rig);
      if (advanceDying(rig, dt, time)) {
        disposeRig(rig);
        enemyRigs.delete(key);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Red soul projectiles and platform boards                            */
  /* ------------------------------------------------------------------ */

  const projectileRigs = new Map();

  function syncProjectiles(state, time) {
    const list = Array.isArray(state?.projectiles) ? state.projectiles : [];
    const seen = new Set();
    for (const projectile of list) {
      const key = String(projectile.uid);
      seen.add(key);
      let mesh = projectileRigs.get(key);
      if (!mesh) {
        const coreMaterial = new THREE.MeshBasicMaterial({
          color: 0xcfefff, transparent: true, opacity: 0.95,
          blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
        });
        const haloMaterial = new THREE.MeshBasicMaterial({
          map: glowTexture, color: 0x7fe0d0, transparent: true, opacity: 0.75,
          blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
        });
        mesh = new THREE.Group();
        const core = new THREE.Mesh(GEO.sphere, coreMaterial);
        core.scale.setScalar(0.16);
        const halo = new THREE.Mesh(GEO.plane, haloMaterial);
        halo.scale.set(1.3, 1.3, 1);
        mesh.add(core, halo);
        root.add(mesh);
        projectileRigs.set(key, mesh);
      }
      mesh.position.set(
        Number(projectile.x) || 0,
        Number(projectile.y) || 0,
        ACTOR_Z + 0.4,
      );
      const pulse = 1 + Math.sin(time * 16 + (Number(projectile.uid) || 0)) * 0.1;
      mesh.scale.setScalar(pulse);
    }
    for (const [key, mesh] of projectileRigs) {
      if (seen.has(key)) continue;
      mesh.traverse((object) => {
        if (object.isMesh && object.material) object.material.dispose();
      });
      mesh.removeFromParent();
      projectileRigs.delete(key);
    }
  }

  const PLATFORM_CAPACITY = 64;
  const platformMaterial = new THREE.MeshStandardMaterial({
    color: 0x514a3f, roughness: 0.92, metalness: 0.04, flatShading: true,
  });
  const platformMesh = new THREE.InstancedMesh(GEO.box, platformMaterial, PLATFORM_CAPACITY);
  platformMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  platformMesh.frustumCulled = false;
  platformMesh.count = 0;
  root.add(platformMesh);

  function syncPlatforms(state) {
    const list = Array.isArray(state?.platforms) ? state.platforms : [];
    const count = Math.min(list.length, PLATFORM_CAPACITY);
    for (let i = 0; i < count; i += 1) {
      const platform = list[i];
      tmpDummy.position.set(
        Number(platform.x) || 0,
        (Number(platform.y) || 0) - 0.09,
        ACTOR_Z - 0.05,
      );
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(Math.max(0.5, Number(platform.width) || 2), 0.18, 0.72);
      tmpDummy.updateMatrix();
      platformMesh.setMatrixAt(i, tmpDummy.matrix);
    }
    platformMesh.count = count;
    platformMesh.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Instanced prop pools                                                */
  /* ------------------------------------------------------------------ */

  const PICKUP_CAPACITY = 48;
  const CANDLE_CAPACITY = 64;
  const BREAKABLE_CAPACITY = 32;

  const pickupMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const pickupMesh = new THREE.InstancedMesh(GEO.octahedron, pickupMaterial, PICKUP_CAPACITY);
  pickupMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pickupMesh.frustumCulled = false;
  pickupMesh.count = 0;
  root.add(pickupMesh);

  const pickupHaloMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: 0xffffff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const pickupHaloMesh = new THREE.InstancedMesh(GEO.plane, pickupHaloMaterial, PICKUP_CAPACITY);
  pickupHaloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pickupHaloMesh.frustumCulled = false;
  pickupHaloMesh.count = 0;
  root.add(pickupHaloMesh);

  const candleBodyMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.02 });
  const candleBodyMesh = new THREE.InstancedMesh(GEO.cylinder, candleBodyMaterial, CANDLE_CAPACITY);
  candleBodyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  candleBodyMesh.frustumCulled = false;
  candleBodyMesh.count = 0;
  root.add(candleBodyMesh);

  const candleFlameMaterial = new THREE.MeshBasicMaterial({
    map: flameTexture,
    color: 0xffffff,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const candleFlameMesh = new THREE.InstancedMesh(GEO.plane, candleFlameMaterial, CANDLE_CAPACITY);
  candleFlameMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  candleFlameMesh.frustumCulled = false;
  candleFlameMesh.count = 0;
  root.add(candleFlameMesh);

  const candleGlowMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: 0xffa850,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const candleGlowMesh = new THREE.InstancedMesh(GEO.plane, candleGlowMaterial, CANDLE_CAPACITY);
  candleGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  candleGlowMesh.frustumCulled = false;
  candleGlowMesh.count = 0;
  root.add(candleGlowMesh);

  const bracketMaterial = new THREE.MeshStandardMaterial({ color: 0x2f2a26, roughness: 0.6, metalness: 0.5 });
  const bracketMesh = new THREE.InstancedMesh(GEO.box, bracketMaterial, CANDLE_CAPACITY);
  bracketMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bracketMesh.frustumCulled = false;
  bracketMesh.count = 0;
  root.add(bracketMesh);

  const breakableMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.03, flatShading: true });
  const breakableMesh = new THREE.InstancedMesh(GEO.box, breakableMaterial, BREAKABLE_CAPACITY);
  breakableMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  breakableMesh.frustumCulled = false;
  breakableMesh.count = 0;
  root.add(breakableMesh);

  // Gates and doors: real OBJECT_ID_GATE / BOSS_DOOR / ... records, drawn as
  // two posts, a lintel and a faint energy veil at the ROM coordinate.
  const GATE_CAPACITY = 16;
  const gateMaterial = new THREE.MeshStandardMaterial({
    color: 0x3d4657, roughness: 0.5, metalness: 0.55,
  });
  const gateFrameMesh = new THREE.InstancedMesh(GEO.box, gateMaterial, GATE_CAPACITY * 3);
  gateFrameMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  gateFrameMesh.frustumCulled = false;
  gateFrameMesh.count = 0;
  root.add(gateFrameMesh);

  const gateGlowMaterial = new THREE.MeshBasicMaterial({
    color: 0x8fd8ff,
    transparent: true,
    opacity: 0.15,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const gateGlowMesh = new THREE.InstancedMesh(GEO.plane, gateGlowMaterial, GATE_CAPACITY);
  gateGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  gateGlowMesh.frustumCulled = false;
  gateGlowMesh.count = 0;
  root.add(gateGlowMesh);

  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: 0x000000,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const shadowMesh = new THREE.InstancedMesh(GEO.plane, shadowMaterial, 64);
  shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shadowMesh.frustumCulled = false;
  shadowMesh.count = 0;
  shadowMesh.renderOrder = 1;
  root.add(shadowMesh);

  function ensureInstanceColor(mesh, index, color) {
    // setColorAt allocates the full-capacity instance color buffer on first use
    mesh.setColorAt(index, color);
  }

  /* ------------------------------------------------------------------ */
  /* Pickups                                                             */
  /* ------------------------------------------------------------------ */

  function syncPickups(state, time) {
    const pickups = Array.isArray(state?.pickups) ? state.pickups : [];
    let count = 0;
    for (let i = 0; i < pickups.length && count < PICKUP_CAPACITY; i += 1) {
      const item = pickups[i];
      if (!item || item.taken) continue;
      const x = Number(item.x) || 0;
      const y = Number(item.y) || 0;
      const uidNumber = Number(item.uid);
      const phase = hash1((Number.isFinite(uidNumber) ? uidNumber : i) * 4.3) * Math.PI * 2;
      const bob = Math.sin(time * 2.2 + phase) * 0.08;
      const weapon = /sword|blade|katana|lance|spear|axe|hammer|knife|rapier|whip|vjaya|yasutsuna|cestus|falchion|sabre|saber|claymore|javelin/.test(String(item.name || '').toLowerCase());
      const soulType = item.soulType;
      // Enemy_DropRewards' mana pickup: small (3% max MP) or large (15%);
      // draw it in the blue pickup palette and give the large one a bigger
      // silhouette, as the ROM's two sprite frames do.
      const mana = item.type === 'mana';
      const manaScale = mana && item.large ? 1.3 : 1;
      const scaleY = (soulType ? 0.42 : mana ? 0.34 : weapon ? 0.5 : 0.28) * manaScale;

      tmpDummy.position.set(x, y + 0.62 + bob, ACTOR_Z + 0.1);
      tmpDummy.rotation.set(0, time * 1.8 + phase, phase * 0.3);
      tmpDummy.scale.set((soulType ? 0.24 : 0.16) * manaScale, scaleY, (soulType ? 0.24 : 0.16) * manaScale);
      tmpDummy.updateMatrix();
      pickupMesh.setMatrixAt(count, tmpDummy.matrix);

      tmpColor.setHex(mana ? 0x5f97d4 : SOUL_PICKUP_COLORS[soulType] || itemColor(item.name));
      ensureInstanceColor(pickupMesh, count, tmpColor);

      tmpDummy.position.set(x, y + 0.62 + bob, ACTOR_Z + 0.06);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(0.95, 0.95, 1);
      tmpDummy.updateMatrix();
      pickupHaloMesh.setMatrixAt(count, tmpDummy.matrix);
      tmpColor.multiplyScalar(0.75);
      ensureInstanceColor(pickupHaloMesh, count, tmpColor);
      count += 1;
    }
    pickupMesh.count = count;
    pickupHaloMesh.count = count;
    pickupMesh.instanceMatrix.needsUpdate = true;
    pickupHaloMesh.instanceMatrix.needsUpdate = true;
    if (pickupMesh.instanceColor) pickupMesh.instanceColor.needsUpdate = true;
    if (pickupHaloMesh.instanceColor) pickupHaloMesh.instanceColor.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Props: candles, breakables, save/warp points                        */
  /* ------------------------------------------------------------------ */

  const saveRigs = new Map();

  function createSaveRig(prop, warp) {
    const uidNumber = Number(prop.uid);
    const rig = {
      root: new THREE.Group(),
      mats: [],
      extraMats: [],
      crystal: null,
      glowMat: null,
      phase: hash1((Number.isFinite(uidNumber) ? uidNumber : 0) * 3.1) * Math.PI * 2,
    };
    const baseColor = warp ? 0xb07cff : 0x63f0e0;
    const base = rigMaterial(rig, 0x2a3138, { rough: 0.55, metal: 0.55 });
    const crystalMat = rigMaterial(rig, baseColor, {
      rough: 0.25, metal: 0.15, emissive: baseColor, emissiveIntensity: 1.25,
    });
    rig.mats.forEach((material) => { material.userData.baseOpacity = 1; });
    rig.glowMat = rigBasic(rig, {
      map: glowTexture,
      color: baseColor,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    addMesh(rig.root, GEO.torus, base, { y: 0.06, sx: 0.56, sy: 0.56, sz: 0.56, rx: Math.PI / 2 });
    addMesh(rig.root, GEO.box, base, { y: 0.1, sx: 0.42, sy: 0.14, sz: 0.42 });
    rig.crystal = addMesh(rig.root, GEO.octahedron, crystalMat, { y: 0.9, sx: 0.24, sy: 0.5, sz: 0.24 });
    addMesh(rig.root, GEO.plane, rig.glowMat, { y: 0.9, z: 0.02, sx: 1.5, sy: 1.9 });
    root.add(rig.root);
    return rig;
  }

  function disposeSaveRig(rig) {
    for (const material of rig.mats) material.dispose();
    for (const material of rig.extraMats) material.dispose();
    rig.root.removeFromParent();
  }

  function syncProps(state, dt, time) {
    const props = Array.isArray(state?.props) ? state.props : [];
    let candleCount = 0;
    let bracketCount = 0;
    let breakCount = 0;
    let gateCount = 0;
    const seenSaves = new Set();

    for (let i = 0; i < props.length; i += 1) {
      const prop = props[i];
      if (!prop) continue;
      const name = String(prop.name || '').toLowerCase();
      const x = Number(prop.x) || 0;
      const y = Number(prop.y) || 0;
      const z = ACTOR_Z + 0.02;
      const broken = Boolean(prop.broken);

      const isCandle = /candle|flickering flame/.test(name);
      const isSave = /save point|save room/.test(name) || (name.includes('save') && !name.includes('warp'));
      const isWarp = /warp/.test(name);
      const isBreakable = /break|pot|crate|barrel|boulder|statue|block/.test(name);
      const isGate = /gate|door/.test(name) && !isBreakable;

      if (isCandle && !broken && candleCount < CANDLE_CAPACITY) {
        const uidNumber = Number(prop.uid);
        const phase = hash1((Number.isFinite(uidNumber) ? uidNumber : i) * 5.7) * Math.PI * 2;
        const flicker = 0.9 + Math.sin(time * 14 + phase) * 0.1;
        const index = candleCount;
        tmpDummy.position.set(x, y + 0.16, z);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(0.07, 0.32, 0.07);
        tmpDummy.updateMatrix();
        candleBodyMesh.setMatrixAt(index, tmpDummy.matrix);
        tmpColor.setHex(0xd8cbaa).multiplyScalar(0.9 + hash1(index * 3.3) * 0.2);
        ensureInstanceColor(candleBodyMesh, index, tmpColor);

        tmpDummy.position.set(x, y + 0.43, z + 0.01);
        tmpDummy.rotation.set(0, 0, Math.sin(time * 4 + phase) * 0.06);
        tmpDummy.scale.set(0.26, 0.52 * flicker, 1);
        tmpDummy.updateMatrix();
        candleFlameMesh.setMatrixAt(index, tmpDummy.matrix);
        tmpColor.setHex(0xffd28a).multiplyScalar(0.9 + hash1(index * 8.1) * 0.2);
        ensureInstanceColor(candleFlameMesh, index, tmpColor);

        tmpDummy.position.set(x, y + 0.46, z - 0.01);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(0.9, 1.1, 1);
        tmpDummy.updateMatrix();
        candleGlowMesh.setMatrixAt(index, tmpDummy.matrix);
        tmpColor.setHex(0xffa14d).multiplyScalar(0.8 + flicker * 0.2);
        ensureInstanceColor(candleGlowMesh, index, tmpColor);

        if (y > 1.2 && bracketCount < CANDLE_CAPACITY) {
          tmpDummy.position.set(x, y + 0.02, z - 0.09);
          tmpDummy.rotation.set(0, 0, 0);
          tmpDummy.scale.set(0.18, 0.26, 0.1);
          tmpDummy.updateMatrix();
          bracketMesh.setMatrixAt(bracketCount, tmpDummy.matrix);
          bracketCount += 1;
        }
        candleCount += 1;
      } else if ((isSave || isWarp) && !broken) {
        const key = prop.uid !== undefined && prop.uid !== null ? String(prop.uid) : `${prop.name}:${i}`;
        seenSaves.add(key);
        let rig = saveRigs.get(key);
        if (!rig) {
          rig = createSaveRig(prop, isWarp);
          saveRigs.set(key, rig);
        }
        rig.root.position.set(x, y, z);
        rig.phase += dt;
        rig.crystal.rotation.y = time * 1.2 + rig.phase;
        rig.crystal.position.y = 0.9 + Math.sin(time * 1.7 + rig.phase) * 0.09;
        rig.glowMat.opacity = 0.32 + Math.sin(time * 2.2 + rig.phase) * 0.12;
      } else if (isBreakable && !broken && breakCount < BREAKABLE_CAPACITY) {
        tmpDummy.position.set(x, y + 0.36, z);
        tmpDummy.rotation.set(0, hash1(breakCount * 2.7) * 0.6, (hash1(breakCount * 4.1) - 0.5) * 0.1);
        tmpDummy.scale.set(0.56, 0.68, 0.48);
        tmpDummy.updateMatrix();
        breakableMesh.setMatrixAt(breakCount, tmpDummy.matrix);
        tmpColor.setHex(0x726a61).multiplyScalar(0.82 + hash1(breakCount * 6.3) * 0.3);
        ensureInstanceColor(breakableMesh, breakCount, tmpColor);
        breakCount += 1;
      } else if (isGate && !broken && gateCount < GATE_CAPACITY) {
        const width = 1.5;
        const height = 2.9;
        const post = 0.16;
        const frameZ = z - 0.02;
        const postX = width / 2 - post / 2;
        for (let side = 0; side < 2; side += 1) {
          tmpDummy.position.set(x + (side === 0 ? -postX : postX), y + height / 2, frameZ);
          tmpDummy.rotation.set(0, 0, 0);
          tmpDummy.scale.set(post, height, 0.26);
          tmpDummy.updateMatrix();
          gateFrameMesh.setMatrixAt(gateCount * 3 + side, tmpDummy.matrix);
        }
        tmpDummy.position.set(x, y + height, frameZ);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(width, post, 0.26);
        tmpDummy.updateMatrix();
        gateFrameMesh.setMatrixAt(gateCount * 3 + 2, tmpDummy.matrix);

        tmpDummy.position.set(x, y + height / 2 - 0.04, z + 0.03);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(width - post * 2, height - post, 1);
        tmpDummy.updateMatrix();
        gateGlowMesh.setMatrixAt(gateCount, tmpDummy.matrix);
        gateCount += 1;
      }
    }

    candleBodyMesh.count = candleCount;
    candleFlameMesh.count = candleCount;
    candleGlowMesh.count = candleCount;
    bracketMesh.count = bracketCount;
    breakableMesh.count = breakCount;
    gateFrameMesh.count = gateCount * 3;
    gateGlowMesh.count = gateCount;
    candleBodyMesh.instanceMatrix.needsUpdate = true;
    candleFlameMesh.instanceMatrix.needsUpdate = true;
    candleGlowMesh.instanceMatrix.needsUpdate = true;
    bracketMesh.instanceMatrix.needsUpdate = true;
    breakableMesh.instanceMatrix.needsUpdate = true;
    gateFrameMesh.instanceMatrix.needsUpdate = true;
    gateGlowMesh.instanceMatrix.needsUpdate = true;
    for (const mesh of [candleBodyMesh, candleFlameMesh, candleGlowMesh, breakableMesh]) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    for (const [key, rig] of saveRigs) {
      if (seenSaves.has(key)) continue;
      disposeSaveRig(rig);
      saveRigs.delete(key);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Shadows                                                             */
  /* ------------------------------------------------------------------ */

  function matrixShadow(x, y, z, width, length) {
    tmpDummy.position.set(x, 0.028, z + 0.05);
    tmpDummy.rotation.set(-Math.PI / 2, 0, 0);
    tmpDummy.scale.set(width, length, 1);
    tmpDummy.updateMatrix();
    return tmpDummy.matrix;
  }

  function syncShadows(state) {
    let count = 0;
    const p = state?.player;
    if (p && playerRig && !playerRig.dying) {
      const height = Math.max(0, Number(p.y) || 0);
      const shrink = clamp(1 - height * 0.045, 0.35, 1);
      shadowMesh.setMatrixAt(count, matrixShadow(Number(p.x) || 0, 0, playerRig.z, 0.95 * shrink, 0.42 * shrink));
      count += 1;
    }
    for (const rig of enemyRigs.values()) {
      if (count >= 64) break;
      if (rig.dying && rig.deathT > 0.35) continue;
      const height = Math.max(0, rig.last.y || 0);
      const shrink = clamp(1 - height * 0.04, 0.3, 1);
      const width = 0.9 * rig.baseScale * shrink;
      shadowMesh.setMatrixAt(count, matrixShadow(rig.root.position.x, 0, rig.z, width, width * 0.44));
      count += 1;
    }
    shadowMesh.count = count;
    shadowMesh.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  function sync(state, dt, time) {
    if (!state) return;
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    const clock = Number.isFinite(time) ? time : 0;
    syncPlayer(state, step, clock);
    syncEnemies(state, step, clock);
    syncPickups(state, clock);
    syncProjectiles(state, clock);
    syncPlatforms(state);
    syncProps(state, step, clock);
    syncShadows(state);
  }

  function clear() {
    for (const rig of enemyRigs.values()) disposeRig(rig);
    enemyRigs.clear();
    for (const rig of saveRigs.values()) disposeSaveRig(rig);
    saveRigs.clear();
    if (playerRig) {
      disposeRig(playerRig);
      playerRig = null;
    }
    for (const [, mesh] of projectileRigs) {
      mesh.traverse((object) => {
        if (object.isMesh && object.material) object.material.dispose();
      });
      mesh.removeFromParent();
    }
    projectileRigs.clear();
    platformMesh.count = 0;
    pickupMesh.count = 0;
    pickupHaloMesh.count = 0;
    candleBodyMesh.count = 0;
    candleFlameMesh.count = 0;
    candleGlowMesh.count = 0;
    bracketMesh.count = 0;
    breakableMesh.count = 0;
    gateFrameMesh.count = 0;
    gateGlowMesh.count = 0;
    shadowMesh.count = 0;
  }

  function dispose() {
    clear();
    root.removeFromParent();
    platformMaterial.dispose();
    pickupMaterial.dispose();
    pickupHaloMaterial.dispose();
    candleBodyMaterial.dispose();
    candleFlameMaterial.dispose();
    candleGlowMaterial.dispose();
    bracketMaterial.dispose();
    breakableMaterial.dispose();
    gateMaterial.dispose();
    gateGlowMaterial.dispose();
    shadowMaterial.dispose();
  }

  return { sync, clear, dispose };
}
