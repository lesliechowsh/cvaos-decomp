import {
  getStoneMaps,
  getWoodMaps,
  getClothMaps,
  getMetalTexture,
  getGlowTexture,
  getBeamTexture,
  getFogTexture,
  getMoonTexture,
  getSkyTexture,
  repeatTexture,
} from './textures.js';

/*
 * Room + parallax world for the 2.5D castle demo.
 *
 * Coordinate contract: one world unit = 32 source pixels, room origin at the
 * bottom-left corner, +x right, +y up. The play plane is z = 0; the back wall
 * sits behind it and the parallax sky behind that. Only state.camera/player/
 * roomKey are read here; nothing in the logic state is written.
 */

const AREA_COLOR_FALLBACK = [
  '#c8553d', '#8e5ea2', '#4f7cac', '#c06c84', '#6a994e', '#2a9d8f',
  '#e9c46a', '#3d5a80', '#b5651d', '#d4a373', '#7f4f24', '#9d4edd',
];

const AREA_TAGS = [
  'hall', 'chapel', 'study', 'ballroom', 'quarters', 'garden',
  'clock', 'reservoir', 'arena', 'topfloor', 'forbidden', 'realm',
];

const TAG_KEYWORDS = [
  ['chapel', 'chapel'],
  ['study', 'study'],
  ['dance', 'ballroom'],
  ['quarter', 'quarters'],
  ['garden', 'garden'],
  ['clock', 'clock'],
  ['reservoir', 'reservoir'],
  ['arena', 'arena'],
  ['top', 'topfloor'],
  ['forbidden', 'forbidden'],
  ['realm', 'realm'],
  ['chaotic', 'realm'],
  ['corridor', 'hall'],
];

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function hash1(value) {
  const v = Math.sin(value * 127.1 + 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

function normalise(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function resolveTag(areaId, area, room) {
  const text = `${area?.short || ''} ${area?.name || ''} ${room?.areaName || ''}`.toLowerCase();
  for (const [keyword, tag] of TAG_KEYWORDS) {
    if (text.includes(keyword)) return tag;
  }
  return AREA_TAGS[areaId] || 'hall';
}

function makeAreaStyle(THREE, areaId, area, room) {
  const id = Number.isFinite(areaId) ? areaId : Number(area?.id ?? room?.area ?? 0);
  const fallback = AREA_COLOR_FALLBACK[((id % 12) + 12) % 12] || '#8a93a8';
  const accent = new THREE.Color(area?.color || fallback);
  const hsl = {};
  accent.getHSL(hsl);
  const hue = Number.isFinite(hsl.h) ? hsl.h : 0.03;
  const saturation = Number.isFinite(hsl.s) ? hsl.s : 0.4;
  const lightness = Number.isFinite(hsl.l) ? hsl.l : 0.45;
  const tag = resolveTag(id, area, room);

  const muted = new THREE.Color().setHSL(hue, Math.min(0.5, saturation * 0.62), Math.max(0.2, Math.min(0.36, lightness * 0.62)));
  const banner = new THREE.Color().setHSL(hue, Math.min(0.55, saturation * 0.7), 0.4);
  const wallTint = new THREE.Color(0x948a82).lerp(muted, 0.3).multiplyScalar(0.74);
  const floorTint = new THREE.Color(0x81756c).lerp(muted, 0.26).multiplyScalar(0.68);
  const trimTint = new THREE.Color(0x5b4a3f).lerp(muted, 0.18).multiplyScalar(0.78);
  const fog = new THREE.Color(0x0b0c13).lerp(muted, 0.16);
  const silhouetteFar = new THREE.Color(0x05070c).lerp(muted, 0.03);
  const silhouetteMid = new THREE.Color(0x080a10).lerp(muted, 0.04);

  let windowColor = new THREE.Color(0x9db7e8).lerp(muted, 0.22);
  let fogDensity = 0.027;
  let beamOpacity = 0.115;

  if (tag === 'chapel') {
    windowColor = new THREE.Color(0xc59ae8).lerp(muted, 0.2);
    beamOpacity = 0.14;
  } else if (tag === 'garden') {
    windowColor = new THREE.Color(0x8fd2c8);
    fogDensity = 0.032;
  } else if (tag === 'reservoir') {
    windowColor = new THREE.Color(0x6fa4d8);
    fogDensity = 0.036;
    fog.lerp(new THREE.Color(0x12283a), 0.28);
  } else if (tag === 'realm') {
    windowColor = new THREE.Color(0xa77bff);
    fog.lerp(new THREE.Color(0x2a1050), 0.22);
    fogDensity = 0.03;
    beamOpacity = 0.13;
  } else if (tag === 'forbidden') {
    windowColor = new THREE.Color(0xd58a6a);
    fog.lerp(new THREE.Color(0x2a0d0a), 0.16);
  } else if (tag === 'clock') {
    windowColor = new THREE.Color(0xd9c07a);
  } else if (tag === 'arena') {
    windowColor = new THREE.Color(0xd8a46a);
  } else if (tag === 'topfloor') {
    windowColor = new THREE.Color(0xb9cdf4);
    beamOpacity = 0.14;
  }

  return {
    id,
    tag,
    accent,
    muted,
    banner,
    wallTint,
    floorTint,
    trimTint,
    fog,
    fogDensity,
    silhouetteFar,
    silhouetteMid,
    windowColor,
    beamOpacity,
    mistColor: new THREE.Color(0x93a2bd).lerp(muted, 0.3),
    water: tag === 'reservoir',
    vines: tag === 'garden',
    gear: tag === 'clock',
    shards: tag === 'realm',
    embers: tag === 'forbidden' || tag === 'realm',
  };
}

/* ------------------------------------------------------------------ */
/* Factory                                                             */
/* ------------------------------------------------------------------ */

export function createWorld(THREE, scene, data, opts = {}) {
  if (!THREE || !scene) throw new Error('createWorld: THREE and scene are required');

  const maxCandleLights = Math.max(0, Math.min(6, opts.candleLights ?? 4));
  const roomSlots = {
    sky: new THREE.Group(),
    far: new THREE.Group(),
    mid: new THREE.Group(),
    room: new THREE.Group(),
    fore: new THREE.Group(),
  };
  const root = new THREE.Group();
  root.name = 'world';
  const lightsGroup = new THREE.Group();
  lightsGroup.name = 'world-lights';
  root.add(roomSlots.sky, roomSlots.far, roomSlots.mid, roomSlots.room, roomSlots.fore, lightsGroup);
  scene.add(root);

  roomSlots.sky.name = 'world-sky';
  roomSlots.far.name = 'world-far';
  roomSlots.mid.name = 'world-mid';
  roomSlots.room.name = 'world-room';
  roomSlots.fore.name = 'world-fore';

  const previousFog = scene.fog;
  let previousFogCaptured = true;

  /* ------------------------------------------------------------------ */
  /* Persistent lights                                                   */
  /* ------------------------------------------------------------------ */

  const hemisphere = new THREE.HemisphereLight(0x8fa4d4, 0x120f16, 0.72);
  const moonLight = new THREE.DirectionalLight(0xa9c2ef, 1.35);
  moonLight.name = 'moonlight';
  moonLight.target.position.set(0, 0, 0);
  root.add(moonLight, moonLight.target);
  lightsGroup.add(hemisphere);

  const candleLights = [];
  for (let i = 0; i < maxCandleLights; i += 1) {
    const light = new THREE.PointLight(0xff9d54, 0, 7.5, 2);
    light.name = `candle-light-${i}`;
    light.visible = false;
    candleLights.push(light);
    lightsGroup.add(light);
  }
  const chandelierLight = new THREE.PointLight(0xffc27d, 0, 11, 2);
  chandelierLight.name = 'chandelier-light';
  chandelierLight.visible = false;
  lightsGroup.add(chandelierLight);

  /* ------------------------------------------------------------------ */
  /* Per-room state                                                      */
  /* ------------------------------------------------------------------ */

  let current = {
    room: null,
    area: null,
    style: null,
    width: 16,
    height: 10,
    floorY: 0,
    assets: null,
    candleSpots: [],
    chandeliers: [],
    flames: null,
    beams: null,
    fogPlanes: [],
    dust: null,
    stagePieces: [],
    lightTimer: 0,
    lightSpots: [],
  };
  let visible = true;

  const tmpColor = new THREE.Color();
  const tmpDummy = new THREE.Object3D();

  function newAssets() {
    return { geometries: new Set(), materials: new Set(), textures: new Set() };
  }

  function trackGeometry(geometry) {
    current.assets.geometries.add(geometry);
    return geometry;
  }

  function trackMaterial(material) {
    current.assets.materials.add(material);
    return material;
  }

  function trackTexture(texture) {
    current.assets.textures.add(texture);
    return texture;
  }

  function stdMaterial(params) {
    return trackMaterial(new THREE.MeshStandardMaterial(params));
  }

  function basicMaterial(params) {
    return trackMaterial(new THREE.MeshBasicMaterial(params));
  }

  function pointsMaterial(params) {
    return trackMaterial(new THREE.PointsMaterial(params));
  }

  function mapClone(base, rx, ry) {
    return trackTexture(repeatTexture(base, rx, ry));
  }

  function makeInstanced(group, geometry, material, count, { dynamic = false, visibleWhenEmpty = true } = {}) {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.count = count;
    mesh.visible = count > 0 || visibleWhenEmpty;
    mesh.frustumCulled = false;
    if (dynamic) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(mesh);
    return mesh;
  }

  function disposeGroup(group) {
    // geometry/material/texture disposal is handled by the per-room asset sets
    group.clear();
  }

  function disposeAssets(assets) {
    if (!assets) return;
    for (const texture of assets.textures) texture.dispose();
    for (const material of assets.materials) material.dispose();
    for (const geometry of assets.geometries) geometry.dispose();
    assets.textures.clear();
    assets.materials.clear();
    assets.geometries.clear();
  }

  function clearRoom() {
    disposeGroup(roomSlots.sky);
    disposeGroup(roomSlots.far);
    disposeGroup(roomSlots.mid);
    disposeGroup(roomSlots.room);
    disposeGroup(roomSlots.fore);
    disposeAssets(current.assets);
    current.assets = null;
    current.chandeliers.length = 0;
    current.fogPlanes.length = 0;
    current.stagePieces.length = 0;
    current.candleSpots.length = 0;
    current.beams = null;
    current.flames = null;
    current.dust = null;
  }

  /* ------------------------------------------------------------------ */
  /* Backdrop                                                            */
  /* ------------------------------------------------------------------ */

  function buildSky(style, width, height) {
    const group = roomSlots.sky;
    const skyTop = new THREE.Color(0x101c35).lerp(style.muted, 0.12);
    const skyMid = new THREE.Color(0x2e476f).lerp(style.muted, 0.18);
    const skyBottom = new THREE.Color(0x4b6b9e).lerp(style.muted, 0.24);
    const skyTexture = getSkyTexture(skyTop, skyMid, skyBottom, style.accent);
    const skyGeometry = trackGeometry(new THREE.PlaneGeometry(210, 120));
    const skyMaterial = basicMaterial({
      map: skyTexture,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    const sky = new THREE.Mesh(skyGeometry, skyMaterial);
    sky.position.set(0, 4, -1);
    sky.renderOrder = -100;
    group.add(sky);

    const starCount = 240;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i += 1) {
      starPositions[i * 3] = (hash1(i * 3.1) - 0.5) * 150;
      starPositions[i * 3 + 1] = 1 + hash1(i * 7.7) * 26;
      starPositions[i * 3 + 2] = 0.5 + hash1(i * 2.3) * 2;
      const tint = 0.65 + hash1(i * 5.3) * 0.35;
      starColors[i * 3] = tint * 0.8;
      starColors[i * 3 + 1] = tint * 0.88;
      starColors[i * 3 + 2] = tint;
    }
    const starGeometry = trackGeometry(new THREE.BufferGeometry());
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeometry.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
    const stars = new THREE.Points(
      starGeometry,
      pointsMaterial({
        size: 0.3,
        map: getGlowTexture(),
        vertexColors: true,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
        toneMapped: false,
        fog: false,
      }),
    );
    stars.frustumCulled = false;
    group.add(stars);

    const moon = new THREE.Mesh(
      trackGeometry(new THREE.PlaneGeometry(6.5, 6.5)),
      basicMaterial({
        map: getMoonTexture(),
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        fog: false,
      }),
    );
    // The sky group follows the camera, so a small screen-space offset puts
    // the moon in the upper part of the right-hand window.
    // Push the moon far to the right of the camera-following sky group; its
    // perspective offset then lines up with the right-hand window opening.
    moon.position.set(13.3, 4.9, 0.8);
    group.add(moon);

    const moonHalo = new THREE.Mesh(
      trackGeometry(new THREE.PlaneGeometry(20, 20)),
      basicMaterial({
        map: getGlowTexture(),
        color: 0x8fb0e8,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        fog: false,
      }),
    );
    moonHalo.position.set(13.3, 4.7, 0.4);
    group.add(moonHalo);

    const cloudTexture = getFogTexture();
    for (let i = 0; i < 2; i += 1) {
      const material = basicMaterial({
        map: trackTexture(cloudTexture.clone()),
        color: 0x39465e,
        transparent: true,
        opacity: i === 0 ? 0.085 : 0.055,
        depthWrite: false,
        fog: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      });
      material.map.wrapS = THREE.RepeatWrapping;
      material.map.wrapT = THREE.RepeatWrapping;
      material.map.repeat.set(3.5, 1);
      material.map.needsUpdate = true;
      const cloud = new THREE.Mesh(trackGeometry(new THREE.PlaneGeometry(170, 16 + i * 12)), material);
      cloud.position.set(0, 2 - i * 3.5, 1.5 + i);
      cloud.renderOrder = -90;
      group.add(cloud);
      current.fogPlanes.push({ texture: material.map, speed: i === 0 ? 0.007 : -0.0045 });
    }
  }

  function buildSilhouettes(style, width, height) {
    const far = roomSlots.far;
    const mid = roomSlots.mid;

    const farBoxGeometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const farConeGeometry = trackGeometry(new THREE.ConeGeometry(0.62, 1, 4));
    const farMaterial = basicMaterial({ color: style.silhouetteFar, fog: false, toneMapped: false });
    const farSpireMaterial = basicMaterial({ color: style.silhouetteFar.clone().multiplyScalar(1.18), fog: false, toneMapped: false });

    const towers = 28;
    const farBoxes = makeInstanced(far, farBoxGeometry, farMaterial, towers * 2);
    const farSpires = makeInstanced(far, farConeGeometry, farSpireMaterial, towers);
    let boxIndex = 0;
    let spireIndex = 0;
    for (let i = 0; i < towers; i += 1) {
      const x = -70 + (i + 0.1 + hash1(i * 2.7) * 0.8) * (140 / towers);
      // Leave a gap in the distant skyline behind the moonlit right window.
      if (x > 6 && x < 14) continue;
      const towerWidth = 1.4 + hash1(i * 4.1) * 3.2;
      const towerHeight = 13 + hash1(i * 9.3) * 7;
      const baseY = -9;
      tmpDummy.position.set(x, baseY + towerHeight / 2, 0);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(towerWidth, towerHeight, 1.4);
      tmpDummy.updateMatrix();
      farBoxes.setMatrixAt(boxIndex, tmpDummy.matrix);
      boxIndex += 1;

      // a simple battlement block, slightly wider than the keep
      tmpDummy.position.set(x, baseY + towerHeight + 0.45, 0);
      tmpDummy.scale.set(towerWidth * 1.16, 0.9, 1.5);
      tmpDummy.updateMatrix();
      farBoxes.setMatrixAt(boxIndex, tmpDummy.matrix);
      boxIndex += 1;

      if (hash1(i * 6.7) > 0.5) {
        const spireHeight = 2.2 + hash1(i * 8.9) * 3.4;
        tmpDummy.position.set(x, baseY + towerHeight + 0.9 + spireHeight / 2, 0);
        tmpDummy.scale.set(towerWidth * 0.8, spireHeight, 1.2);
        tmpDummy.updateMatrix();
        farSpires.setMatrixAt(spireIndex, tmpDummy.matrix);
        spireIndex += 1;
      }
    }
    farBoxes.count = boxIndex;
    farSpires.count = spireIndex;
    farBoxes.instanceMatrix.needsUpdate = true;
    farSpires.instanceMatrix.needsUpdate = true;
    far.position.set(0, -2, 0);

    const midBoxGeometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const midMaterial = basicMaterial({ color: style.silhouetteMid, fog: false, toneMapped: false });
    const midPieces = 18;
    const midBoxes = makeInstanced(mid, midBoxGeometry, midMaterial, midPieces);
    let midIndex = 0;
    for (let i = 0; i < midPieces; i += 1) {
      const x = -50 + (i + 0.1 + hash1(i * 5.9 + 2) * 0.8) * (100 / midPieces);
      if (x > 6.5 && x < 10.5) continue;
      const towerWidth = 1.5 + hash1(i * 7.3) * 4;
      const towerHeight = 8 + hash1(i * 3.7) * 6;
      tmpDummy.position.set(x, -5 + towerHeight / 2, 0);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(towerWidth, towerHeight, 1.8);
      tmpDummy.updateMatrix();
      midBoxes.setMatrixAt(midIndex, tmpDummy.matrix);
      midIndex += 1;
    }
    midBoxes.count = midIndex;
    midBoxes.instanceMatrix.needsUpdate = true;
    mid.position.set(0, -3, 0);

    const fogTexture = getFogTexture();
    for (let i = 0; i < 2; i += 1) {
      const material = basicMaterial({
        map: trackTexture(fogTexture.clone()),
        color: i === 0 ? 0x4a6189 : 0x5b74a0,
        transparent: true,
        opacity: i === 0 ? 0.045 : 0.03,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      });
      material.map.wrapS = THREE.RepeatWrapping;
      material.map.wrapT = THREE.RepeatWrapping;
      material.map.repeat.set(2.4, 1);
      material.map.needsUpdate = true;
      const plane = new THREE.Mesh(trackGeometry(new THREE.PlaneGeometry(140, 12)), material);
      plane.position.set(0, 0.5 - i * 3.2, 2 + i);
      const target = i === 0 ? mid : far;
      target.add(plane);
      current.fogPlanes.push({ texture: material.map, speed: i === 0 ? -0.006 : 0.004 });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Room shell                                                          */
  /* ------------------------------------------------------------------ */

  function buildWindowPlan(width, height, pillarXs) {
    const rows = windowRows(height);
    const gaps = gapCenters(pillarXs, width);
    const half = Math.min(1.05, Math.max(0.62, Math.min(...gaps.map((x, i) => (i ? x - gaps[i - 1] : width))) * 0.24));
    const available = rows.length ? Math.max(1.4, height - rows[0] - 0.9) : 0;
    const straight = rows.length ? Math.max(0.7, Math.min(2.15, available - 0.9)) : 0;
    const peak = rows.length ? Math.max(0.45, Math.min(0.9, available - straight)) : 0;
    return { rows, gaps, half, straight, peak };
  }

  function buildShell(style, width, height, plan) {
    const room = roomSlots.room;
    const stone = getStoneMaps(3);
    const wood = getWoodMaps(5);

    // The back wall is a single shape with real window openings so the sky,
    // moon and distant castle silhouettes are visible through them.
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-1.3, -1.0);
    wallShape.lineTo(width + 1.3, -1.0);
    wallShape.lineTo(width + 1.3, height + 1.4);
    wallShape.lineTo(-1.3, height + 1.4);
    wallShape.closePath();

    if (plan && plan.rows.length && plan.gaps.length) {
      for (const y of plan.rows) {
        for (const x of plan.gaps) {
          const hole = new THREE.Path();
          const half = plan.half + 0.14;
          const straight = plan.straight;
          const peak = plan.peak;
          hole.moveTo(x - half, y - 0.12);
          hole.lineTo(x + half, y - 0.12);
          hole.lineTo(x + half, y + straight);
          hole.quadraticCurveTo(x + half, y + straight + peak * 0.55, x, y + straight + peak + 0.1);
          hole.quadraticCurveTo(x - half, y + straight + peak * 0.55, x - half, y + straight);
          hole.closePath();
          wallShape.holes.push(hole);
        }
      }
    }

    const wallGeometry = trackGeometry(new THREE.ShapeGeometry(wallShape, 8));
    const wallMap = mapClone(stone.map, 1 / 4.2, 1 / 4.2);
    const wallBump = mapClone(stone.bumpMap, 1 / 4.2, 1 / 4.2);
    const wallMaterial = stdMaterial({
      map: wallMap,
      bumpMap: wallBump,
      bumpScale: 0.55,
      color: style.wallTint,
      roughness: 0.96,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const wall = new THREE.Mesh(wallGeometry, wallMaterial);
    wall.position.set(0, 0, -1.78);
    wall.receiveShadow = true;
    room.add(wall);

    const floorMap = mapClone(stone.map, Math.max(1, width / 2.8), 1.6);
    const floorBump = mapClone(stone.bumpMap, Math.max(1, width / 2.8), 1.6);
    const floorMaterial = stdMaterial({
      map: floorMap,
      bumpMap: floorBump,
      bumpScale: 0.35,
      color: style.water ? style.floorTint.clone().lerp(new THREE.Color(0x2e4a63), 0.45) : style.floorTint,
      roughness: style.water ? 0.55 : 0.9,
      metalness: style.water ? 0.18 : 0.04,
    });
    const floor = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(width + 2.6, 0.7, 4.0)), floorMaterial);
    floor.position.set(width / 2, -0.35, -0.5);
    floor.receiveShadow = true;
    room.add(floor);

    const lipMaterial = stdMaterial({
      map: mapClone(stone.map, Math.max(1, width / 2.4), 0.4),
      color: style.floorTint.clone().multiplyScalar(1.2),
      roughness: 0.85,
      metalness: 0.05,
    });
    const lip = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(width + 2.6, 0.16, 0.5)), lipMaterial);
    lip.position.set(width / 2, 0.02, 1.25);
    room.add(lip);

    const ceiling = new THREE.Mesh(
      trackGeometry(new THREE.BoxGeometry(width + 2.6, 0.7, 4.2)),
      stdMaterial({ color: style.silhouetteMid.clone().multiplyScalar(0.6), roughness: 1 }),
    );
    ceiling.position.set(width / 2, height + 0.35, -0.5);
    room.add(ceiling);

    // wood-panelled dado
    const wainscotMaterial = stdMaterial({
      map: mapClone(wood.map, Math.max(1, width / 2.6), 1.1),
      bumpMap: mapClone(wood.bumpMap, Math.max(1, width / 2.6), 1.1),
      bumpScale: 0.35,
      color: style.trimTint,
      roughness: 0.8,
      metalness: 0.04,
    });
    const wainscot = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(width + 2.2, 1.15, 0.16)), wainscotMaterial);
    wainscot.position.set(width / 2, 0.62, -1.62);
    room.add(wainscot);

    const railMaterial = stdMaterial({ color: style.trimTint.clone().multiplyScalar(1.35), roughness: 0.55, metalness: 0.2 });
    const rail = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(width + 2.2, 0.12, 0.3)), railMaterial);
    rail.position.set(width / 2, 1.22, -1.58);
    room.add(rail);

    if (style.water) {
      const water = new THREE.Mesh(
        trackGeometry(new THREE.PlaneGeometry(width + 2.4, 3.6)),
        stdMaterial({
          color: 0x142c42,
          transparent: true,
          opacity: 0.68,
          roughness: 0.14,
          metalness: 0.55,
          depthWrite: false,
        }),
      );
      water.rotation.x = -Math.PI / 2;
      water.position.set(width / 2, 0.055, -0.1);
      room.add(water);
    }
  }

  function pillarLayout(width) {
    const count = Math.max(2, Math.min(7, Math.round(width / 5.2) + 1));
    const xs = [];
    for (let i = 0; i < count; i += 1) {
      xs.push(1.05 + ((width - 2.1) * i) / (count - 1));
    }
    return xs;
  }

  function buildPillars(style, width, height, pillarXs) {
    const room = roomSlots.room;
    const stone = getStoneMaps(3);
    const material = stdMaterial({
      map: mapClone(stone.map, 1, Math.max(1, height / 3.5)),
      bumpMap: mapClone(stone.bumpMap, 1, Math.max(1, height / 3.5)),
      bumpScale: 0.3,
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.03,
    });
    const count = pillarXs.length;
    const shaftGeometry = trackGeometry(new THREE.CylinderGeometry(0.3, 0.38, 1, 10, 1));
    const baseGeometry = trackGeometry(new THREE.BoxGeometry(1.05, 1, 1.05));
    const capGeometry = trackGeometry(new THREE.BoxGeometry(0.96, 1, 0.96));
    const shafts = makeInstanced(room, shaftGeometry, material, count);
    const bases = makeInstanced(room, baseGeometry, material, count);
    const caps = makeInstanced(room, capGeometry, material, count);
    const shaftHeight = Math.max(1.4, height - 1.5);

    for (let i = 0; i < count; i += 1) {
      const x = pillarXs[i];
      const tone = 0.82 + hash1(i * 3.7) * 0.26;
      tmpColor.copy(style.wallTint).multiplyScalar(tone);
      shafts.setColorAt(i, tmpColor);
      bases.setColorAt(i, tmpColor.clone().multiplyScalar(0.9));
      caps.setColorAt(i, tmpColor.clone().multiplyScalar(1.05));

      tmpDummy.position.set(x, 0.5 + shaftHeight / 2, -1.42);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(1, shaftHeight, 1);
      tmpDummy.updateMatrix();
      shafts.setMatrixAt(i, tmpDummy.matrix);

      tmpDummy.position.set(x, 0.28, -1.42);
      tmpDummy.scale.set(1, 0.56, 1);
      tmpDummy.updateMatrix();
      bases.setMatrixAt(i, tmpDummy.matrix);

      tmpDummy.position.set(x, height - 0.85, -1.42);
      tmpDummy.scale.set(1, 0.38, 1);
      tmpDummy.updateMatrix();
      caps.setMatrixAt(i, tmpDummy.matrix);
    }
    shafts.instanceMatrix.needsUpdate = true;
    bases.instanceMatrix.needsUpdate = true;
    caps.instanceMatrix.needsUpdate = true;
    if (shafts.instanceColor) shafts.instanceColor.needsUpdate = true;
    if (bases.instanceColor) bases.instanceColor.needsUpdate = true;
    if (caps.instanceColor) caps.instanceColor.needsUpdate = true;

    // pointed arches spanning neighbouring pillars at the ceiling
    const archMaterial = stdMaterial({
      map: mapClone(stone.map, 2, 1),
      color: style.wallTint.clone().multiplyScalar(0.86),
      roughness: 0.92,
      metalness: 0.02,
    });
    const archGeometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const archCount = Math.max(0, count - 1) * 2;
    if (archCount > 0) {
      const arches = makeInstanced(room, archGeometry, archMaterial, archCount);
      let index = 0;
      for (let i = 0; i < count - 1; i += 1) {
        const x0 = pillarXs[i];
        const x1 = pillarXs[i + 1];
        const mid = (x0 + x1) / 2;
        const halfSpan = (x1 - x0) / 2;
        const rise = Math.min(2.4, halfSpan * 0.85);
        const length = Math.sqrt(halfSpan * halfSpan + rise * rise);
        const angle = Math.atan2(rise, halfSpan);
        const leftX = (x0 + mid) / 2;
        const rightX = (mid + x1) / 2;
        const archY = height - 0.95;

        tmpDummy.position.set(leftX, archY + rise * 0.5, -1.38);
        tmpDummy.rotation.set(0, 0, angle);
        tmpDummy.scale.set(length, 0.22, 0.3);
        tmpDummy.updateMatrix();
        arches.setMatrixAt(index, tmpDummy.matrix);
        index += 1;

        tmpDummy.position.set(rightX, archY + rise * 0.5, -1.38);
        tmpDummy.rotation.set(0, 0, -angle);
        tmpDummy.scale.set(length, 0.22, 0.3);
        tmpDummy.updateMatrix();
        arches.setMatrixAt(index, tmpDummy.matrix);
        index += 1;
      }
      arches.instanceMatrix.needsUpdate = true;
    }
  }

  function windowRows(height) {
    const rows = [];
    const bottom = Math.min(4.1, Math.max(2.4, height - 3.8));
    for (let y = bottom; y <= height - 2.4; y += 6.8) rows.push(y);
    return rows;
  }

  function buildWindows(style, width, height, plan) {
    const room = roomSlots.room;
    const rows = plan.rows;
    const gaps = plan.gaps;
    if (!gaps.length || !rows.length) return { rows, windows: [] };

    const windowWidth = plan.half;
    const windows = [];
    const shape = new THREE.Shape();
    const half = plan.half;
    const straight = plan.straight;
    const peak = plan.peak;
    shape.moveTo(-half, 0);
    shape.lineTo(half, 0);
    shape.lineTo(half, straight);
    shape.quadraticCurveTo(half, straight + peak * 0.55, 0, straight + peak);
    shape.quadraticCurveTo(-half, straight + peak * 0.55, -half, straight);
    shape.lineTo(-half, 0);
    const glassGeometry = trackGeometry(new THREE.ShapeGeometry(shape, 10));
    // A faint additive pane keeps the opening readable without hiding the
    // moonlit parallax layers behind the wall.
    const glassMaterial = basicMaterial({
      color: style.windowColor,
      transparent: true,
      opacity: 0.02,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    const glassMesh = makeInstanced(room, glassGeometry, glassMaterial, rows.length * gaps.length);

    const frameMaterial = stdMaterial({
      map: mapClone(getStoneMaps(3).map, 1, 1),
      color: style.trimTint.clone().multiplyScalar(1.1),
      roughness: 0.72,
      metalness: 0.1,
    });
    const barGeometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const bars = makeInstanced(room, barGeometry, frameMaterial, rows.length * gaps.length * 8);

    const haloMaterial = basicMaterial({
      map: getGlowTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.03,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      fog: false,
    });
    const halos = makeInstanced(room, trackGeometry(new THREE.PlaneGeometry(1, 1)), haloMaterial, rows.length * gaps.length);

    const beamOpacity = Math.min(0.3, style.beamOpacity * 2.2);
    const beamMaterial = basicMaterial({
      map: getBeamTexture(),
      color: style.windowColor,
      transparent: true,
      opacity: beamOpacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    const beams = makeInstanced(room, trackGeometry(new THREE.PlaneGeometry(1, 1)), beamMaterial, rows.length * gaps.length);
    current.beams = { mesh: beams, material: beamMaterial, baseOpacity: beamOpacity, phase: [] };

    let glassIndex = 0;
    let barIndex = 0;
    let haloIndex = 0;
    let beamIndex = 0;
    for (let row = 0; row < rows.length; row += 1) {
      const y = rows[row];
      for (let gap = 0; gap < gaps.length; gap += 1) {
        const x = gaps[gap];
        windows.push({ x, y });

        tmpDummy.position.set(x, y, -1.68);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(1, 1, 1);
        tmpDummy.updateMatrix();
        glassMesh.setMatrixAt(glassIndex, tmpDummy.matrix);
        glassIndex += 1;

        const localBars = [
          { x: x - half - 0.09, y: y + straight * 0.52, sx: 0.15, sy: straight + 0.4, sz: 0.16, rz: 0 },
          { x: x + half + 0.09, y: y + straight * 0.52, sx: 0.15, sy: straight + 0.4, sz: 0.16, rz: 0 },
          { x: x, y: y - 0.08, sx: half * 2 + 0.5, sy: 0.18, sz: 0.3, rz: 0 },
          { x: x, y: y + straight * 0.55, sx: 0.08, sy: straight * 1.15, sz: 0.1, rz: 0 },
          { x: x, y: y + straight * 0.52, sx: half * 1.9, sy: 0.07, sz: 0.1, rz: 0 },
          { x: x, y: y + 0.7, sx: half * 1.9, sy: 0.06, sz: 0.1, rz: 0 },
          { x: x - half * 0.5, y: y + straight + peak * 0.28, sx: Math.sqrt(half * half + peak * peak), sy: 0.14, sz: 0.16, rz: Math.atan2(peak, half) },
          { x: x + half * 0.5, y: y + straight + peak * 0.28, sx: Math.sqrt(half * half + peak * peak), sy: 0.14, sz: 0.16, rz: -Math.atan2(peak, half) },
        ];
        for (const bar of localBars) {
          tmpDummy.position.set(bar.x, bar.y, -1.55);
          tmpDummy.rotation.set(0, 0, bar.rz);
          tmpDummy.scale.set(bar.sx, bar.sy, bar.sz);
          tmpDummy.updateMatrix();
          bars.setMatrixAt(barIndex, tmpDummy.matrix);
          barIndex += 1;
        }

        tmpColor.copy(style.windowColor).multiplyScalar(0.9 + hash1(gap * 4.3 + row * 9.1) * 0.25);
        halos.setColorAt(haloIndex, tmpColor);
        tmpDummy.position.set(x, y + 1.65, -1.5);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(windowWidth * 4.6, windowWidth * 5.2, 1);
        tmpDummy.updateMatrix();
        halos.setMatrixAt(haloIndex, tmpDummy.matrix);
        haloIndex += 1;

        // The shaft starts at the sill and, for upper rows, stops above the
        // window below so it never washes out the view through that window.
        const lean = x < width / 2 ? 0.2 : -0.2;
        const beamHeight = row > 0
          ? Math.max(1.2, Math.min(7.8, y - (rows[row - 1] + straight + peak + 0.25)))
          : 7.8;
        tmpDummy.position.set(x + lean * 1.4, y - beamHeight / 2, -1.05);
        tmpDummy.rotation.set(0, 0, lean);
        tmpDummy.scale.set(windowWidth * 3.4, beamHeight, 1);
        tmpDummy.updateMatrix();
        beams.setMatrixAt(beamIndex, tmpDummy.matrix);
        beamIndex += 1;
        current.beams.phase.push(hash1(row * 3.1 + gap * 7.7) * Math.PI * 2);
      }
    }
    glassMesh.count = glassIndex;
    bars.count = barIndex;
    halos.count = haloIndex;
    beams.count = beamIndex;
    glassMesh.instanceMatrix.needsUpdate = true;
    bars.instanceMatrix.needsUpdate = true;
    halos.instanceMatrix.needsUpdate = true;
    beams.instanceMatrix.needsUpdate = true;
    if (halos.instanceColor) halos.instanceColor.needsUpdate = true;
    return { rows, windows };
  }

  function buildBanners(style, width, height, pillarXs, rows) {
    if (rows.length === 0) return;
    const room = roomSlots.room;
    const hangY = Math.min(height - 2.6, rows[0] + 3.0);
    const positions = [];
    for (let i = 1; i < pillarXs.length - 1; i += 1) positions.push(pillarXs[i]);
    if (!positions.length && width > 6) positions.push(width / 2);
    if (!positions.length) return;

    const cloth = getClothMaps();
    const material = stdMaterial({
      map: mapClone(cloth.map, 1.2, 2.4),
      bumpMap: mapClone(cloth.bumpMap, 1.2, 2.4),
      bumpScale: 0.12,
      color: style.banner,
      roughness: 0.96,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const bannerGeometry = trackGeometry(new THREE.PlaneGeometry(1, 1));
    const banners = makeInstanced(room, bannerGeometry, material, positions.length * 2);
    let index = 0;
    for (let i = 0; i < positions.length; i += 1) {
      const x = positions[i];
      const top = hangY;
      const bannerHeight = 2.35;
      tmpDummy.position.set(x, top - bannerHeight / 2, -1.36);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(1.15, bannerHeight, 1);
      tmpDummy.updateMatrix();
      banners.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
      // swallow-tail tip
      tmpDummy.position.set(x, top - bannerHeight - 0.22, -1.36);
      tmpDummy.rotation.set(0, 0, Math.PI);
      tmpDummy.scale.set(0.52, 0.52, 1);
      tmpDummy.updateMatrix();
      banners.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
    }
    banners.count = index;
    banners.instanceMatrix.needsUpdate = true;
  }

  function buildWallPanels(style, width, gaps, rows) {
    if (!rows.length || !gaps.length) return;
    if (!['hall', 'study', 'quarters', 'ballroom', 'topfloor'].includes(style.tag)) return;
    const room = roomSlots.room;
    const material = stdMaterial({
      color: style.trimTint.clone().multiplyScalar(1.15),
      roughness: 0.72,
      metalness: 0.08,
    });
    const geometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const count = gaps.length * 4;
    const panels = makeInstanced(room, geometry, material, count);
    let index = 0;
    const bottom = 1.42;
    const top = Math.min(3.75, rows[0] - 0.3);
    for (const x of gaps) {
      const half = 1.02;
      const h = Math.max(0.5, top - bottom);
      const midY = (bottom + top) / 2;
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.position.set(x, top, -1.57);
      tmpDummy.scale.set(half * 2.1, 0.09, 0.12);
      tmpDummy.updateMatrix();
      panels.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
      tmpDummy.position.set(x, bottom, -1.57);
      tmpDummy.scale.set(half * 2.1, 0.09, 0.12);
      tmpDummy.updateMatrix();
      panels.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
      tmpDummy.position.set(x - half, midY, -1.57);
      tmpDummy.scale.set(0.09, h, 0.12);
      tmpDummy.updateMatrix();
      panels.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
      tmpDummy.position.set(x + half, midY, -1.57);
      tmpDummy.scale.set(0.09, h, 0.12);
      tmpDummy.updateMatrix();
      panels.setMatrixAt(index, tmpDummy.matrix);
      index += 1;
    }
    panels.count = index;
    panels.instanceMatrix.needsUpdate = true;
  }

  function buildChandelier(style, width, height, rows) {
    if (!rows.length) return;
    const positions = [];
    const y0 = Math.min(height - 1.4, rows[0] + 3.15);
    positions.push({ x: width / 2, y: y0 });
    if (height > 16 && rows.length > 1) positions.push({ x: width / 2, y: Math.min(height - 1.4, rows[1] + 3.15) });

    for (let c = 0; c < positions.length; c += 1) {
      const spot = positions[c];
      const group = new THREE.Group();
      group.position.set(spot.x, spot.y, -0.1);
      roomSlots.room.add(group);

      const metal = getMetalTexture();
      const metalMaterial = stdMaterial({
        map: mapClone(metal, 2, 2),
        color: 0x6b5334,
        roughness: 0.5,
        metalness: 0.6,
      });
      const chainHeight = Math.max(0.4, height - spot.y);
      const chain = new THREE.Mesh(
        trackGeometry(new THREE.CylinderGeometry(0.02, 0.02, chainHeight, 5)),
        metalMaterial,
      );
      chain.position.set(0, chainHeight / 2, -0.04);
      group.add(chain);

      const ring = new THREE.Mesh(
        trackGeometry(new THREE.TorusGeometry(0.88, 0.06, 6, 20)),
        metalMaterial,
      );
      ring.rotation.x = Math.PI / 2;
      group.add(ring);

      const spikeCount = 8;
      const spikeGeometry = trackGeometry(new THREE.ConeGeometry(0.045, 0.32, 5));
      const spikes = makeInstanced(group, spikeGeometry, metalMaterial, spikeCount);
      for (let i = 0; i < spikeCount; i += 1) {
        const angle = (i / spikeCount) * Math.PI * 2;
        tmpDummy.position.set(Math.cos(angle) * 0.93, 0.1, Math.sin(angle) * 0.93);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(1, 1, 1);
        tmpDummy.updateMatrix();
        spikes.setMatrixAt(i, tmpDummy.matrix);
      }
      spikes.instanceMatrix.needsUpdate = true;

      const candleGeometry = trackGeometry(new THREE.CylinderGeometry(0.05, 0.065, 0.34, 6));
      const waxMaterial = stdMaterial({ color: 0xd9cba6, roughness: 0.8, metalness: 0.02 });
      const candleCount = 6;
      const candles = makeInstanced(group, candleGeometry, waxMaterial, candleCount);
      const flameGeometry = trackGeometry(new THREE.ConeGeometry(0.065, 0.24, 6));
      const flameMaterial = basicMaterial({ color: 0xffc46b, toneMapped: false });
      const flames = makeInstanced(group, flameGeometry, flameMaterial, candleCount);
      for (let i = 0; i < candleCount; i += 1) {
        const angle = (i / candleCount) * Math.PI * 2 + 0.26;
        const x = Math.cos(angle) * 0.82;
        const z = Math.sin(angle) * 0.82;
        tmpDummy.position.set(x, 0.26, z);
        tmpDummy.rotation.set(0, 0, 0);
        tmpDummy.scale.set(1, 1, 1);
        tmpDummy.updateMatrix();
        candles.setMatrixAt(i, tmpDummy.matrix);
        tmpDummy.position.set(x, 0.53, z);
        tmpDummy.updateMatrix();
        flames.setMatrixAt(i, tmpDummy.matrix);
      }
      candles.instanceMatrix.needsUpdate = true;
      flames.instanceMatrix.needsUpdate = true;

      current.chandeliers.push({
        group,
        flames,
        flameBase: Array.from({ length: candleCount }, (_, i) => ({ x: Math.cos((i / candleCount) * Math.PI * 2 + 0.26) * 0.82, z: Math.sin((i / candleCount) * Math.PI * 2 + 0.26) * 0.82 })),
        phase: hash1(c * 3.7) * Math.PI * 2,
        lightY: spot.y,
        lightX: spot.x,
      });
    }
    chandelierLight.visible = current.chandeliers.length > 0;
  }

  function buildBraziers(style, width, height) {
    const room = roomSlots.room;
    const spots = [
      { x: Math.max(1.3, width * 0.14), z: 0.35 },
      { x: Math.min(width - 1.3, width * 0.86), z: 0.35 },
    ];
    const metalMaterial = stdMaterial({
      map: mapClone(getMetalTexture(), 1.5, 1.5),
      color: 0x4c3c2b,
      roughness: 0.55,
      metalness: 0.55,
    });
    const standGeometry = trackGeometry(new THREE.CylinderGeometry(0.06, 0.1, 0.9, 6));
    const bowlGeometry = trackGeometry(new THREE.CylinderGeometry(0.32, 0.16, 0.28, 9));
    const stands = makeInstanced(room, standGeometry, metalMaterial, spots.length);
    const bowls = makeInstanced(room, bowlGeometry, metalMaterial, spots.length);
    const flameGeometry = trackGeometry(new THREE.ConeGeometry(0.16, 0.62, 7));
    const flameMaterial = basicMaterial({ color: 0xffa64f, toneMapped: false });
    const flames = makeInstanced(room, flameGeometry, flameMaterial, spots.length);
    const glowMesh = makeInstanced(
      room,
      trackGeometry(new THREE.PlaneGeometry(1, 1)),
      basicMaterial({
        map: getGlowTexture(),
        color: 0xff9a45,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        fog: false,
      }),
      spots.length,
    );

    for (let i = 0; i < spots.length; i += 1) {
      const spot = spots[i];
      tmpDummy.position.set(spot.x, 0.45, spot.z);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(1, 1, 1);
      tmpDummy.updateMatrix();
      stands.setMatrixAt(i, tmpDummy.matrix);
      tmpDummy.position.set(spot.x, 0.98, spot.z);
      tmpDummy.updateMatrix();
      bowls.setMatrixAt(i, tmpDummy.matrix);
      tmpDummy.position.set(spot.x, 1.42, spot.z);
      tmpDummy.updateMatrix();
      flames.setMatrixAt(i, tmpDummy.matrix);
      tmpDummy.position.set(spot.x, 1.36, spot.z + 0.01);
      tmpDummy.scale.set(1.6, 2.0, 1);
      tmpDummy.updateMatrix();
      glowMesh.setMatrixAt(i, tmpDummy.matrix);
      current.candleSpots.push({ x: spot.x, y: 1.55, z: spot.z, phase: hash1(i * 5.1) * Math.PI * 2 });
    }
    stands.instanceMatrix.needsUpdate = true;
    bowls.instanceMatrix.needsUpdate = true;
    flames.instanceMatrix.needsUpdate = true;
    glowMesh.instanceMatrix.needsUpdate = true;
    current.flames = { braziers: { mesh: flames, spots }, chandeliers: current.chandeliers };
  }

  function buildExtraDecor(style, width, height, rows, gaps) {
    const room = roomSlots.room;
    if (style.vines) {
      const vineMaterial = stdMaterial({
        color: 0x3a6446,
        roughness: 0.9,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      const count = 10;
      const leavesPer = 4;
      const stems = makeInstanced(
        room,
        trackGeometry(new THREE.CylinderGeometry(0.022, 0.034, 1, 5)),
        vineMaterial,
        count,
      );
      const leafShape = new THREE.Shape();
      leafShape.moveTo(0, 0);
      leafShape.quadraticCurveTo(0.17, 0.1, 0, 0.4);
      leafShape.quadraticCurveTo(-0.17, 0.1, 0, 0);
      const leaves = makeInstanced(
        room,
        trackGeometry(new THREE.ShapeGeometry(leafShape, 5)),
        vineMaterial,
        count * leavesPer,
      );
      const leafTints = [new THREE.Color(0x2f5638), new THREE.Color(0x477a50), new THREE.Color(0x52855a)];
      let leafIndex = 0;
      for (let i = 0; i < count; i += 1) {
        const x = 0.8 + hash1(i * 3.3) * Math.max(1, width - 1.6);
        const length = 2.2 + hash1(i * 7.1) * 3.2;
        const top = Math.min(height - 1.2, rows[0] + 3.4) + 0.5;
        const z = -1.32 + hash1(i) * 0.3;
        const tilt = (hash1(i * 2.1) - 0.5) * 0.16;
        tmpDummy.position.set(x, top - length / 2, z);
        tmpDummy.rotation.set(0, 0, tilt);
        tmpDummy.scale.set(1, length, 1);
        tmpDummy.updateMatrix();
        stems.setMatrixAt(i, tmpDummy.matrix);

        for (let j = 0; j < leavesPer; j += 1) {
          const t = (j + 0.65) / leavesPer;
          const side = (j + i) % 2 ? 1 : -1;
          const leafScale = 0.7 + hash1(i * 8.3 + j * 4.7) * 0.5;
          tmpDummy.position.set(
            x - Math.sin(tilt) * length * (0.5 - t) + side * 0.02,
            top - length * t,
            z + 0.02,
          );
          tmpDummy.rotation.set(0, 0, Math.PI + side * (0.55 + hash1(i * 3.7 + j) * 0.45));
          tmpDummy.scale.set(leafScale, leafScale, 1);
          tmpDummy.updateMatrix();
          leaves.setMatrixAt(leafIndex, tmpDummy.matrix);
          leaves.setColorAt(leafIndex, leafTints[(i + j) % leafTints.length]);
          leafIndex += 1;
        }
      }
      stems.instanceMatrix.needsUpdate = true;
      leaves.instanceMatrix.needsUpdate = true;
      if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    }

    if (style.gear) {
      const group = new THREE.Group();
      group.position.set(width / 2, Math.min(height - 2.2, rows[0] + 3.3), -1.5);
      room.add(group);
      const bronze = stdMaterial({
        map: mapClone(getMetalTexture(), 2, 2),
        color: 0x6d5426,
        emissive: 0x1a1104,
        emissiveIntensity: 0.6,
        roughness: 0.5,
        metalness: 0.65,
      });
      const radius = Math.min(2.15, width * 0.22);
      const rim = new THREE.Mesh(trackGeometry(new THREE.TorusGeometry(radius, 0.15, 6, 28)), bronze);
      group.add(rim);
      const teeth = makeInstanced(group, trackGeometry(new THREE.BoxGeometry(1, 1, 1)), bronze, 12);
      for (let i = 0; i < 12; i += 1) {
        const angle = (i / 12) * Math.PI * 2;
        tmpDummy.position.set(Math.cos(angle) * (radius + 0.15), Math.sin(angle) * (radius + 0.15), 0);
        tmpDummy.rotation.set(0, 0, angle);
        tmpDummy.scale.set(0.36, 0.2, 0.3);
        tmpDummy.updateMatrix();
        teeth.setMatrixAt(i, tmpDummy.matrix);
      }
      teeth.instanceMatrix.needsUpdate = true;
      const handMaterial = stdMaterial({ color: 0x8d7440, roughness: 0.5, metalness: 0.6 });
      const handA = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.1, radius * 0.8, 0.1)), handMaterial);
      handA.position.set(0, radius * 0.32, 0.02);
      const handB = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.08, radius * 0.55, 0.1)), handMaterial);
      handB.position.set(radius * 0.22, 0, 0.02);
      handB.rotation.z = -Math.PI / 2;
      group.add(handA, handB);
      current.stagePieces.push({ type: 'gear', group, spin: 0.02 });
    }

    if (style.shards) {
      const count = 12;
      const material = basicMaterial({
        color: 0x8f5cff,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        fog: false,
      });
      const shards = makeInstanced(room, trackGeometry(new THREE.OctahedronGeometry(1, 0)), material, count, { dynamic: true });
      const data = [];
      for (let i = 0; i < count; i += 1) {
        data.push({
          x: 0.8 + hash1(i * 4.9) * Math.max(1, width - 1.6),
          y: 1.2 + hash1(i * 8.3) * Math.max(1.2, height - 3),
          z: -1.2 + hash1(i * 2.7) * 2.4,
          scale: 0.1 + hash1(i * 6.1) * 0.24,
          phase: hash1(i * 9.7) * Math.PI * 2,
        });
      }
      current.stagePieces.push({ type: 'shards', mesh: shards, data });
    }

    if (style.embers) {
      // warm floating cinders low in the room, rendered as a small Points cloud
      const count = 60;
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      const seeds = new Float32Array(count);
      for (let i = 0; i < count; i += 1) {
        positions[i * 3] = 0.6 + hash1(i * 2.9) * Math.max(1, width - 1.2);
        positions[i * 3 + 1] = 0.2 + hash1(i * 6.3) * Math.min(5, height - 1);
        positions[i * 3 + 2] = -0.6 + hash1(i * 8.1) * 1.8;
        const warm = hash1(i * 4.3);
        colors[i * 3] = 1;
        colors[i * 3 + 1] = 0.35 + warm * 0.35;
        colors[i * 3 + 2] = 0.1 + warm * 0.15;
        seeds[i] = hash1(i * 7.9) * Math.PI * 2;
      }
      const geometry = trackGeometry(new THREE.BufferGeometry());
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const points = new THREE.Points(
        geometry,
        pointsMaterial({
          size: 0.06,
          map: getGlowTexture(),
          vertexColors: true,
          transparent: true,
          opacity: 0.75,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
          sizeAttenuation: true,
        }),
      );
      points.frustumCulled = false;
      room.add(points);
      current.stagePieces.push({ type: 'embers', points, seeds, base: positions.slice() });
    }
  }

  function buildRoomFogAndDust(style, width, height) {
    const room = roomSlots.room;
    const fogTexture = getFogTexture();
    const layers = [
      { y: 1.0, h: 3.2, z: 1.55, opacity: 0.11, speed: 0.008, color: style.mistColor },
      { y: 2.2, h: 2.8, z: -0.65, opacity: 0.075, speed: -0.005, color: style.mistColor.clone().multiplyScalar(0.8) },
    ];
    for (const layer of layers) {
      const texture = trackTexture(fogTexture.clone());
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(Math.max(2, width / 4), 1);
      texture.needsUpdate = true;
      const mesh = new THREE.Mesh(
        trackGeometry(new THREE.PlaneGeometry(width + 8, layer.h)),
        basicMaterial({
          map: texture,
          color: layer.color,
          transparent: true,
          opacity: layer.opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
        }),
      );
      mesh.position.set(width / 2, layer.y, layer.z);
      room.add(mesh);
      current.fogPlanes.push({ texture, speed: layer.speed });
    }

    const count = 150;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = hash1(i * 3.3) * Math.max(2, width);
      positions[i * 3 + 1] = 0.2 + hash1(i * 7.7) * Math.min(11, height - 0.4);
      positions[i * 3 + 2] = -1.1 + hash1(i * 5.1) * 2.8;
      const warm = hash1(i * 11.3) > 0.72 ? 0.9 : 0;
      colors[i * 3] = warm ? 1 : 0.62;
      colors[i * 3 + 1] = warm ? 0.72 : 0.74;
      colors[i * 3 + 2] = warm ? 0.4 : 0.95;
      seeds[i] = hash1(i * 2.1) * Math.PI * 2;
    }
    const geometry = trackGeometry(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const points = new THREE.Points(
      geometry,
      pointsMaterial({
        size: 0.055,
        map: getGlowTexture(),
        vertexColors: true,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
        toneMapped: false,
      }),
    );
    points.frustumCulled = false;
    points.renderOrder = 1;
    room.add(points);
    current.dust = { points, geometry, seeds, base: positions.slice(), time: 0 };
  }

  function buildForeground(style, width, height) {
    const fore = roomSlots.fore;
    const material = basicMaterial({
      color: 0x070810,
      fog: false,
      toneMapped: false,
    });
    const pillarGeometry = trackGeometry(new THREE.CylinderGeometry(0.24, 0.32, 1, 8));
    // Positions are local to the foreground group, which itself sits at the
    // room center (parallax is applied to the group in update()). These sit
    // near the screen edges at the usual 45-degree camera framing, so they
    // read as a dark foreground frame rather than disappearing off-screen.
    const edge = Math.min(5.2, Math.max(2.0, width * 0.33));
    const positions = [
      { x: -edge, scale: 1.0 },
      { x: edge, scale: 1.06 },
    ];
    const pillars = makeInstanced(fore, pillarGeometry, material, positions.length);
    for (let i = 0; i < positions.length; i += 1) {
      const spot = positions[i];
      tmpDummy.position.set(spot.x, (height + 3) / 2 - 0.6, 0);
      tmpDummy.rotation.set(0, 0, 0);
      tmpDummy.scale.set(spot.scale, height + 3, spot.scale);
      tmpDummy.updateMatrix();
      pillars.setMatrixAt(i, tmpDummy.matrix);
    }
    pillars.instanceMatrix.needsUpdate = true;

    const chainGeometry = trackGeometry(new THREE.CylinderGeometry(0.018, 0.018, 1, 4));
    const chains = makeInstanced(fore, chainGeometry, material, 5);
    for (let i = 0; i < 5; i += 1) {
      const x = -width / 2 + 1.5 + hash1(i * 3.9) * Math.max(1, width - 3);
      const length = 1.2 + hash1(i * 6.7) * 3.4;
      tmpDummy.position.set(x, height - 0.8 - length / 2, 0.6 + hash1(i) * 0.5);
      tmpDummy.rotation.set(0, 0, (hash1(i * 8.1) - 0.5) * 0.08);
      tmpDummy.scale.set(1, length, 1);
      tmpDummy.updateMatrix();
      chains.setMatrixAt(i, tmpDummy.matrix);
    }
    chains.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Lights                                                              */
  /* ------------------------------------------------------------------ */

  function roomEntitySpots(room) {
    const spots = [];
    const records = Array.isArray(room?.entityRecords) ? room.entityRecords : [];
    for (const record of records) {
      const name = String(record?.name || '').toLowerCase();
      const isCandle = record?.entityId === 15 || name.includes('candle') || name.includes('flame');
      if (!isCandle) continue;
      const x = Number(record.x);
      const y = Number(record.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      spots.push({ x: x / 32, y: clamp(y / 32, 0.35, current.height - 0.35), z: 0.4, phase: hash1(x * 0.13 + y * 0.07) * Math.PI * 2 });
    }
    return spots;
  }

  function updateCandleLights(time, player) {
    if (!candleLights.length) return;
    // Light spots come from room entity data and the braziers only; world.js
    // never reads logic state beyond camera/player/roomKey.
    const spots = current.candleSpots.slice();
    if (!spots.length) {
      for (const light of candleLights) light.visible = false;
      return;
    }
    const focusX = Number.isFinite(player?.x) ? player.x : current.width / 2;
    const focusY = Number.isFinite(player?.y) ? player.y + 1 : 2;
    spots.sort((a, b) => {
      const adx = a.x - focusX;
      const ady = a.y - focusY;
      const bdx = b.x - focusX;
      const bdy = b.y - focusY;
      return adx * adx + ady * ady - (bdx * bdx + bdy * bdy);
    });
    for (let i = 0; i < candleLights.length; i += 1) {
      const light = candleLights[i];
      const spot = spots[i];
      if (!spot) {
        light.visible = false;
        light.intensity = 0;
        continue;
      }
      light.visible = true;
      light.position.set(spot.x, spot.y, spot.z);
      const flicker = 0.86 + 0.1 * Math.sin(time * 12.7 + i * 2.1) + 0.04 * Math.sin(time * 31.3 + i * 0.7);
      light.intensity = 9.5 * flicker;
      light.distance = 7.2;
    }
  }

  function updateChandelierLight(time) {
    if (!current.chandeliers.length) {
      chandelierLight.visible = false;
      return;
    }
    chandelierLight.visible = true;
    const focus = current.chandeliers[0];
    chandelierLight.position.set(focus.lightX, focus.lightY, -0.1);
    chandelierLight.intensity = 7.5 * (0.9 + 0.08 * Math.sin(time * 2.3) + 0.03 * Math.sin(time * 9.7));
  }

  /* ------------------------------------------------------------------ */
  /* Room build                                                          */
  /* ------------------------------------------------------------------ */

  function resolveRoom(room) {
    if (typeof room === 'string') {
      const byKey = data?.byKey;
      if (byKey && typeof byKey.get === 'function') {
        const found = byKey.get(room);
        if (found) return found;
      }
      if (Array.isArray(data?.rooms)) return data.rooms.find((entry) => entry.key === room) || null;
      return null;
    }
    return room || null;
  }

  function resolveArea(area, room) {
    if (area && typeof area === 'object') return area;
    const areaId = Number.isFinite(area) ? area : Number(room?.area);
    if (Array.isArray(data?.areas)) {
      const found = data.areas.find((entry) => entry.id === areaId);
      if (found) return found;
    }
    return { id: Number.isFinite(areaId) ? areaId : 0, color: undefined, short: room?.areaName };
  }

  function loadRoom(roomInput, areaInput) {
    const room = resolveRoom(roomInput) || {
      key: 'UNKNOWN',
      pixelWidth: 512,
      pixelHeight: 320,
      widthCells: 2,
      heightCells: 2,
    };
    const area = resolveArea(areaInput, room);
    const style = makeAreaStyle(THREE, Number(area?.id ?? room.area), area, room);
    const width = clamp(Number(room.pixelWidth) / 32 || Number(room.widthCells) * 8 || 16, 4, 48);
    const height = clamp(Number(room.pixelHeight) / 32 || Number(room.heightCells) * 8 || 10, 4, 48);

    clearRoom();
    current.assets = newAssets();
    current.room = room;
    current.area = area;
    current.style = style;
    current.width = width;
    current.height = height;
    current.candleSpots = [];

    if (!previousFogCaptured) {
      previousFogCaptured = true;
    }
    scene.fog = new THREE.FogExp2(style.fog.getHex(), style.fogDensity);

    buildSky(style, width, height);
    buildSilhouettes(style, width, height);

    const pillarXs = pillarLayout(width);
    const windowPlan = buildWindowPlan(width, height, pillarXs);
    buildShell(style, width, height, windowPlan);
    buildPillars(style, width, height, pillarXs);
    const windowInfo = buildWindows(style, width, height, windowPlan);
    const rows = windowInfo.rows;
    const gaps = windowPlan.gaps;

    buildWallPanels(style, width, gapCenters(pillarXs, width), rows);
    buildBanners(style, width, height, pillarXs, rows);
    buildChandelier(style, width, height, rows);
    buildBraziers(style, width, height);
    current.candleSpots.push(...roomEntitySpots(room));
    buildExtraDecor(style, width, height, rows, gaps);
    buildRoomFogAndDust(style, width, height);
    buildForeground(style, width, height);

    const focusY = Math.min(height * 0.55, 5);
    moonLight.position.set(width / 2 - Math.max(4, width * 0.28), Math.min(height, 16), 7);
    moonLight.target.position.set(width / 2, Math.min(height * 0.35, 3), 0);
    moonLight.target.updateMatrixWorld();
    hemisphere.position.set(width / 2, height, 0);

    // place the parallax groups once; update() applies camera-relative offsets
    roomSlots.sky.position.set(width / 2, focusY, -30);
    roomSlots.far.position.set(width / 2, -2 + (focusY - 5) * 0.1, -20);
    roomSlots.mid.position.set(width / 2, -2 + (focusY - 5) * 0.25, -13);
    roomSlots.fore.position.set(width / 2, 0, 3.05);

    updateCandleLights(0, null);
    updateChandelierLight(0);
  }

  function gapCenters(pillarXs, width) {
    const gaps = [];
    for (let i = 0; i < pillarXs.length - 1; i += 1) {
      const span = pillarXs[i + 1] - pillarXs[i];
      if (span > 2.6) gaps.push((pillarXs[i] + pillarXs[i + 1]) / 2);
    }
    if (!gaps.length && width > 3) gaps.push(width / 2);
    return gaps;
  }

  /* ------------------------------------------------------------------ */
  /* Frame update                                                        */
  /* ------------------------------------------------------------------ */

  function update(dt, time, state) {
    if (!visible || !current.room) return;
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    const camera = state?.camera || {};
    const player = state?.player || {};
    const cameraX = Number.isFinite(camera.x) ? camera.x : Number.isFinite(player.x) ? player.x : current.width / 2;
    const cameraY = Number.isFinite(camera.y) ? camera.y : Number.isFinite(player.y) ? player.y + 2 : Math.min(current.height * 0.55, 5);

    // parallax: distant layers drift slower than the camera
    roomSlots.sky.position.x = cameraX;
    roomSlots.sky.position.y = cameraY - 2.2;
    roomSlots.far.position.x = current.width / 2 + (cameraX - current.width / 2) * 0.12;
    roomSlots.far.position.y = -2 + (cameraY - 4.5) * 0.1;
    roomSlots.mid.position.x = current.width / 2 + (cameraX - current.width / 2) * 0.3;
    roomSlots.mid.position.y = -2.2 + (cameraY - 4.5) * 0.28;
    roomSlots.fore.position.x = current.width / 2 + (cameraX - current.width / 2) * 1.12;
    roomSlots.fore.position.y = (cameraY - 4.5) * 1.04;

    // fog drift
    for (const layer of current.fogPlanes) {
      if (!layer.texture) continue;
      layer.texture.offset.x = (layer.texture.offset.x + layer.speed * step) % 1;
    }

    // window shafts breathe very slightly
    if (current.beams) {
      current.beams.material.opacity = current.beams.baseOpacity * (0.86 + Math.sin(time * 0.55) * 0.08);
    }

    // chandelier sway and candle flicker
    for (const item of current.chandeliers) {
      const sway = Math.sin(time * 0.5 + item.phase) * 0.014;
      item.group.rotation.z = sway;
      item.group.rotation.x = Math.cos(time * 0.43 + item.phase) * 0.008;
      for (let i = 0; i < item.flameBase.length; i += 1) {
        const base = item.flameBase[i];
        const flicker = 0.92 + Math.sin(time * 15.1 + i * 2.7 + item.phase) * 0.1;
        tmpDummy.position.set(base.x, 0.53 + flicker * 0.06, base.z);
        tmpDummy.rotation.set(0, Math.sin(time * 2 + i) * 0.12, 0);
        tmpDummy.scale.set(1, flicker, 1);
        tmpDummy.updateMatrix();
        item.flames.setMatrixAt(i, tmpDummy.matrix);
      }
      item.flames.instanceMatrix.needsUpdate = true;
    }

    if (current.flames?.braziers) {
      const { mesh, spots } = current.flames.braziers;
      for (let i = 0; i < spots.length; i += 1) {
        const flicker = 0.88 + Math.sin(time * 13.3 + i * 2.4) * 0.12;
        tmpDummy.position.set(spots[i].x, 1.42 + flicker * 0.05, spots[i].z);
        tmpDummy.rotation.set(0, Math.sin(time * 1.7 + i) * 0.2, 0);
        tmpDummy.scale.set(0.9 + flicker * 0.15, flicker, 0.9 + flicker * 0.15);
        tmpDummy.updateMatrix();
        mesh.setMatrixAt(i, tmpDummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    // floating decor
    for (const piece of current.stagePieces) {
      if (piece.type === 'gear') {
        piece.group.rotation.z += piece.spin * step;
      } else if (piece.type === 'shards') {
        for (let i = 0; i < piece.data.length; i += 1) {
          const shard = piece.data[i];
          tmpDummy.position.set(shard.x, shard.y + Math.sin(time * 0.7 + shard.phase) * 0.28, shard.z);
          tmpDummy.rotation.set(time * 0.3 + shard.phase, time * 0.5 + shard.phase, 0);
          tmpDummy.scale.setScalar(shard.scale);
          tmpDummy.updateMatrix();
          piece.mesh.setMatrixAt(i, tmpDummy.matrix);
        }
        piece.mesh.instanceMatrix.needsUpdate = true;
      } else if (piece.type === 'embers') {
        const attribute = piece.points.geometry.getAttribute('position');
        const base = piece.base;
        for (let i = 0; i < piece.seeds.length; i += 1) {
          const seed = piece.seeds[i];
          const drift = time * 0.35 + seed;
          const rise = ((time * 0.12 + seed) % 1);
          attribute.setXYZ(
            i,
            base[i * 3] + Math.sin(drift) * 0.35,
            base[i * 3 + 1] + rise * 1.6,
            base[i * 3 + 2] + Math.cos(drift * 0.7) * 0.2,
          );
        }
        attribute.needsUpdate = true;
      }
    }

    // dust motes drift on the CPU (150 points, negligible cost)
    if (current.dust) {
      const attribute = current.dust.geometry.getAttribute('position');
      const base = current.dust.base;
      const seeds = current.dust.seeds;
      for (let i = 0; i < seeds.length; i += 1) {
        const seed = seeds[i];
        attribute.setXYZ(
          i,
          base[i * 3] + Math.sin(time * 0.21 + seed) * 0.35,
          base[i * 3 + 1] + Math.sin(time * 0.13 + seed * 1.7) * 0.45,
          base[i * 3 + 2] + Math.cos(time * 0.17 + seed) * 0.15,
        );
      }
      attribute.needsUpdate = true;
    }

    current.lightTimer -= step;
    if (current.lightTimer <= 0) {
      current.lightTimer = 0.2;
      updateCandleLights(time, player);
    } else {
      for (let i = 0; i < candleLights.length; i += 1) {
        if (!candleLights[i].visible) continue;
        const flicker = 0.86 + 0.1 * Math.sin(time * 12.7 + i * 2.1) + 0.04 * Math.sin(time * 31.3 + i * 0.7);
        candleLights[i].intensity = 9.5 * flicker;
      }
    }
    updateChandelierLight(time);
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    root.visible = visible;
  }

  function dispose() {
    clearRoom();
    scene.remove(root);
    root.clear();
    for (const light of candleLights) {
      if (typeof light.dispose === 'function') light.dispose();
    }
    if (typeof chandelierLight.dispose === 'function') chandelierLight.dispose();
    if (typeof moonLight.dispose === 'function') moonLight.dispose();
    scene.fog = previousFog;
  }

  return {
    loadRoom,
    update,
    setVisible,
    dispose,
    // useful for verification / integration debug without exposing internals
    get roomSize() {
      return { width: current.width, height: current.height };
    },
    get drawHint() {
      return {
        chandeliers: current.chandeliers.length,
        candleLights: candleLights.length,
        roomKey: current.room?.key || null,
        area: current.style?.tag || null,
      };
    },
  };
}
