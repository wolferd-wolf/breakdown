import * as THREE from 'three';

/**
 * Generates a subtle tactile micro-grain voxel surface texture so every block
 * catches light with delicate edge bevel shading like Teardown rather than flat plastic.
 */
export function createVoxelFaceTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f2f2f2';
  ctx.fillRect(0, 0, size, size);

  // Subtle organic speckle grain
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  let seed = 48151623;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Subtle organic micro-grain only (no dark tile grid border on flat surfaces!)
      const grain = 0.965 + rand() * 0.055;
      const v = Math.min(255, Math.max(0, Math.round(248 * grain)));
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 4;
  return tex;
}

/** Soft radial glow sprite for sun halo, explosion bloom flash, and interior lamp halos. */
export function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.22, 'rgba(255, 240, 200, 0.72)');
  grad.addColorStop(0.52, 'rgba(255, 195, 120, 0.2)');
  grad.addColorStop(1.0, 'rgba(255, 160, 80, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Tiny soft circular bokeh texture for dust motes (eliminates square point sprites). */
export function createBokehTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 248, 224, 0.95)');
  grad.addColorStop(0.35, 'rgba(255, 232, 184, 0.52)');
  grad.addColorStop(0.75, 'rgba(255, 214, 150, 0.1)');
  grad.addColorStop(1.0, 'rgba(255, 200, 120, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Billowy multi-lobe smoke & fireball sprite texture for organic explosion plumes. */
export function createSmokeTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const puffs = [
    { x: 64, y: 62, r: 38, a: 0.72 },
    { x: 42, y: 52, r: 28, a: 0.56 },
    { x: 86, y: 54, r: 27, a: 0.52 },
    { x: 52, y: 80, r: 29, a: 0.48 },
    { x: 78, y: 78, r: 26, a: 0.46 },
    { x: 64, y: 40, r: 24, a: 0.42 },
    { x: 34, y: 70, r: 20, a: 0.36 },
    { x: 94, y: 70, r: 20, a: 0.34 },
  ];

  for (const p of puffs) {
    const grad = ctx.createRadialGradient(p.x, p.y - p.r * 0.12, 0, p.x, p.y, p.r);
    grad.addColorStop(0, `rgba(255, 255, 255, ${p.a})`);
    grad.addColorStop(0.5, `rgba(220, 214, 206, ${p.a * 0.5})`);
    grad.addColorStop(1, 'rgba(180, 175, 170, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Subtle diagonal volumetric sun-shaft light beam texture. */
export function createSunShaftTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(255, 238, 196, 0.0)');
  grad.addColorStop(0.18, 'rgba(255, 230, 178, 0.36)');
  grad.addColorStop(0.65, 'rgba(255, 212, 148, 0.14)');
  grad.addColorStop(1, 'rgba(255, 200, 130, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Fade horizontally
  ctx.globalCompositeOperation = 'destination-in';
  const hGrad = ctx.createLinearGradient(0, 0, w, 0);
  hGrad.addColorStop(0, 'rgba(0,0,0,0)');
  hGrad.addColorStop(0.35, 'rgba(0,0,0,1)');
  hGrad.addColorStop(0.65, 'rgba(0,0,0,1)');
  hGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
