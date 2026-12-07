/*
 * Integration layer for the playable demo: renderer, camera, input, game loop,
 * and the bridge between the pure engine (engine.js) and the presentation
 * modules (world.js, actors.js, fx.js, ui.js, audio.js).
 */
import * as THREE from 'three';
import { loadGameData } from './data.js';
import { createEngine } from './engine.js';
import { createWorld } from './world.js';
import { createActors } from './actors.js';
import { createFX } from './fx.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';

const START_ROOM = 'CORRIDOR_00';
const UNITS_PER_PIXEL = 1 / 32;

const canvas = document.getElementById('game-canvas');
const input = { left: false, right: false, up: false, jump: false, attack: false, dash: false, soul: false };
const pressed = { enter: false, pause: false, map: false };

let renderer, scene, camera;
let data, engine, world, actors, fx, ui, audio;
let paused = false;
let gameReady = false;
let currentRoomKey = null;
let lastFrame = performance.now();
let clockTime = 0;
let lastCameraRoom = null;
let playerLight = null;

window.__GAME_READY__ = false;
window.__GAME_ERROR__ = null;

function fatal(error) {
  console.error('[castle]', error);
  window.__GAME_ERROR__ = String((error && (error.stack || error.message)) || error);
  const screen = document.getElementById('error-screen');
  const message = document.getElementById('error-message');
  const loading = document.getElementById('loading');
  if (message) message.textContent = window.__GAME_ERROR__;
  if (screen) screen.hidden = false;
  if (loading) loading.hidden = true;
}

function roomArea(room) {
  return room && Number.isInteger(room.area) ? room.area : -1;
}

function roomLabel(room) {
  if (!room) return '';
  const area = room.areaName || (room.area >= 0 ? `Area ${room.area}` : 'Unknown');
  return `${area} · Room ${room.room >= 0 ? room.room : '?'}`;
}

function playerPosition() {
  const p = engine.state.player;
  return new THREE.Vector3(p.x, p.y + 0.8, 0);
}

function eventPosition(event) {
  if (event && Number.isFinite(event.x) && Number.isFinite(event.y)) {
    return new THREE.Vector3(event.x, event.y, 0);
  }
  if (event && event.enemy) {
    return new THREE.Vector3(event.enemy.x, event.enemy.y + 0.7, 0);
  }
  return playerPosition();
}

// Entity_ShowDamage / Player_ShowDamage: the ROM prints the damage value at
// the entity and lets it rise and fade.  Here the same value is projected to
// the screen and animated by CSS.
const damageLayer = document.getElementById('damage-layer');

function spawnDamageNumber(worldX, worldY, value, kind) {
  if (!damageLayer || !camera) return;
  const projected = new THREE.Vector3(worldX, worldY, 0).project(camera);
  if (projected.z < -1 || projected.z > 1) return;
  const x = (projected.x * 0.5 + 0.5) * window.innerWidth;
  const y = (-projected.y * 0.5 + 0.5) * window.innerHeight;
  const el = document.createElement('div');
  el.className = `dmg ${kind === 'player' ? 'player' : kind === 'soul' ? 'soul' : 'enemy'}`;
  el.textContent = String(value);
  el.style.left = `${x.toFixed(1)}px`;
  el.style.top = `${y.toFixed(1)}px`;
  damageLayer.appendChild(el);
  el.addEventListener('animationend', () => el.remove(), { once: true });
}

function consumeEvents() {
  if (!engine.events || engine.events.length === 0) return;
  const events = engine.events.splice(0, engine.events.length);
  const state = engine.state;

  for (const event of events) {
    if (!event || !event.type) continue;
    switch (event.type) {
      case 'attack':
        audio.play('sword');
        fx.burst('slash', playerPosition(), 0xd9c9a1);
        break;
      case 'hit':
        audio.play('hit');
        fx.burst('hit', eventPosition(event), 0xd14b3a);
        break;
      case 'kill': {
        const position = eventPosition(event);
        fx.burst('soul', position, 0x7fe0d0);
        fx.burst('ash', position, 0x8a6f4a);
        audio.play('kill');
        break;
      }
      case 'pickup':
        audio.play('pickup');
        fx.burst('soul', eventPosition(event), event.soulType ? 0x7fe0d0 : 0xe4c46a);
        ui.toast(event.soulType
          ? `SOUL ACQUIRED · ${event.name || 'SOUL'}`
          : event.pickupType === 'mana'
            ? `MP RECOVERED · +${event.amount || 1}`
            : `ACQUIRED · ${event.name || 'ITEM'}`);
        break;
      case 'soulCast':
        audio.play('sword');
        fx.burst('soul', new THREE.Vector3(event.x, event.y, 0), 0x9fe8ff);
        break;
      case 'damageNumber':
        spawnDamageNumber(event.x, event.y, event.value, event.target);
        break;
      case 'levelUp':
        ui.toast(`LEVEL UP · Lv ${event.level}`);
        audio.play('select');
        break;
      case 'unsupportedEnemy':
        ui.toast(`未移植敌人 · ${event.name}（跳过生成）`);
        break;
      case 'playerHurt':
        audio.play('hurt');
        break;
      case 'playerDeath':
        audio.play('death');
        ui.showDeath();
        break;
      case 'roomChange': {
        const room = state.room;
        currentRoomKey = state.roomKey;
        world.loadRoom(room, roomArea(room));
        actors.clear();
        audio.play('door');
        audio.setAmbience(roomArea(room));
        ui.toast(roomLabel(room));
        break;
      }
      case 'respawn':
        ui.hideDeath();
        break;
      case 'save':
        audio.play('select');
        ui.toast('THE CASTLE REMEMBERS');
        break;
      default:
        break;
    }
  }
}

function updateCamera() {
  const state = engine.state;
  const player = state.player;
  const room = state.room || {};
  const roomW = (room.pixelWidth || 512) * UNITS_PER_PIXEL;
  const roomH = (room.pixelHeight || 768) * UNITS_PER_PIXEL;
  const isTitle = state.phase === 'title';

  let x;
  let y;
  let z;
  if (isTitle) {
    // Wide establishing shot for the title screen, clear of foreground props.
    x = roomW / 2;
    y = Math.max(6, roomH * 0.38);
    z = 24;
  } else {
    // Close, player-centred 2.5D framing: the room reads larger and Soma keeps
    // a readable silhouette instead of shrinking to a few pixels.
    const marginX = Math.min(2.5, roomW / 2);
    x = Math.max(marginX, Math.min(roomW - marginX, player.x));
    y = Math.min(roomH - 2.5, Math.max(5.2, player.y + 4.6));
    z = 17;
  }

  if (lastCameraRoom !== state.roomKey || isTitle) {
    // Snap on room changes (and while the title shot is held) so the camera
    // never lags behind a freshly spawned player.
    camera.position.set(x, y, z);
    lastCameraRoom = state.roomKey;
  } else {
    camera.position.x += (x - camera.position.x) * 0.16;
    camera.position.y += (y - camera.position.y) * 0.12;
    camera.position.z += (z - camera.position.z) * 0.1;
  }
  camera.lookAt(camera.position.x, camera.position.y - 1.8, 0);
  if (playerLight) playerLight.position.set(player.x, player.y + 1.5, 2.4);
}

function syncScene(dt) {
  const state = engine.state;
  if (state.roomKey !== currentRoomKey) {
    currentRoomKey = state.roomKey;
    world.loadRoom(state.room, roomArea(state.room));
    actors.clear();
  }
  clockTime += dt;
  world.update(dt, clockTime, state);
  actors.sync(state, dt, clockTime);
  fx.update(dt, clockTime);
  ui.update(state);
  updateCamera();
}

function step(dt = 1 / 60) {
  try {
    if (engine.state.phase === 'playing' && !paused) {
      engine.update(dt, input);
      consumeEvents();
    }
    syncScene(dt);
    renderer.render(scene, camera);
    return engine.state;
  } catch (error) {
    fatal(error);
    throw error;
  }
}

function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  try {
    step(dt);
  } catch {
    return; // fatal() has taken over; stop the loop
  }
  if (!gameReady) {
    gameReady = true;
    window.__GAME_READY__ = true;
    const loading = document.getElementById('loading');
    if (loading) loading.hidden = true;
  }
  requestAnimationFrame(frame);
}

function setActionKey(event, down) {
  const code = event.code;
  // Up doubles as jump on the keyboard, but TryBackdash refuses to start while
  // UP is held (player_soma.c:2322-2342), so ArrowUp/W set both flags.
  if (code === 'ArrowUp' || code === 'KeyW') {
    input.up = down;
    input.jump = down;
    return true;
  }
  const map = {
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
    Space: 'jump',
    KeyJ: 'attack', KeyX: 'attack',
    KeyK: 'dash', KeyC: 'dash',
    KeyU: 'soul',
  };
  const action = map[code];
  if (!action) return false;
  input[action] = down;
  return true;
}

function handleEnter() {
  const phase = engine.state.phase;
  if (phase === 'title') {
    audio.resume();
    engine.start();
    ui.hideTitle();
    ui.toast(roomLabel(engine.state.room));
    audio.setAmbience(roomArea(engine.state.room));
  } else if (phase === 'dead') {
    engine.restart();
    ui.hideDeath();
    ui.toast('THE BLOOD MOON RISES');
  } else if (paused) {
    paused = false;
    ui.showPause(false);
  }
}

function onKeyDown(event) {
  if (event.repeat) {
    if (event.code === 'KeyM') event.preventDefault();
    return;
  }
  if (event.code === 'Enter') {
    event.preventDefault();
    handleEnter();
    return;
  }
  if (event.code === 'Escape' || event.code === 'KeyP') {
    if (engine.state.phase === 'playing') {
      paused = !paused;
      ui.showPause(paused);
      audio.play('select');
    }
    event.preventDefault();
    return;
  }
  if (event.code === 'KeyM') {
    ui.toggleMap();
    event.preventDefault();
    return;
  }
  if (setActionKey(event, true)) event.preventDefault();
}

function onKeyUp(event) {
  if (setActionKey(event, false)) event.preventDefault();
}

function onResize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  if (ui && ui.resize) ui.resize();
}

async function init() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.45;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05060a);
  scene.fog = new THREE.FogExp2(0x070911, 0.018);

  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 220);
  camera.position.set(8, 8, 25);

  const ambient = new THREE.AmbientLight(0x30364a, 0.55);
  scene.add(ambient);
  const hemi = new THREE.HemisphereLight(0x5a6a92, 0x120d0a, 0.5);
  scene.add(hemi);

  // A soft travelling light keeps Soma readable against the dark masonry.
  playerLight = new THREE.PointLight(0xffcf9a, 0.7, 10, 2);
  scene.add(playerLight);

  // The rooms are shown as a floating cross-section. Anything below the floor
  // line is swallowed by this plane so the camera never reveals the substructure.
  const abyss = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 900),
    new THREE.MeshBasicMaterial({ color: 0x05060a, fog: true }),
  );
  abyss.rotation.x = -Math.PI / 2;
  abyss.position.set(0, -0.02, 0);
  scene.add(abyss);

  data = await loadGameData('./data/castle.json');
  engine = createEngine(data, { startRoom: START_ROOM });
  world = createWorld(THREE, scene, data, { unitsPerPixel: UNITS_PER_PIXEL });
  actors = createActors(THREE, scene, data);
  fx = createFX(THREE, scene);
  ui = createUI(data);
  audio = createAudio();

  currentRoomKey = engine.state.roomKey;
  world.loadRoom(engine.state.room, roomArea(engine.state.room));
  actors.sync(engine.state, 0, 0);
  ui.showTitle();
  ui.update(engine.state);

  window.__game = {
    engine, world, actors, fx, ui, audio,
    input, camera, scene, renderer, step,
    get state() { return engine.state; },
    get paused() { return paused; },
  };

  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp, { passive: false });
  window.addEventListener('resize', onResize);
  window.addEventListener('blur', () => {
    input.left = input.right = input.up = input.jump = false;
    input.attack = input.dash = input.soul = false;
  });

  lastFrame = performance.now();
  requestAnimationFrame(frame);
}

init().catch(fatal);
