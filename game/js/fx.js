import { getGlowTexture } from './textures.js';

/*
 * Pooled additive particles for the 2.5D demo. Four Points systems keep the
 * whole effect layer down to four draw calls: sparks, slow motes, rising
 * embers and soul wisps. Alpha is faked through additive colour fade, which
 * avoids per-particle alpha attributes and works with PointsMaterial.
 */

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

function randomRange(min, max) {
  return min + Math.random() * (max - min);
}

export function createFX(THREE, scene) {
  if (!THREE || !scene) throw new Error('createFX: THREE and scene are required');

  const root = new THREE.Group();
  root.name = 'fx';
  scene.add(root);
  const glowTexture = getGlowTexture();
  const tmpColor = new THREE.Color();

  function makePool(name, max, size, opacity = 1) {
    const positions = new Float32Array(max * 3);
    const colors = new Float32Array(max * 3);
    const velocitiesX = new Float32Array(max);
    const velocitiesY = new Float32Array(max);
    const velocitiesZ = new Float32Array(max);
    const life = new Float32Array(max);
    const lifeMax = new Float32Array(max);
    const drag = new Float32Array(max);
    const gravity = new Float32Array(max);
    const seed = new Float32Array(max);
    const curl = new Float32Array(max);
    const baseR = new Float32Array(max);
    const baseG = new Float32Array(max);
    const baseB = new Float32Array(max);

    const geometry = new THREE.BufferGeometry();
    const positionAttribute = new THREE.BufferAttribute(positions, 3);
    positionAttribute.setUsage(THREE.DynamicDrawUsage);
    const colorAttribute = new THREE.BufferAttribute(colors, 3);
    colorAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positionAttribute);
    geometry.setAttribute('color', colorAttribute);
    geometry.setDrawRange(0, 0);

    const material = new THREE.PointsMaterial({
      name: `fx-${name}`,
      size,
      map: glowTexture,
      transparent: true,
      opacity,
      alphaTest: 0.01,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      sizeAttenuation: true,
      toneMapped: false,
      fog: false,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 6;
    root.add(points);

    return {
      name, max, size,
      points, geometry, material,
      positionAttribute, colorAttribute,
      positions, colors,
      vx: velocitiesX, vy: velocitiesY, vz: velocitiesZ,
      life, lifeMax, drag, gravity, seed, curl,
      baseR, baseG, baseB,
      count: 0,
    };
  }

  const sparks = makePool('sparks', 520, 0.085, 1);
  const motes = makePool('motes', 320, 0.052, 0.85);
  const embers = makePool('embers', 240, 0.065, 0.95);
  const souls = makePool('souls', 240, 0.15, 1);

  function spawn(pool, x, y, z, vx, vy, vz, lifeSeconds, dragValue, gravityValue, r, g, b, curlValue = 0) {
    if (pool.count >= pool.max) return;
    const i = pool.count;
    pool.count += 1;
    pool.positions[i * 3] = x;
    pool.positions[i * 3 + 1] = y;
    pool.positions[i * 3 + 2] = z;
    pool.colors[i * 3] = r;
    pool.colors[i * 3 + 1] = g;
    pool.colors[i * 3 + 2] = b;
    pool.vx[i] = vx;
    pool.vy[i] = vy;
    pool.vz[i] = vz;
    pool.life[i] = lifeSeconds;
    pool.lifeMax[i] = lifeSeconds;
    pool.drag[i] = dragValue;
    pool.gravity[i] = gravityValue;
    pool.seed[i] = Math.random() * Math.PI * 2;
    pool.curl[i] = curlValue;
    pool.baseR[i] = r;
    pool.baseG[i] = g;
    pool.baseB[i] = b;
  }

  function copyParticle(pool, from, to) {
    pool.positions[to * 3] = pool.positions[from * 3];
    pool.positions[to * 3 + 1] = pool.positions[from * 3 + 1];
    pool.positions[to * 3 + 2] = pool.positions[from * 3 + 2];
    pool.vx[to] = pool.vx[from];
    pool.vy[to] = pool.vy[from];
    pool.vz[to] = pool.vz[from];
    pool.life[to] = pool.life[from];
    pool.lifeMax[to] = pool.lifeMax[from];
    pool.drag[to] = pool.drag[from];
    pool.gravity[to] = pool.gravity[from];
    pool.seed[to] = pool.seed[from];
    pool.curl[to] = pool.curl[from];
    pool.baseR[to] = pool.baseR[from];
    pool.baseG[to] = pool.baseG[from];
    pool.baseB[to] = pool.baseB[from];
  }

  function updatePool(pool, dt, time) {
    let i = 0;
    while (i < pool.count) {
      pool.life[i] -= dt;
      if (pool.life[i] <= 0) {
        pool.count -= 1;
        if (i !== pool.count) copyParticle(pool, pool.count, i);
        continue;
      }
      const damping = Math.max(0, 1 - pool.drag[i] * dt);
      pool.vx[i] *= damping;
      pool.vy[i] *= damping;
      pool.vz[i] *= damping;
      if (pool.curl[i] !== 0) {
        pool.vx[i] += Math.sin(time * 2.6 + pool.seed[i]) * pool.curl[i] * dt;
        pool.vz[i] += Math.cos(time * 2.1 + pool.seed[i]) * pool.curl[i] * 0.6 * dt;
      }
      pool.vy[i] += pool.gravity[i] * dt;
      pool.positions[i * 3] += pool.vx[i] * dt;
      pool.positions[i * 3 + 1] += pool.vy[i] * dt;
      pool.positions[i * 3 + 2] += pool.vz[i] * dt;

      const remaining = clamp(pool.life[i] / pool.lifeMax[i], 0, 1);
      const brightness = smoothstep(0, 0.4, remaining);
      pool.colors[i * 3] = pool.baseR[i] * brightness;
      pool.colors[i * 3 + 1] = pool.baseG[i] * brightness;
      pool.colors[i * 3 + 2] = pool.baseB[i] * brightness;
      i += 1;
    }
    pool.geometry.setDrawRange(0, pool.count);
    pool.positionAttribute.needsUpdate = true;
    pool.colorAttribute.needsUpdate = true;
  }

  function resolveColor(color, fallback) {
    if (color === undefined || color === null) {
      tmpColor.setHex(fallback);
    } else if (color && color.isColor) {
      tmpColor.copy(color);
    } else {
      try {
        tmpColor.set(color);
      } catch (error) {
        tmpColor.setHex(fallback);
      }
    }
    return tmpColor;
  }

  function burstRadial(pool, position, count, speedMin, speedMax, lifeMin, lifeMax, gravityValue, dragValue, color, options = {}) {
    const x = Number(position?.x) || 0;
    const y = Number(position?.y) || 0;
    const z = Number(position?.z) || 0.6;
    const base = resolveColor(color, options.fallback ?? 0xfff2c4);
    const r = base.r;
    const g = base.g;
    const b = base.b;
    const upBias = options.upBias ?? 0;
    const curl = options.curl ?? 0;
    const spread = options.spread ?? 0.12;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = randomRange(speedMin, speedMax);
      const lightness = randomRange(0.75, 1.08);
      spawn(
        pool,
        x + randomRange(-spread, spread),
        y + randomRange(-spread, spread),
        z + randomRange(-spread, spread * 0.6),
        Math.cos(angle) * speed,
        Math.sin(angle) * speed * randomRange(0.6, 1.15) + upBias,
        randomRange(-0.4, 0.4) * speed * 0.25,
        randomRange(lifeMin, lifeMax),
        dragValue,
        gravityValue,
        clamp(r * lightness, 0, 2),
        clamp(g * lightness, 0, 2),
        clamp(b * lightness, 0, 2),
        curl,
      );
    }
  }

  function burstRain(position, color) {
    const x = Number(position?.x) || 0;
    const y = Number(position?.y) || 0;
    const z = Number(position?.z) || 0.6;
    const base = resolveColor(color, 0x9db7e8);
    for (let i = 0; i < 56; i += 1) {
      const lightness = randomRange(0.7, 1.05);
      spawn(
        motes,
        x + randomRange(-2.6, 2.6),
        y + randomRange(3.0, 7.0),
        z + randomRange(-0.6, 0.6),
        randomRange(-0.35, 0.35),
        -randomRange(5.0, 8.0),
        randomRange(-0.2, 0.2),
        randomRange(0.8, 1.35),
        0.04,
        0,
        clamp(base.r * lightness, 0, 2),
        clamp(base.g * lightness, 0, 2),
        clamp(base.b * lightness, 0, 2),
        0,
      );
    }
  }

  function burst(kind, position, color) {
    const type = String(kind || 'spark').toLowerCase();
    if (type === 'attack' || type === 'sword' || type === 'slash' || type === 'swing' || type === 'spark') {
      burstRadial(sparks, position, 15, 2.2, 6.0, 0.16, 0.38, 8.5, 2.6, color ?? 0xfff0c0, { upBias: 0.6 });
      burstRadial(souls, position, 1, 0, 0, 0.12, 0.18, 0, 4, color ?? 0xdff4ff, { spread: 0.02 });
    } else if (type === 'hit' || type === 'impact' || type === 'hitspark') {
      burstRadial(sparks, position, 24, 2.6, 7.4, 0.2, 0.52, 9.5, 2.0, color ?? 0xffb15c, { upBias: 0.8 });
      burstRadial(souls, position, 2, 0, 0.4, 0.14, 0.24, 0, 3, color ?? 0xfff0cf, { spread: 0.06 });
      burstRadial(motes, position, 7, 0.3, 1.2, 0.5, 1.1, -0.4, 1.1, color ?? 0xd9c7b5, { spread: 0.2 });
    } else if (type === 'kill' || type === 'death' || type === 'dissolve') {
      burstRadial(souls, position, 20, 0.5, 2.2, 0.7, 1.5, -1.6, 0.7, color ?? 0xa77bff, { upBias: 1.1, curl: 1.4, spread: 0.28 });
      burstRadial(sparks, position, 16, 1.6, 4.6, 0.22, 0.5, 7, 2.4, color ?? 0xc9a6ff, { upBias: 0.6 });
    } else if (type === 'soul' || type === 'spirit' || type === 'wisp') {
      burstRadial(souls, position, 10, 0.25, 1.1, 0.8, 1.6, -1.5, 0.5, color ?? 0x9a7bff, { upBias: 1.0, curl: 1.8, spread: 0.2 });
    } else if (type === 'pickup' || type === 'item' || type === 'collect') {
      burstRadial(souls, position, 14, 0.6, 2.1, 0.5, 1.2, -1.1, 0.8, color ?? 0xffd45e, { upBias: 1.2, curl: 0.9, spread: 0.18 });
      burstRadial(sparks, position, 10, 1.4, 3.4, 0.2, 0.4, 5, 2.6, color ?? 0xfff2b0, { upBias: 0.4 });
    } else if (type === 'dust' || type === 'mote') {
      burstRadial(motes, position, 9, 0.06, 0.5, 1.0, 2.4, 0.02, 0.9, color ?? 0xaab8d6, { spread: 0.5 });
    } else if (type === 'ember' || type === 'candle' || type === 'flame') {
      burstRadial(embers, position, 8, 0.15, 0.9, 0.7, 1.6, -0.55, 0.9, color ?? 0xff8a3d, { upBias: 0.8, curl: 0.5, spread: 0.14 });
    } else if (type === 'dash' || type === 'dodge') {
      burstRadial(sparks, position, 12, 1.8, 4.4, 0.16, 0.32, 4.5, 3.2, color ?? 0x8fd0ff, { upBias: 0.1 });
    } else if (type === 'heal') {
      burstRadial(motes, position, 16, 0.4, 1.6, 0.8, 1.6, -1.0, 0.8, color ?? 0x7dffb0, { upBias: 1.0, curl: 0.8, spread: 0.3 });
    } else if (type === 'hurt' || type === 'playerhurt') {
      burstRadial(sparks, position, 20, 2.0, 5.6, 0.2, 0.45, 8, 2.2, color ?? 0xff5b4d, { upBias: 0.4 });
      burstRadial(souls, position, 4, 0.2, 0.8, 0.35, 0.6, -0.6, 1.6, color ?? 0xff8f78, { spread: 0.12 });
    } else if (type === 'ambient') {
      burstRadial(motes, position, 6, 0.05, 0.3, 1.4, 2.6, 0, 0.6, color ?? 0x9fb4dc, { spread: 0.6 });
    } else if (type === 'rain' || type === 'storm') {
      burstRain(position, color);
    } else {
      burstRadial(sparks, position, 12, 1.5, 4.0, 0.2, 0.45, 7, 2.4, color ?? 0xcfd8ff, { upBias: 0.4 });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Ambient dust and embers                                             */
  /* ------------------------------------------------------------------ */

  let dustTimer = 0;
  let emberTimer = 0;

  function spawnAmbientDust() {
    const x = randomRange(-2, 20);
    const y = randomRange(0.3, 9.5);
    const z = randomRange(-1.1, 2.0);
    spawn(
      motes,
      x, y, z,
      randomRange(-0.05, 0.05),
      randomRange(-0.03, 0.06),
      randomRange(-0.02, 0.02),
      randomRange(2.4, 5.0),
      0.05,
      0,
      randomRange(0.5, 0.68),
      randomRange(0.58, 0.76),
      randomRange(0.82, 1.0),
      randomRange(0.1, 0.3),
    );
  }

  function spawnAmbientEmber() {
    const x = randomRange(0.5, 18);
    const y = randomRange(0.25, 2.4);
    spawn(
      embers,
      x, y, randomRange(-0.4, 1.3),
      randomRange(-0.07, 0.07),
      randomRange(0.35, 0.9),
      randomRange(-0.02, 0.02),
      randomRange(0.9, 2.0),
      0.35,
      -0.08,
      randomRange(0.9, 1.1),
      randomRange(0.35, 0.55),
      randomRange(0.08, 0.18),
      randomRange(0.2, 0.5),
    );
  }

  function update(dt, time) {
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    const clock = Number.isFinite(time) ? time : 0;

    dustTimer -= step;
    if (dustTimer <= 0) {
      dustTimer = randomRange(0.16, 0.3);
      spawnAmbientDust();
    }
    emberTimer -= step;
    if (emberTimer <= 0) {
      emberTimer = randomRange(0.5, 1.1);
      spawnAmbientEmber();
    }

    updatePool(sparks, step, clock);
    updatePool(motes, step, clock);
    updatePool(embers, step, clock);
    updatePool(souls, step, clock);
  }

  function dispose() {
    for (const pool of [sparks, motes, embers, souls]) {
      pool.geometry.dispose();
      pool.material.dispose();
    }
    root.removeFromParent();
    root.clear();
  }

  return { burst, update, dispose };
}
