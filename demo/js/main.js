import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadCastleData } from './data.js';
import { buildCastle } from './castle.js';
import { setupUI } from './ui.js';
import { makeRadialTexture, makeMoonTexture } from './textures.js';

const canvas = document.getElementById('scene-canvas');

window.__DEMO_READY__ = false;
window.__demoStats = { cells: 0, rooms: 0, drawCalls: 0 };

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let castle = null;
let ui = null;
let data = null;
let backdrop = null;
let pendingPointer = null;
let errorReported = false;

/* -------------------------------------------------------------------- */
/* Error handling                                                        */
/* -------------------------------------------------------------------- */

function reportError(error) {
  if (errorReported) {
    console.error(error);
    return;
  }
  errorReported = true;
  console.error(error);
  window.__DEMO_ERROR__ = String(error);

  const loading = document.getElementById('loading');
  const screen = document.getElementById('error-screen');
  const message = document.getElementById('error-message');
  if (loading) loading.hidden = true;
  if (screen) screen.hidden = false;
  if (message) message.textContent = String(error && error.message ? error.message : error);
}

window.addEventListener('error', (event) => {
  reportError(event.error || new Error(event.message || 'Unknown script error'));
});
window.addEventListener('unhandledrejection', (event) => {
  reportError(event.reason || new Error('Unhandled promise rejection'));
});
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  reportError(new Error('WebGL context lost'));
});

/* -------------------------------------------------------------------- */
/* Backdrop: abyss glow, stars, moon and drifting dust                   */
/* -------------------------------------------------------------------- */

function createBackdrop(targetScene) {
  const group = new THREE.Group();
  const glowTexture = makeRadialTexture(256);

  const discMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: 0x1c2f63,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(190, 190), discMaterial);
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = -6.2;
  group.add(disc);

  const mistPlanes = [];
  for (let i = 0; i < 2; i += 1) {
    const material = new THREE.MeshBasicMaterial({
      map: glowTexture,
      color: i === 0 ? 0x172750 : 0x243763,
      transparent: true,
      opacity: i === 0 ? 0.16 : 0.1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      fog: false,
    });
    const mist = new THREE.Mesh(new THREE.PlaneGeometry(128, 128), material);
    mist.rotation.set(-Math.PI / 2, 0, i * 1.2);
    mist.position.y = -4.1 - i * 0.9;
    mist.userData.baseAngle = i * 1.2;
    mist.userData.speed = i === 0 ? 0.012 : -0.008;
    group.add(mist);
    mistPlanes.push(mist);
  }

  // Stars on the upper shell of a large sphere.
  const starCount = 900;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i += 1) {
    const radius = 130 + Math.random() * 130;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(Math.random());
    starPositions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    starPositions[i * 3 + 1] = radius * Math.cos(phi) * 0.9 - 6;
    starPositions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const starMaterial = new THREE.PointsMaterial({
    color: 0xa9b7e8,
    size: 0.85,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const stars = new THREE.Points(starGeometry, starMaterial);
  stars.frustumCulled = false;
  group.add(stars);

  const moonMaterial = new THREE.SpriteMaterial({
    map: makeMoonTexture(256),
    color: 0xdbe6ff,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const moon = new THREE.Sprite(moonMaterial);
  moon.scale.set(28, 28, 1);
  moon.position.set(-122, 92, -150);
  group.add(moon);

  // Slow drifting motes above the castle.
  const dustCount = 180;
  const dustPositions = new Float32Array(dustCount * 3);
  const dustSpeeds = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i += 1) {
    dustPositions[i * 3] = (Math.random() - 0.5) * 86;
    dustPositions[i * 3 + 1] = Math.random() * 17;
    dustPositions[i * 3 + 2] = (Math.random() - 0.5) * 66;
    dustSpeeds[i] = 0.12 + Math.random() * 0.28;
  }
  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dustMaterial = new THREE.PointsMaterial({
    color: 0xffd9a0,
    size: 0.14,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  const dust = new THREE.Points(dustGeometry, dustMaterial);
  dust.frustumCulled = false;
  group.add(dust);

  targetScene.add(group);

  return {
    group,
    update(time, delta) {
      stars.rotation.y = time * 0.006;
      moonMaterial.opacity = 0.82 + Math.sin(time * 0.22) * 0.06;
      for (const mist of mistPlanes) {
        mist.rotation.z = mist.userData.baseAngle + time * mist.userData.speed;
      }
      const positions = dustGeometry.getAttribute('position');
      for (let i = 0; i < dustCount; i += 1) {
        let y = positions.getY(i) + dustSpeeds[i] * delta;
        if (y > 17) y = -0.4;
        positions.setY(i, y);
      }
      positions.needsUpdate = true;
    },
  };
}

/* -------------------------------------------------------------------- */
/* Scene setup                                                           */
/* -------------------------------------------------------------------- */

function setupLights() {
  const hemisphere = new THREE.HemisphereLight(0x9db4ff, 0x131625, 0.72);
  scene.add(hemisphere);

  const key = new THREE.DirectionalLight(0xffd6a0, 3.15);
  key.position.set(42, 68, 30);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 10;
  key.shadow.camera.far = 240;
  key.shadow.camera.left = -64;
  key.shadow.camera.right = 64;
  key.shadow.camera.top = 64;
  key.shadow.camera.bottom = -64;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 4;
  scene.add(key);
  scene.add(key.target);

  const rim = new THREE.DirectionalLight(0x6d8cff, 1.8);
  rim.position.set(-52, 30, -48);
  scene.add(rim);

  const fill = new THREE.DirectionalLight(0x8f9ed8, 0.55);
  fill.position.set(10, 24, 70);
  scene.add(fill);
}

function frameCamera() {
  const mapWidth = data.meta.mapWidth;
  const mapHeight = data.meta.mapHeight;
  const extent = Math.max(mapWidth, mapHeight);
  const distance = extent * 1.16;
  const elevation = THREE.MathUtils.degToRad(50);
  const azimuth = THREE.MathUtils.degToRad(41);
  const horizontal = distance * Math.cos(elevation);
  const target = new THREE.Vector3(-3, 0, 0);

  // Nudge the orbit centre west so the model sits clear of the left rail.
  camera.position.set(
    target.x + horizontal * Math.sin(azimuth),
    distance * Math.sin(elevation),
    target.z + horizontal * Math.cos(azimuth),
  );
  controls.target.copy(target);
  camera.lookAt(target);
  controls.update();
  controls.saveState();
}

function setupControls() {
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.rotateSpeed = 0.72;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.8;
  controls.minDistance = 18;
  controls.maxDistance = 220;
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = 1.35;
  controls.autoRotate = false;
  controls.autoRotateSpeed = 0.5;
  controls.screenSpacePanning = false;
  controls.target.set(0, 0, 0);
  controls.update();
}

/* -------------------------------------------------------------------- */
/* Interaction                                                           */
/* -------------------------------------------------------------------- */

function bindInteractions() {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let interacting = false;

  function pick(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(castle.pickTargets, false);
    for (const hit of hits) {
      const cell = castle.getCellAt(hit.instanceId);
      if (cell) return cell;
    }
    return null;
  }

  function updateHover(clientX, clientY) {
    const cell = pick(clientX, clientY);
    if (!cell) {
      clearHover();
      return;
    }
    castle.showHover(cell);
    canvas.classList.add('is-over-cell');
    ui.showTooltip(
      cell,
      data.roomForCell(cell),
      data.areaById.get(cell.area),
      clientX,
      clientY,
    );
  }

  function clearHover() {
    castle.hideHover();
    canvas.classList.remove('is-over-cell');
    ui.hideTooltip();
  }

  canvas.addEventListener('pointermove', (event) => {
    pendingPointer = { x: event.clientX, y: event.clientY };
  });

  canvas.addEventListener('pointerleave', () => {
    pendingPointer = null;
    clearHover();
  });

  let downPoint = null;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    downPoint = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  });

  canvas.addEventListener('pointerup', (event) => {
    if (!downPoint || downPoint.pointerId !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - downPoint.x, event.clientY - downPoint.y);
    downPoint = null;
    if (event.button !== 0 || moved > 6) return;

    const cell = pick(event.clientX, event.clientY);
    if (cell) {
      castle.select(cell);
      ui.showInfo(cell, data.roomForCell(cell), data.areaById.get(cell.area));
    } else {
      castle.clearSelection();
      ui.hideInfo();
    }
  });

  canvas.addEventListener('pointercancel', () => {
    downPoint = null;
  });

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  controls.addEventListener('start', () => {
    interacting = true;
    pendingPointer = null;
    clearHover();
  });
  controls.addEventListener('end', () => {
    interacting = false;
  });

  window.addEventListener('keydown', (event) => {
    if (event.code === 'KeyR') {
      controls.reset();
    } else if (event.code === 'Space') {
      event.preventDefault();
      controls.autoRotate = !controls.autoRotate;
      ui.setAutoRotate(controls.autoRotate);
    } else if (event.code === 'Escape') {
      ui.clearFilter();
      castle.clearSelection();
      ui.hideInfo();
    }
  });

  // Expose the hover update for the animation loop (pointer moves are
  // coalesced to one raycast per frame, and suppressed while orbiting).
  return function processPendingPointer() {
    if (interacting || !pendingPointer) return;
    const point = pendingPointer;
    pendingPointer = null;
    updateHover(point.x, point.y);
  };
}

/* -------------------------------------------------------------------- */
/* Bootstrap                                                             */
/* -------------------------------------------------------------------- */

async function start() {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x04050b);
  scene.fog = new THREE.FogExp2(0x05060e, 0.0042);

  camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 520);
  setupLights();
  backdrop = createBackdrop(scene);
  setupControls();

  data = await loadCastleData();
  castle = buildCastle(data);
  scene.add(castle.group);
  frameCamera();

  ui = setupUI({
    data,
    onAreaFilter: (areaId) => castle.setAreaFilter(areaId),
    onInfoClose: () => castle.clearSelection(),
  });
  ui.setAutoRotate(false);

  const processPendingPointer = bindInteractions();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  const clock = new THREE.Clock();
  let frame = 0;

  function animate() {
    try {
      const delta = Math.min(clock.getDelta(), 0.05);
      const time = clock.elapsedTime;

      processPendingPointer();
      castle.update(time);
      backdrop.update(time, delta);
      controls.update();
      renderer.render(scene, camera);

      frame += 1;
      const stats = window.__demoStats;
      stats.cells = data.stats.cells;
      stats.rooms = data.stats.rooms;
      stats.drawCalls = renderer.info.render.calls;
      if (frame === 1 || frame % 30 === 0) ui.setDrawCalls(renderer.info.render.calls);

      if (!window.__DEMO_READY__) {
        window.__DEMO_READY__ = true;
        ui.setDrawCalls(renderer.info.render.calls);
        ui.setReady();
      }
    } catch (error) {
      reportError(error);
      return;
    }
    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
}

start().catch(reportError);
