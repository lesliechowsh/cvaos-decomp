import * as THREE from 'three';

/**
 * Small canvas-generated radial gradient.  Used for additive glows, the abyss
 * halo and the save/warp point sprites, so the demo needs no image assets.
 */
export function makeRadialTexture(size = 256, stops = null) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;
  const gradient = ctx.createRadialGradient(c, c, 0, c, c, c);
  const palette = stops || [
    [0.0, 'rgba(255,255,255,1)'],
    [0.22, 'rgba(255,255,255,0.62)'],
    [0.52, 'rgba(255,255,255,0.16)'],
    [1.0, 'rgba(255,255,255,0)'],
  ];
  for (const [offset, color] of palette) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function makeMoonTexture(size = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;
  const gradient = ctx.createRadialGradient(c, c, 0, c, c, c);
  gradient.addColorStop(0.0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.62, 'rgba(244,248,255,0.95)');
  gradient.addColorStop(0.74, 'rgba(205,222,255,0.28)');
  gradient.addColorStop(0.86, 'rgba(180,200,255,0.08)');
  gradient.addColorStop(1.0, 'rgba(150,180,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
