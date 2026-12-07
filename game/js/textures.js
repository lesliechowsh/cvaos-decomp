import * as THREE from 'three';

/*
 * Procedural Canvas textures for the playable demo. No external images: every
 * map is synthesised here at first use and cached by key.
 *
 * Noise / tileable-value-noise approach and the general "materials from code"
 * idea are adapted from the MIT-licensed project "room-at-dawn"
 * (https://github.com/shubhu121/room-at-dawn, MIT). No code is copied
 * verbatim; the implementation below is written for this castle demo.
 */

const cache = new Map();

function cached(key, factory) {
  if (!cache.has(key)) cache.set(key, factory());
  return cache.get(key);
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function canvasTexture(canvas, { srgb = true, wrap = true, anisotropy = 4 } = {}) {
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (wrap) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
  }
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

/** Clone a cached map so each material can own its repeat without clobbering the shared source. */
export function repeatTexture(base, repeatX = 1, repeatY = 1) {
  const texture = base.clone();
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.needsUpdate = true;
  return texture;
}

/* ------------------------------------------------------------------ */
/* Noise helpers (tileable lattice value noise)                        */
/* ------------------------------------------------------------------ */

function hash2(x, y, seed = 0) {
  const value = Math.sin((x + seed * 17.13) * 127.1 + (y - seed * 7.31) * 311.7) * 43758.5453123;
  return value - Math.floor(value);
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function pnoise(x, y, periodX, periodY, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = smooth(fx);
  const uy = smooth(fy);
  let x0 = ix % periodX;
  let y0 = iy % periodY;
  if (x0 < 0) x0 += periodX;
  if (y0 < 0) y0 += periodY;
  const x1 = x0 + 1 === periodX ? 0 : x0 + 1;
  const y1 = y0 + 1 === periodY ? 0 : y0 + 1;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  const top = a + (b - a) * ux;
  const bottom = c + (d - c) * ux;
  return top + (bottom - top) * uy;
}

function fbm(x, y, periodX, periodY, octaves, seed = 0) {
  let amplitude = 0.5;
  let sum = 0;
  let total = 0;
  let fx = 1;
  let fy = 1;
  for (let i = 0; i < octaves; i += 1) {
    sum += amplitude * pnoise(x * fx, y * fy, periodX * fx, periodY * fy, seed + i * 17);
    total += amplitude;
    amplitude *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return total > 0 ? sum / total : 0.5;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/* ------------------------------------------------------------------ */
/* Stone                                                               */
/* ------------------------------------------------------------------ */

const STONE_RGB = [150, 141, 132];

function buildStoneCanvases(seed) {
  const N = 512;
  const BLOCK_W = 128;
  const BLOCK_H = 64;
  const mapCanvas = makeCanvas(N, N);
  const bumpCanvas = makeCanvas(N, N);
  const mapCtx = mapCanvas.getContext('2d');
  const bumpCtx = bumpCanvas.getContext('2d');
  const mapImage = mapCtx.createImageData(N, N);
  const bumpImage = bumpCtx.createImageData(N, N);
  const mapData = mapImage.data;
  const bumpData = bumpImage.data;

  for (let y = 0; y < N; y += 1) {
    const row = Math.floor(y / BLOCK_H);
    const rowOffset = (row % 2) * BLOCK_W * 0.5;
    const ly = y - row * BLOCK_H;
    for (let x = 0; x < N; x += 1) {
      const shifted = x + rowOffset;
      let col = Math.floor(shifted / BLOCK_W) % (N / BLOCK_W);
      if (col < 0) col += N / BLOCK_W;
      const lx = shifted - Math.floor(shifted / BLOCK_W) * BLOCK_W;

      const blockTone = hash2(col, row, seed);
      const coarse = fbm((x / N) * 6, (y / N) * 6, 6, 6, 4, seed + 1);
      const fine = fbm((x / N) * 28, (y / N) * 28, 28, 28, 2, seed + 9);
      const stain = fbm((x / N) * 3, (y / N) * 3, 3, 3, 3, seed + 21);

      let tone = 0.66 + blockTone * 0.28 + (coarse - 0.5) * 0.34 + (fine - 0.5) * 0.1;
      tone *= 0.9 + stain * 0.2;

      const edge = Math.min(lx, ly, BLOCK_W - lx, BLOCK_H - ly);
      let r = STONE_RGB[0] * tone;
      let g = STONE_RGB[1] * tone;
      let b = STONE_RGB[2] * tone;

      let bump = 128 + (tone - 0.8) * 95;
      if (edge < 2.5) {
        // recessed mortar joint
        r *= 0.36;
        g *= 0.36;
        b *= 0.4;
        bump = 62 + fine * 24;
      } else if (edge < 5) {
        // chipped, slightly lit block arris
        r *= 1.1;
        g *= 1.08;
        b *= 1.04;
        bump = 168 + fine * 40;
      } else {
        bump += (fine - 0.5) * 34;
      }

      // hairline cracks and damp veins
      const crack = Math.abs(fbm((x / N) * 9, (y / N) * 5, 9, 5, 3, seed + 4) - 0.5);
      if (crack < 0.007) {
        r *= 0.58;
        g *= 0.58;
        b *= 0.62;
        bump -= 26;
      }

      const i = (y * N + x) * 4;
      mapData[i] = clamp01(r / 255) * 255;
      mapData[i + 1] = clamp01(g / 255) * 255;
      mapData[i + 2] = clamp01(b / 255) * 255;
      mapData[i + 3] = 255;
      const bumpValue = clamp01(bump / 255) * 255;
      bumpData[i] = bumpValue;
      bumpData[i + 1] = bumpValue;
      bumpData[i + 2] = bumpValue;
      bumpData[i + 3] = 255;
    }
  }

  mapCtx.putImageData(mapImage, 0, 0);
  bumpCtx.putImageData(bumpImage, 0, 0);
  return { mapCanvas, bumpCanvas };
}

/** Blocky flagstone / ashlar walls. Returns { map, bumpMap } sharing one cached pair. */
export function getStoneMaps(seed = 1) {
  return cached(`stone:${seed}`, () => {
    const { mapCanvas, bumpCanvas } = buildStoneCanvases(seed);
    return {
      map: canvasTexture(mapCanvas, { anisotropy: 8 }),
      bumpMap: canvasTexture(bumpCanvas, { srgb: false, anisotropy: 8 }),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Wood                                                                */
/* ------------------------------------------------------------------ */

function buildWoodCanvases(seed) {
  const N = 256;
  const mapCanvas = makeCanvas(N, N);
  const bumpCanvas = makeCanvas(N, N);
  const mapCtx = mapCanvas.getContext('2d');
  const bumpCtx = bumpCanvas.getContext('2d');
  const mapImage = mapCtx.createImageData(N, N);
  const bumpImage = bumpCtx.createImageData(N, N);
  const mapData = mapImage.data;
  const bumpData = bumpImage.data;

  for (let y = 0; y < N; y += 1) {
    const v = y / N;
    for (let x = 0; x < N; x += 1) {
      const u = x / N;
      const warp = fbm(u * 3, v * 5, 3, 5, 3, seed);
      const rings = 0.5 + 0.5 * Math.sin((v * 13 + warp * 2.2) * Math.PI * 2);
      const streak = fbm(u * 4, v * 48, 4, 48, 2, seed + 3);
      const pores = pnoise(u * 64, v * 220, 64, 220, seed + 7);
      const grain = clamp01(0.45 + rings * 0.28 + (streak - 0.5) * 0.5);
      const poreDark = pores > 0.78 ? (pores - 0.78) * 2.2 : 0;
      const tone = (0.78 + grain * 0.34 - poreDark * 0.42) * 0.8;

      const i = (y * N + x) * 4;
      mapData[i] = clamp01(0.46 * tone + 0.1) * 255;
      mapData[i + 1] = clamp01(0.3 * tone + 0.06) * 255;
      mapData[i + 2] = clamp01(0.19 * tone + 0.04) * 255;
      mapData[i + 3] = 255;

      const bumpValue = clamp01(0.32 + grain * 0.5 - poreDark * 0.5) * 255;
      bumpData[i] = bumpValue;
      bumpData[i + 1] = bumpValue;
      bumpData[i + 2] = bumpValue;
      bumpData[i + 3] = 255;
    }
  }

  mapCtx.putImageData(mapImage, 0, 0);
  bumpCtx.putImageData(bumpImage, 0, 0);
  return { mapCanvas, bumpCanvas };
}

/** Weathered dark wood with visible grain. */
export function getWoodMaps(seed = 2) {
  return cached(`wood:${seed}`, () => {
    const { mapCanvas, bumpCanvas } = buildWoodCanvases(seed);
    return {
      map: canvasTexture(mapCanvas, { anisotropy: 8 }),
      bumpMap: canvasTexture(bumpCanvas, { srgb: false, anisotropy: 8 }),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Metal                                                               */
/* ------------------------------------------------------------------ */

export function getMetalTexture() {
  return cached('metal', () => {
    const N = 256;
    const canvas = makeCanvas(N, N);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(N, N);
    const data = image.data;
    for (let y = 0; y < N; y += 1) {
      for (let x = 0; x < N; x += 1) {
        const u = x / N;
        const v = y / N;
        const brushed = fbm(u * 2, v * 72, 2, 72, 3, 13);
        const cloud = fbm(u * 4, v * 4, 4, 4, 3, 17);
        const scratch = Math.abs(pnoise(u * 4, v * 180, 4, 180, 19) - 0.5);
        const tone = clamp01(0.55 + (brushed - 0.5) * 0.45 + (cloud - 0.5) * 0.22 - (scratch < 0.02 ? 0.22 : 0));
        const i = (y * N + x) * 4;
        data[i] = tone * 255;
        data[i + 1] = tone * 252;
        data[i + 2] = tone * 245;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasTexture(canvas, { anisotropy: 4 });
  });
}

/* ------------------------------------------------------------------ */
/* Cloth                                                               */
/* ------------------------------------------------------------------ */

export function getClothMaps() {
  return cached('cloth', () => {
    const N = 256;
    const THREADS = 36;
    const mapCanvas = makeCanvas(N, N);
    const bumpCanvas = makeCanvas(N, N);
    const mapCtx = mapCanvas.getContext('2d');
    const bumpCtx = bumpCanvas.getContext('2d');
    const mapImage = mapCtx.createImageData(N, N);
    const bumpImage = bumpCtx.createImageData(N, N);
    const mapData = mapImage.data;
    const bumpData = bumpImage.data;
    const cell = N / THREADS;

    for (let y = 0; y < N; y += 1) {
      for (let x = 0; x < N; x += 1) {
        const tx = x / cell;
        const ty = y / cell;
        const ix = Math.floor(tx);
        const iy = Math.floor(ty);
        const fx = tx - ix;
        const fy = ty - iy;
        const over = (ix + iy) % 2 === 0;
        const alongX = over ? Math.sin(fx * Math.PI) : Math.sin(fy * Math.PI);
        const alongY = over ? Math.sin(fy * Math.PI) : Math.sin(fx * Math.PI);
        const slub = 0.85 + hash2(ix, iy, 31) * 0.3;
        const weave = clamp01(0.42 + alongX * 0.3 + alongY * 0.18);
        const tone = weave * slub;
        const i = (y * N + x) * 4;
        mapData[i] = clamp01(0.62 * tone + 0.2) * 255;
        mapData[i + 1] = clamp01(0.58 * tone + 0.18) * 255;
        mapData[i + 2] = clamp01(0.55 * tone + 0.17) * 255;
        mapData[i + 3] = 255;
        const bumpValue = clamp01(0.2 + weave * 0.7) * 255;
        bumpData[i] = bumpValue;
        bumpData[i + 1] = bumpValue;
        bumpData[i + 2] = bumpValue;
        bumpData[i + 3] = 255;
      }
    }
    mapCtx.putImageData(mapImage, 0, 0);
    bumpCtx.putImageData(bumpImage, 0, 0);
    return {
      map: canvasTexture(mapCanvas, { anisotropy: 4 }),
      bumpMap: canvasTexture(bumpCanvas, { srgb: false, anisotropy: 4 }),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Glow / flame / beam / fog / moon / sky                              */
/* ------------------------------------------------------------------ */

/** Soft radial glow used by additive sprites, point lights and particles. */
export function getGlowTexture() {
  return cached('glow', () => {
    const S = 128;
    const canvas = makeCanvas(S, S);
    const ctx = canvas.getContext('2d');
    const c = S / 2;
    const gradient = ctx.createRadialGradient(c, c, 0, c, c, c);
    gradient.addColorStop(0.0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.18, 'rgba(255,255,255,0.75)');
    gradient.addColorStop(0.42, 'rgba(255,255,255,0.26)');
    gradient.addColorStop(0.72, 'rgba(255,255,255,0.06)');
    gradient.addColorStop(1.0, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, S, S);
    return canvasTexture(canvas, { wrap: false });
  });
}

/** Teardrop flame billboard: white-hot core, amber body, transparent edge. */
export function getFlameTexture() {
  return cached('flame', () => {
    const W = 64;
    const H = 128;
    const canvas = makeCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(W, H);
    const data = image.data;
    for (let y = 0; y < H; y += 1) {
      const t = y / (H - 1); // 0 tip, 1 base
      const centre = W * 0.5;
      const halfWidth = W * 0.42 * Math.pow(Math.sin(Math.PI * clamp01(t * 0.94 + 0.06)), 0.7) * (0.45 + 0.55 * t);
      for (let x = 0; x < W; x += 1) {
        const dx = Math.abs(x - centre);
        const edge = halfWidth > 0.001 ? clamp01(1 - dx / halfWidth) : 0;
        const core = Math.pow(edge, 2.2) * clamp01(1.15 - t * 0.55);
        let r = 255;
        let g = 255;
        let b = 255;
        if (core < 0.78) {
          const q = clamp01(core / 0.78);
          r = lerp(255, 255, q);
          g = lerp(88, 238, q);
          b = lerp(24, 205, q);
        }
        const i = (y * W + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = clamp01(core) * 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasTexture(canvas, { wrap: false });
  });
}

/** Vertical shaft with soft sides, for window moonlight. */
export function getBeamTexture() {
  return cached('beam', () => {
    const W = 128;
    const H = 256;
    const canvas = makeCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(W, H);
    const data = image.data;
    for (let y = 0; y < H; y += 1) {
      const v = y / (H - 1);
      const lengthFade = Math.pow(Math.sin(Math.PI * clamp01(v * 0.92 + 0.04)), 1.35);
      for (let x = 0; x < W; x += 1) {
        const u = x / (W - 1);
        const side = Math.exp(-Math.pow((u - 0.5) / 0.23, 2) * 3.2);
        const streak = 0.75 + 0.25 * pnoise(u * 8, v * 2, 8, 2, 41);
        const alpha = clamp01(side * lengthFade * streak);
        const i = (y * W + x) * 4;
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
        data[i + 3] = alpha * 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasTexture(canvas, { wrap: false });
  });
}

/** Tileable soft cloud / mist alpha map. */
export function getFogTexture() {
  return cached('fog', () => {
    const N = 256;
    const canvas = makeCanvas(N, N);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(N, N);
    const data = image.data;
    for (let y = 0; y < N; y += 1) {
      for (let x = 0; x < N; x += 1) {
        const u = x / N;
        const v = y / N;
        const broad = fbm(u * 3, v * 3, 3, 3, 4, 51);
        const detail = fbm(u * 9, v * 9, 9, 9, 3, 57);
        const alpha = clamp01((broad - 0.38) * 2.4 + (detail - 0.5) * 0.55);
        const i = (y * N + x) * 4;
        data[i] = 225;
        data[i + 1] = 231;
        data[i + 2] = 240;
        data[i + 3] = alpha * 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasTexture(canvas, { anisotropy: 2 });
  });
}

/** Full moon disc with maria and a soft halo. */
export function getMoonTexture() {
  return cached('moon', () => {
    const S = 256;
    const canvas = makeCanvas(S, S);
    const ctx = canvas.getContext('2d');
    const c = S / 2;
    const halo = ctx.createRadialGradient(c, c, S * 0.18, c, c, S * 0.5);
    halo.addColorStop(0, 'rgba(224,236,255,0.9)');
    halo.addColorStop(0.42, 'rgba(180,202,255,0.24)');
    halo.addColorStop(0.72, 'rgba(150,180,255,0.07)');
    halo.addColorStop(1, 'rgba(120,150,255,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, S, S);

    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, S * 0.19, 0, Math.PI * 2);
    ctx.clip();
    const disc = ctx.createRadialGradient(c - S * 0.04, c - S * 0.05, S * 0.02, c, c, S * 0.2);
    disc.addColorStop(0, '#ffffff');
    disc.addColorStop(0.7, '#e9edf3');
    disc.addColorStop(1, '#c8d2e2');
    ctx.fillStyle = disc;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(150,161,184,0.4)';
    const craters = [
      [-0.05, -0.04, 0.045], [0.06, 0.02, 0.035], [-0.02, 0.075, 0.026],
      [0.09, -0.07, 0.022], [-0.09, 0.04, 0.018], [0.02, -0.1, 0.016],
    ];
    for (const [cx, cy, r] of craters) {
      ctx.beginPath();
      ctx.arc(c + cx * S, c + cy * S, r * S, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return canvasTexture(canvas, { wrap: false });
  });
}

/** Night sky gradient with faint cloud bands and an area-tinted horizon glow. */
export function getSkyTexture(top, middle, bottom, horizonGlow) {
  const topHex = top.getHexString();
  const midHex = middle.getHexString();
  const botHex = bottom.getHexString();
  const glowHex = horizonGlow.getHexString();
  return cached(`sky:${topHex}:${midHex}:${botHex}:${glowHex}`, () => {
    const W = 256;
    const H = 512;
    const topColor = top.clone();
    const midColor = middle.clone();
    const botColor = bottom.clone();
    const glowColor = horizonGlow.clone();
    const canvas = makeCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(W, H);
    const data = image.data;
    for (let y = 0; y < H; y += 1) {
      const v = y / (H - 1);
      let base;
      if (v < 0.55) {
        base = topColor.clone().lerp(midColor, smooth(v / 0.55));
      } else {
        base = midColor.clone().lerp(botColor, smooth((v - 0.55) / 0.45));
      }
      for (let x = 0; x < W; x += 1) {
        const u = x / W;
        const clouds = fbm(u * 4, v * 6, 4, 6, 4, 71);
        const veil = fbm(u * 2, v * 2, 2, 2, 3, 73);
        const horizon = Math.pow(clamp01((v - 0.55) / 0.45), 2.2);
        const r = clamp01(base.r + glowColor.r * horizon * 0.18 + (clouds - 0.5) * 0.045);
        const g = clamp01(base.g + glowColor.g * horizon * 0.18 + (clouds - 0.5) * 0.05 + veil * 0.012);
        const b = clamp01(base.b + glowColor.b * horizon * 0.2 + (clouds - 0.5) * 0.06 + veil * 0.02);
        const i = (y * W + x) * 4;
        data[i] = r * 255;
        data[i + 1] = g * 255;
        data[i + 2] = b * 255;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasTexture(canvas, { wrap: false, anisotropy: 2 });
  });
}
