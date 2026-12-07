#!/usr/bin/env node
/*
 * Zero-dependency verification for the playable demo.
 * Starts a static server for game/, drives headless Chrome over CDP, presses
 * real keys, checks engine state, and saves screenshots.
 *
 * Output: one JSON object on stdout. Exit code 0 = PASS, 1 = FAIL.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GAME_ROOT = path.resolve(HERE, '..');
const SERVER_PORT = Number(process.env.PORT || 8124);
const DEBUG_PORT = Number(process.env.CDP_PORT || 9333);
const CHROME = process.env.CHROME
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WIDTH = 1600;
const HEIGHT = 1000;
const READY_TIMEOUT = 30000;

const checks = [];
const failures = [];
const metrics = {};
const consoleErrors = [];
let server = null;
let chrome = null;
let ws = null;
let profileDir = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail: detail ?? null });
  if (!pass) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
  return Boolean(pass);
}

function cleanup() {
  try { if (ws && ws.readyState <= 1) ws.close(); } catch { /* ignore */ }
  try { if (chrome && !chrome.killed) chrome.kill('SIGKILL'); } catch { /* ignore */ }
  try { if (server && !server.killed) server.kill('SIGKILL'); } catch { /* ignore */ }
  try { if (profileDir) rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await sleep(120);
  }
  return false;
}

async function connectCDP() {
  const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target in Chrome');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result || {});
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const desc = msg.params?.exceptionDetails?.exception?.description
        || msg.params?.exceptionDetails?.text || 'exception';
      consoleErrors.push(`exception: ${desc}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || [])
        .map((a) => a.value ?? a.description ?? '')
        .join(' ');
      consoleErrors.push(`console.error: ${text}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      consoleErrors.push(`log: ${msg.params.entry.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }
    }, 20000);
  });
  return { socket, send };
}

async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'evaluation failed');
  }
  return result.result?.value;
}

async function press(send, code, key, vk, holdMs = 80) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', code, key,
    windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
  await sleep(holdMs);
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', code, key,
    windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
}

async function screenshot(send, file) {
  const result = await send('Page.captureScreenshot', { format: 'png' });
  const buffer = Buffer.from(result.data, 'base64');
  writeFileSync(file, buffer);
  return buffer.length;
}

async function main() {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}`);
  profileDir = mkdtempSync(path.join(tmpdir(), 'cvaos-game-chrome-'));

  server = spawn('python3', [
    '-m', 'http.server', String(SERVER_PORT),
    '-d', GAME_ROOT, '--bind', '127.0.0.1',
  ], { stdio: 'ignore' });

  const serverUp = await waitForHttp(`http://127.0.0.1:${SERVER_PORT}/`, 10000);
  check('server', serverUp, `port ${SERVER_PORT}`);
  if (!serverUp) throw new Error('static server did not start');

  chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--window-size=${WIDTH},${HEIGHT}`,
    'about:blank',
  ], { stdio: 'ignore' });

  const chromeUp = await waitForHttp(`http://127.0.0.1:${DEBUG_PORT}/json/version`, 15000);
  check('chrome', chromeUp, CHROME);
  if (!chromeUp) throw new Error('Chrome DevTools endpoint did not start');

  const { socket, send } = await connectCDP();
  ws = socket;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false,
  });

  await send('Page.navigate', { url: `http://127.0.0.1:${SERVER_PORT}/` });

  const deadline = Date.now() + READY_TIMEOUT;
  let ready = false;
  let gameError = null;
  while (Date.now() < deadline) {
    try {
      gameError = await evaluate(send, 'window.__GAME_ERROR__ || null');
      if (gameError) break;
      ready = await evaluate(send, 'window.__GAME_READY__ === true');
      if (ready) break;
    } catch { /* page still loading */ }
    await sleep(150);
  }
  check('ready', ready, `within ${READY_TIMEOUT} ms`);
  check('no fatal error', !gameError, gameError);
  if (!ready || gameError) throw new Error(gameError || 'game never became ready');

  const titleVisible = await evaluate(send,
    "!document.getElementById('title-screen').hidden");
  check('title visible', titleVisible);
  const titleBytes = await screenshot(send, path.join(GAME_ROOT, 'screenshot-title.png'));
  metrics.titleScreenshotBytes = titleBytes;

  await press(send, 'Enter', 'Enter', 13, 60);
  await sleep(350);
  const phaseAfterStart = await evaluate(send, 'window.__game.state.phase');
  check('start game', phaseAfterStart === 'playing', phaseAfterStart);

  const before = await evaluate(send, `(() => {
    const s = window.__game.state;
    return { x: s.player.x, y: s.player.y, hp: s.player.hp,
             enemies: s.enemies.length, room: s.roomKey };
  })()`);
  // CORRIDOR_00's ROM entity list has candles and pickups but no enemies;
  // requiring an encounter here would contradict the decompiled data.
  check('starting room has no ROM enemies',
    before.room === 'CORRIDOR_00' && before.enemies === 0,
    `${before.room}: enemies=${before.enemies}`);

  // Walk right until the engine crosses into a neighbouring room. Headless
  // SwiftShader runs below 60 fps and the engine clamps dt, so poll the room
  // key instead of assuming a wall-clock distance.
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', code: 'ArrowRight', key: 'ArrowRight',
    windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39,
  });
  const readMove = () => evaluate(send, `(() => {
    const s = window.__game.state;
    return { x: s.player.x, y: s.player.y, room: s.roomKey,
             visited: s.stats.roomsVisited, enemies: s.enemies.length,
             hp: s.player.hp };
  })()`);
  const moveStart = Date.now();
  let afterShort = null;
  let afterMove = await readMove();
  while (Date.now() - moveStart < 15000 && afterMove.room === before.room) {
    if (!afterShort && Date.now() - moveStart > 600) afterShort = { ...afterMove };
    await sleep(150);
    afterMove = await readMove();
  }
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', code: 'ArrowRight', key: 'ArrowRight',
    windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39,
  });
  afterShort = afterShort || afterMove;
  const moved = afterShort.x - before.x > 0.4 || afterMove.room !== before.room;
  check('movement', moved,
    `x ${before.x.toFixed(2)} -> ${afterShort.x.toFixed(2)}, room ${before.room} -> ${afterMove.room}`);
  check('room transition', afterMove.room !== before.room,
    `${before.room} -> ${afterMove.room}`);

  const exploreBytes = await screenshot(send,
    path.join(GAME_ROOT, 'screenshot-explore.png'));
  metrics.exploreScreenshotBytes = exploreBytes;

  // Jump.
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', code: 'Space', key: ' ', text: ' ',
    windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32,
  });
  await sleep(190);
  const jumpY = await evaluate(send, 'window.__game.state.player.y');
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', code: 'Space', key: ' ',
    windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32,
  });
  check('jump', jumpY > 0.08, `y=${Number(jumpY).toFixed(3)}`);

  // Attack.
  await press(send, 'KeyJ', 'j', 74, 50);
  await sleep(60);
  const attack = await evaluate(send, `(() => {
    const p = window.__game.state.player;
    return { timer: p.attackTimer ?? 0, cooldown: p.attackCooldown ?? 0 };
  })()`);
  check('attack', attack.timer > 0 || attack.cooldown > 0,
    `timer=${attack.timer}, cooldown=${attack.cooldown}`);

  const combatBytes = await screenshot(send,
    path.join(GAME_ROOT, 'screenshot-combat.png'));
  metrics.combatScreenshotBytes = combatBytes;

  // Jump straight into a room with several enemies for a second visual check.
  await evaluate(send, "window.__game.engine.setRoom('CORRIDOR_05', 'center')");
  await sleep(900);
  // The ability-soul record spawns SoulPickup_CreateContainer, which has
  // HIT_NO_ATTACK and only breaks under the player's weapon box
  // (src/engine/soul_pickup.c:188-202, 237-239).  Strike it and give the
  // released orb time to home back into Soma.
  await press(send, 'KeyJ', 'j', 74, 50);
  await sleep(2600);
  const roomFive = await evaluate(send, `(() => {
    const s = window.__game.state;
    const p = s.player;
    const byName = {};
    for (const enemy of s.enemies) byName[enemy.name] = (byName[enemy.name] || 0) + 1;
    // The Merman room entity is a hidden spawner (merman.c:155-168) that
    // creates visible children while the room is live, so the spawned count
    // is not stable; count the spawner itself on the runtime list.
    const runtimes = window.__game.engine.debug.enemies;
    const runtimeEnemies = runtimes.length;
    const mermanSpawners = runtimes
      .filter((enemy) => enemy.state === 'mermanSpawner' && enemy.hidden).length;
    const near = [];
    window.__game.scene.traverse((o) => {
      if (!(o.isMesh || o.isGroup)) return;
      if (Math.abs(o.position.x - p.x) < 1.6 && Math.abs(o.position.y - p.y) < 2.2) {
        near.push({ n: o.name || o.type, x: +o.position.x.toFixed(2),
                    y: +o.position.y.toFixed(2), z: +o.position.z.toFixed(2),
                    vis: o.visible });
      }
    });
    return { room: s.roomKey, enemies: s.enemies.length, byName, mermanSpawners,
             runtimeEnemies,
             unsupported: s.unsupportedEnemies.slice(),
             pickups: s.pickups.length,
             souls: s.pickups.filter((pickup) => pickup.soulType)
               .map((pickup) => ({ type: pickup.soulType, index: pickup.soulIndex })),
             abilitySouls: p.abilitySouls ? p.abilitySouls.slice() : [],
             player: { x: p.x, y: p.y, hp: p.hp }, nearPlayer: near.slice(0, 12),
             sceneChildren: window.__game.scene.children.length };
  })()`);
  check('second room', roomFive.room === 'CORRIDOR_05', roomFive.room);
  // CORRIDOR_05's ROM entity list holds four Bats and one Merman. The Merman
  // is a hidden spawner whose children (also named Merman) appear while the
  // room ticks, so the room entity is checked as one hidden spawner on the
  // runtime list; every spawned enemy must still be one of the two names.
  const otherEnemies = Object.keys(roomFive.byName)
    .filter((name) => name !== 'Bat' && name !== 'Merman');
  check('encounter', roomFive.byName.Bat === 4 && roomFive.mermanSpawners === 1
    && roomFive.runtimeEnemies >= 5 && otherEnemies.length === 0
    && roomFive.unsupported.length === 0,
    `Bat=${roomFive.byName.Bat || 0}, Merman=${roomFive.byName.Merman || 0}`
    + `, spawners=${roomFive.mermanSpawners}, runtimes=${roomFive.runtimeEnemies}`
    + `, unsupported=[${roomFive.unsupported.join(', ')}]`);
  // The ability-soul container (entityId ROOM_ITEM_SOUL_BASE +
  // SOUL_TYPE_ABILITY) snaps to the placeholder floor at the room centre.  It
  // must be struck with the sword, then its homing orb is collected on body
  // contact, so the soul appears in Soma's abilitySouls and the container is
  // gone from state.pickups.
  check('ability soul learned after breaking the container',
    roomFive.abilitySouls.includes(0),
    `abilitySouls=[${roomFive.abilitySouls}]`);
  // The engine has no Gate record (kind=2, entityId 0) yet; recording that as
  // a gap instead of pretending the prop exists.
  metrics.gaps = [
    'Gate (CORRIDOR_05 kind=2 entityId=0) has no engine record/behaviour yet',
  ];
  metrics.soulPickups = roomFive.souls;
  metrics.abilitySouls = roomFive.abilitySouls;
  const enemiesBytes = await screenshot(send,
    path.join(GAME_ROOT, 'screenshot-enemies.png'));
  metrics.enemiesScreenshotBytes = enemiesBytes;
  metrics.roomFive = roomFive;

  // Gameplay tables: enemy stats must equal sEnemyData, not demo constants.
  const castle = JSON.parse(readFileSync(path.join(GAME_ROOT, 'data', 'castle.json'), 'utf8'));
  const gameplay = castle.gameplay || {};
  const templates = Array.isArray(gameplay.enemyTemplates) ? gameplay.enemyTemplates : [];
  const enemyStats = await evaluate(send, `(() => {
    const s = window.__game.state;
    const enemy = s.enemies.find((entry) => entry.state !== 'dead');
    return enemy ? { id: enemy.kind, name: enemy.name, maxHp: enemy.maxHp,
                     attack: enemy.attack, defense: enemy.defense } : null;
  })()`);
  const template = enemyStats
    ? templates.find((entry) => entry.id === enemyStats.id)
    : null;
  check('sEnemyData stats', Boolean(template)
    && enemyStats.maxHp === template.hp
    && enemyStats.attack === template.attack
    && enemyStats.defense === template.defense,
    enemyStats ? `${enemyStats.name}: hp ${enemyStats.maxHp}/${template && template.hp}, atk ${enemyStats.attack}/${template && template.attack}` : 'no enemy');
  metrics.enemyStats = enemyStats;

  // Hit an enemy and verify the ROM's feedback: the hit flash and the floating
  // damage number.  Normal enemies have no health bar in the original, so the
  // old bar checks were removed rather than reintroducing a demo-only system.
  // state.enemies is a read-only projection; move the internal runtime instead.
  const hitStart = await evaluate(send, `(() => {
    const engine = window.__game.engine;
    const soma = engine.debug.soma;
    const enemy = engine.debug.enemies.find((entry) => !entry.dead && !entry.hidden);
    if (!enemy) return null;
    enemy.px = soma.px + 20;
    enemy.py = soma.py;
    soma.facing = 1;
    soma.attackCooldown = 0;
    soma.attackTimer = 0;
    return { uid: enemy.uid, name: enemy.name, hp: enemy.hp };
  })()`);
  await press(send, 'KeyJ', 'j', 74, 60);
  await sleep(150);
  const hitResult = await evaluate(send, `(() => {
    const engine = window.__game.engine;
    const enemy = engine.debug.enemies
      .find((entry) => entry.uid === ${Number(hitStart && hitStart.uid)});
    return {
      enemy: enemy ? { hp: enemy.hp, maxHp: enemy.maxHp, hitFlash: enemy.hitFlash,
                        dead: enemy.dead, state: enemy.state } : null,
      damageNumbers: document.querySelectorAll('#damage-layer .dmg.enemy').length,
    };
  })()`);
  check('enemy damage', Boolean(hitStart && hitResult.enemy)
    && hitResult.enemy.hp < hitStart.hp,
    hitResult.enemy ? `hp ${hitStart.hp} -> ${hitResult.enemy.hp}` : 'no enemy');
  check('enemy damage number', hitResult.damageNumbers > 0,
    `${hitResult.damageNumbers} damage number(s)`);
  metrics.hitResult = hitResult;
  // Step back so the player is not blinking from contact damage and the hit
  // feedback stays in frame next to a visible Soma.
  await evaluate(send, `(() => {
    const engine = window.__game.engine;
    const soma = engine.debug.soma;
    soma.px = Math.max(40, soma.px - 50);
    soma.invuln = 0;
  })()`);
  await sleep(150);
  const hitBytes = await screenshot(send,
    path.join(GAME_ROOT, 'screenshot-hit.png'));
  metrics.hitScreenshotBytes = hitBytes;

  // Red soul: sSomaRedSoulInfo[2] (Bat) costs 5 MP in the exported data.
  const soulInfo = Array.isArray(gameplay.redSouls)
    ? gameplay.redSouls.find((entry) => entry.index === 2)
    : null;
  const soulBefore = await evaluate(send, `(() => {
    const engine = window.__game.engine;
    const s = engine.state;
    const soma = engine.debug.soma;
    // Move the enemies to the far edge so the slow Bat projectile is still
    // alive when the harness reads it back. state.enemies is a projection, so
    // the internal runtimes must be edited.
    const roomWidthPx = s.room.pixelWidth;
    engine.debug.enemies.forEach((enemy) => {
      if (!enemy.dead) enemy.px = roomWidthPx - 2;
    });
    soma.redSouls = [2];
    soma.equippedRedSoul = 2;
    soma.mp = soma.maxMp;
    soma.soulCooldown = 0;
    soma.hurtTimer = 0;
    soma.attackTimer = 0;
    return { mp: soma.mp, maxMp: soma.maxMp, projectiles: s.projectiles.length };
  })()`);
  await press(send, 'KeyU', 'u', 85, 60);
  await sleep(120);
  const soulAfter = await evaluate(send, `(() => {
    const engine = window.__game.engine;
    const s = engine.state;
    return { mp: engine.debug.soma.mp, projectiles: s.projectiles.length,
             equipped: engine.debug.soma.equippedRedSoul,
             last: s.projectiles[s.projectiles.length - 1] || null };
  })()`);
  check('red soul mp cost', Boolean(soulInfo)
    && soulAfter.mp === soulBefore.mp - soulInfo.mpCost,
    `mp ${soulBefore.mp} -> ${soulAfter.mp}, cost ${soulInfo && soulInfo.mpCost}`);
  check('red soul projectile', soulAfter.projectiles > 0,
    `projectiles=${soulAfter.projectiles}`);
  metrics.redSoul = { before: soulBefore, after: soulAfter, info: soulInfo };

  // Platforms: CLOCK_TOWER_12 has four real platform records.
  const platformRoom = castle.rooms.find((room) => room.key === 'CLOCK_TOWER_12');
  const platformIds = new Set(Object.values(gameplay.platformObjects || {}));
  const expectedPlatforms = platformRoom
    ? platformRoom.entityRecords.filter((record) => record.kind === 2
      && platformIds.has(record.entityId)).length
    : -1;
  await evaluate(send, "window.__game.engine.setRoom('CLOCK_TOWER_12', 'center')");
  await sleep(700);
  const platformCount = await evaluate(send, 'window.__game.state.platforms.length');
  check('platforms from entity records', platformCount === expectedPlatforms,
    `${platformCount}/${expectedPlatforms}`);
  metrics.platforms = { count: platformCount, expected: expectedPlatforms };
  const platformBytes = await screenshot(send,
    path.join(GAME_ROOT, 'screenshot-platforms.png'));
  metrics.platformScreenshotBytes = platformBytes;

  await sleep(500);
  const after = await evaluate(send, `(() => {
    const s = window.__game.state;
    return { hp: s.player.hp, souls: s.player.souls,
             enemies: s.enemies.length, kills: s.stats.kills,
             room: s.roomKey, phase: s.phase };
  })()`);

  const hudRoom = await evaluate(send,
    "document.getElementById('room-name').textContent.trim()");
  check('hud room name', typeof hudRoom === 'string' && hudRoom.length > 0, hudRoom);

  const hudVisible = await evaluate(send,
    "!document.getElementById('hud').hidden");
  check('hud visible', hudVisible);

  const drawCalls = await evaluate(send,
    'window.__game.renderer.info.render.calls');
  metrics.drawCalls = drawCalls;
  check('draw calls', drawCalls > 0 && drawCalls < 400, String(drawCalls));

  // Hero shot: back to the quieter corridor, then wait out the hurt blink so
  // the screenshot reliably shows Soma instead of a flicker frame.
  await evaluate(send, "window.__game.engine.setRoom('CORRIDOR_03', 'center')");
  await sleep(600);
  for (let i = 0; i < 20; i += 1) {
    const ok = await evaluate(send, `(() => {
      const p = window.__game.state.player;
      return (window.__game.state.roomKey === 'CORRIDOR_03') && (p.invuln || 0) <= 0;
    })()`);
    if (ok) break;
    await sleep(100);
  }
  const gameBytes = await screenshot(send, path.join(GAME_ROOT, 'screenshot.png'));
  copyFileSync(path.join(GAME_ROOT, 'screenshot.png'),
    path.join(GAME_ROOT, 'screenshot-gameplay.png'));
  metrics.gameScreenshotBytes = gameBytes;
  check('screenshot size', gameBytes > 30000, `${gameBytes} bytes`);

  check('no console errors', consoleErrors.length === 0,
    consoleErrors.slice(0, 5).join(' | '));

  metrics.room = after.room;
  metrics.enemies = after.enemies;
  metrics.enemyCountAtStart = before.enemies;
  metrics.playerHp = after.hp;
  metrics.souls = after.souls;
  metrics.kills = after.kills;
  metrics.phase = after.phase;
  metrics.before = before;
  metrics.afterMove = afterMove;

  if (before.enemies === 0) {
    // Starting room may be empty; report rather than fail.
    metrics.note = 'starting room has no enemies';
  }
}

const watchdog = setTimeout(() => {
  console.error('watchdog: verification timed out');
  console.log(JSON.stringify({
    status: 'FAIL', checks, failures: [...failures, 'watchdog timeout'], metrics,
  }, null, 2));
  cleanup();
  process.exit(1);
}, 90000);

try {
  await main();
  const status = failures.length === 0 ? 'PASS' : 'FAIL';
  if (status === 'PASS') {
    console.log(JSON.stringify({ status, checks, failures, metrics }, null, 2));
    clearTimeout(watchdog);
    cleanup();
    process.exit(0);
  }
  console.log(JSON.stringify({ status, checks, failures, metrics }, null, 2));
  clearTimeout(watchdog);
  cleanup();
  process.exit(1);
} catch (error) {
  failures.push(String(error && (error.stack || error.message) || error));
  console.log(JSON.stringify({ status: 'FAIL', checks, failures, metrics }, null, 2));
  clearTimeout(watchdog);
  cleanup();
  process.exit(1);
}
