import * as THREE from 'three';
import { MaterialId, VOXEL_SIZE, WORLD_X, WORLD_Z } from '../core/types';
import { getMaterial, sampleVoxelColor } from '../core/materials';
import { createBokehTexture, createGlowTexture, createSmokeTexture } from '../core/textures';
import { type BrokenVoxel, VoxelWorld } from '../voxel/VoxelWorld';

interface DebrisPiece {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  angVel: THREE.Vector3;
  scale: number;
  age: number;
  life: number;
  color: THREE.Color;
  settled: boolean;
}

interface PuffParticle {
  active: boolean;
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
  rotSpeed: number;
  mode: 'smoke' | 'spark' | 'fireball' | 'flash';
}

interface FireVoxel {
  x: number;
  y: number;
  z: number;
  life: number;
  spreadTimer: number;
  smokeTimer: number;
}

interface FlashLightSlot {
  light: THREE.PointLight;
  age: number;
  duration: number;
  maxIntensity: number;
  active: boolean;
}

const MAX_DEBRIS = 1400;
const MAX_PUFFS = 260;
const MAX_FLASH_LIGHTS = 4;
const MAX_FIRES = 80;
const FIRE_COLOR_HOT = new THREE.Color(0xffe08a);
const FIRE_COLOR_MID = new THREE.Color(0xe86b24);
const FIRE_COLOR_SOOT = new THREE.Color(0x2d2824);
const FIRE_SPREAD_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Teardown-inspired destruction VFX system engineered for steady FPS:
 *  - Pre-allocated pool of instanced tumbling voxel debris with real grid collision
 *  - Pre-allocated pool of smoke/fireball/spark sprites (zero per-particle GC!)
 *  - Pre-allocated pool of explosion PointLights (zero shader recompiles!)
 *  - Multi-layered clustered fireball + rolling charcoal smoke (no smooth soap-bubble sphere!)
 *  - Soft circular bokeh dust motes drifting across the sunlit courtyard
 *  - Spreading voxel fire with charring & barrel chain ignition
 */
export class EffectsSystem {
  private readonly scene: THREE.Scene;
  private readonly world: VoxelWorld;
  private readonly onFireBurned: (x: number, y: number, z: number, mat: MaterialId) => void;
  private readonly onBarrelIgnited: (x: number, y: number, z: number) => void;

  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly debris: DebrisPiece[] = [];
  private debrisCursor = 0;
  private readonly dummy = new THREE.Object3D();

  private readonly smokeTex: THREE.CanvasTexture;
  private readonly glowTex: THREE.CanvasTexture;
  private readonly bokehTex: THREE.CanvasTexture;

  private readonly puffs: PuffParticle[] = [];
  private puffCursor = 0;
  private readonly puffsGroup = new THREE.Group();

  private readonly flashLights: FlashLightSlot[] = [];
  private readonly fires = new Map<string, FireVoxel>();
  private readonly fireLight: THREE.PointLight;
  private readonly dustPoints: THREE.Points;

  private activeDebrisCount = 0;
  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    world: VoxelWorld,
    onFireBurned: (x: number, y: number, z: number, mat: MaterialId) => void,
    onBarrelIgnited: (x: number, y: number, z: number) => void
  ) {
    this.scene = scene;
    this.world = world;
    this.onFireBurned = onFireBurned;
    this.onBarrelIgnited = onBarrelIgnited;

    this.smokeTex = createSmokeTexture();
    this.glowTex = createGlowTexture();
    this.bokehTex = createBokehTexture();

    // Instanced voxel debris pool
    const cubeGeo = new THREE.BoxGeometry(
      VOXEL_SIZE * 0.7,
      VOXEL_SIZE * 0.7,
      VOXEL_SIZE * 0.7
    );
    const cubeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.08,
    });
    this.debrisMesh = new THREE.InstancedMesh(cubeGeo, cubeMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.castShadow = false;
    this.debrisMesh.receiveShadow = false;
    this.debrisMesh.frustumCulled = false;

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisMesh.setMatrixAt(i, zeroMatrix);
      this.debrisMesh.setColorAt(i, white);
      this.debris.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        angVel: new THREE.Vector3(),
        scale: 1,
        age: 0,
        life: 6,
        color: new THREE.Color(1, 1, 1),
        settled: false,
      });
    }
    this.scene.add(this.debrisMesh);

    // Pre-allocated sprite pool (avoids per-blast GC & WebGL material churn)
    for (let i = 0; i < MAX_PUFFS; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.smokeTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.puffsGroup.add(sprite);
      this.puffs.push({
        active: false,
        sprite,
        mat,
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        startScale: 1,
        endScale: 2,
        baseOpacity: 0.5,
        rotSpeed: 0,
        mode: 'smoke',
      });
    }
    this.scene.add(this.puffsGroup);

    // Fixed pool of explosion PointLights so shaders compile ONCE at boot
    for (let i = 0; i < MAX_FLASH_LIGHTS; i++) {
      const light = new THREE.PointLight(0xff9b3d, 0, 32, 1.45);
      light.position.set(0, -100, 0);
      this.scene.add(light);
      this.flashLights.push({
        light,
        age: 0,
        duration: 0.5,
        maxIntensity: 0,
        active: false,
      });
    }

    // Shared warm flickering light tracking active fires
    this.fireLight = new THREE.PointLight(0xff7724, 0, 18, 1.7);
    this.scene.add(this.fireLight);

    // Subtle sunlit circular bokeh dust motes drifting softly low across the courtyard
    const dustCount = 75;
    const dustPos = new Float32Array(dustCount * 3);
    const spanX = WORLD_X * VOXEL_SIZE;
    const spanZ = WORLD_Z * VOXEL_SIZE;
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = 12 + Math.random() * (spanX - 24);
      dustPos[i * 3 + 1] = 2.8 + Math.random() * 2.6;
      dustPos[i * 3 + 2] = 16 + Math.random() * (spanZ - 32);
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      map: this.bokehTex,
      color: 0xffdeb0,
      size: 0.16,
      transparent: true,
      opacity: 0.17,
      alphaTest: 0.01,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.scene.add(this.dustPoints);
  }

  private allocPuff(): PuffParticle {
    const slot = this.puffs[this.puffCursor];
    this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS;
    return slot;
  }

  public spawnVoxelDebris(
    voxels: ReadonlyArray<BrokenVoxel>,
    origin?: THREE.Vector3,
    blastSpeed = 5.5,
    maxSpawn = 120
  ): void {
    if (voxels.length === 0) return;
    const step = Math.max(1, Math.ceil(voxels.length / maxSpawn));
    const rgb: [number, number, number] = [0, 0, 0];

    for (let i = 0; i < voxels.length; i += step) {
      const v = voxels[i];
      const idx = this.debrisCursor;
      const slot = this.debris[idx];
      this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;

      sampleVoxelColor(v.mat, v.tint, v.scorch, rgb);
      slot.active = true;
      slot.settled = false;
      slot.age = 0;
      slot.life = 5.5 + Math.random() * 5.0;
      slot.scale = 0.55 + Math.random() * 0.6;
      slot.color.setRGB(rgb[0], rgb[1], rgb[2]);
      slot.pos.set(
        (v.x + 0.5) * VOXEL_SIZE,
        (v.y + 0.5) * VOXEL_SIZE,
        (v.z + 0.5) * VOXEL_SIZE
      );
      slot.rot.set(
        Math.random() * Math.PI,
        Math.random() * Math.PI,
        Math.random() * Math.PI
      );
      slot.angVel.set(
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14
      );

      if (origin) {
        const dir = slot.pos.clone().sub(origin);
        const len = Math.max(0.25, dir.length());
        dir
          .normalize()
          .multiplyScalar((blastSpeed * (0.65 + Math.random() * 0.7)) / Math.sqrt(len * 0.6 + 0.5));
        dir.y += 1.6 + Math.random() * 2.8;
        slot.vel.copy(dir);
      } else {
        slot.vel.set(
          (Math.random() - 0.5) * blastSpeed,
          1.4 + Math.random() * blastSpeed * 0.55,
          (Math.random() - 0.5) * blastSpeed
        );
      }
      this.debrisMesh.setColorAt(idx, slot.color);
    }

    if (this.debrisMesh.instanceColor) {
      this.debrisMesh.instanceColor.needsUpdate = true;
    }
  }

  public spawnSparks(x: number, y: number, z: number, count = 12, colorHex = 0xffca6b): void {
    for (let i = 0; i < count; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.mode = 'spark';
      p.age = 0;
      p.life = 0.24 + Math.random() * 0.26;
      p.startScale = 0.16 + Math.random() * 0.14;
      p.endScale = 0.03;
      p.baseOpacity = 0.95;
      p.rotSpeed = 0;
      p.vel.set(
        (Math.random() - 0.5) * 6.0,
        1.4 + Math.random() * 4.5,
        (Math.random() - 0.5) * 6.0
      );
      p.mat.map = this.glowTex;
      p.mat.color.setHex(colorHex);
      p.mat.blending = THREE.AdditiveBlending;
      p.mat.rotation = 0;
      p.mat.opacity = p.baseOpacity;
      p.sprite.position.set(x, y, z);
      p.sprite.scale.set(p.startScale, p.startScale, 1);
      p.sprite.visible = true;
    }
  }

  public spawnSmoke(
    x: number,
    y: number,
    z: number,
    count = 6,
    scale = 1.4,
    darkness = 0.26,
    riseSpeed = 1.8
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.allocPuff();
      const shade = Math.max(0.08, Math.min(0.85, darkness + (Math.random() - 0.5) * 0.12));
      p.active = true;
      p.mode = 'smoke';
      p.age = 0;
      p.life = 1.6 + Math.random() * 2.1;
      p.startScale = scale * (0.55 + Math.random() * 0.4);
      p.endScale = scale * (2.2 + Math.random() * 1.2);
      p.baseOpacity = 0.62;
      p.rotSpeed = (Math.random() - 0.5) * 0.9;
      p.vel.set(
        (Math.random() - 0.5) * 2.1,
        riseSpeed * (0.65 + Math.random() * 0.75),
        (Math.random() - 0.5) * 2.1
      );
      p.mat.map = this.smokeTex;
      p.mat.color.setRGB(shade, shade * 0.96, shade * 0.9);
      p.mat.blending = THREE.NormalBlending;
      p.mat.rotation = Math.random() * Math.PI * 2;
      p.mat.opacity = p.baseOpacity;
      p.sprite.position.set(
        x + (Math.random() - 0.5) * scale * 0.95,
        y + (Math.random() - 0.2) * scale * 0.6,
        z + (Math.random() - 0.5) * scale * 0.95
      );
      p.sprite.scale.set(p.startScale, p.startScale, 1);
      p.sprite.visible = true;
    }
  }

  public spawnExplosion(x: number, y: number, z: number, power = 1.0): void {
    // Grab pooled PointLight (zero shader recompilation!)
    const slot = this.flashLights.find((l) => !l.active) ?? this.flashLights[0];
    slot.active = true;
    slot.age = 0;
    slot.duration = 0.46 + power * 0.14;
    slot.maxIntensity = 36 * power;
    slot.light.position.set(x, y + 0.5, z);
    slot.light.distance = 24 + power * 10;
    slot.light.intensity = slot.maxIntensity;

    // 1. Hot brief core flash bloom sprite (replaces smooth soap-bubble sphere!)
    const flash = this.allocPuff();
    flash.active = true;
    flash.mode = 'flash';
    flash.age = 0;
    flash.life = 0.22;
    flash.startScale = 1.4 * power;
    flash.endScale = 5.2 * power;
    flash.baseOpacity = 0.92;
    flash.rotSpeed = 0;
    flash.vel.set(0, 0.3, 0);
    flash.mat.map = this.glowTex;
    flash.mat.color.setHex(0xffe6a3);
    flash.mat.blending = THREE.AdditiveBlending;
    flash.mat.opacity = 0.92;
    flash.sprite.position.set(x, y + 0.2, z);
    flash.sprite.scale.set(flash.startScale, flash.startScale, 1);
    flash.sprite.visible = true;

    // 2. Clustered billowing fireball puffs transitioning white-hot -> orange -> dark soot
    const fireCount = Math.round(9 * power);
    for (let i = 0; i < fireCount; i++) {
      const p = this.allocPuff();
      p.active = true;
      p.mode = 'fireball';
      p.age = 0;
      p.life = 0.42 + Math.random() * 0.48;
      p.startScale = (0.85 + Math.random() * 0.65) * power;
      p.endScale = (2.8 + Math.random() * 1.4) * power;
      p.baseOpacity = 0.88;
      p.rotSpeed = (Math.random() - 0.5) * 2.1;
      const spread = 2.6 * power;
      p.vel.set(
        (Math.random() - 0.5) * spread,
        1.2 + Math.random() * 3.4 * power,
        (Math.random() - 0.5) * spread
      );
      p.mat.map = this.smokeTex;
      p.mat.color.setHex(0xffd27a);
      p.mat.blending = THREE.NormalBlending;
      p.mat.rotation = Math.random() * Math.PI * 2;
      p.mat.opacity = p.baseOpacity;
      p.sprite.position.set(
        x + (Math.random() - 0.5) * 1.2 * power,
        y + (Math.random() - 0.2) * 0.9 * power,
        z + (Math.random() - 0.5) * 1.2 * power
      );
      p.sprite.scale.set(p.startScale, p.startScale, 1);
      p.sprite.visible = true;
    }

    // 3. Flying ember sparks + wide billowing dark soot smoke cloud
    this.spawnSparks(x, y, z, Math.round(22 * power), 0xffbd52);
    this.spawnSmoke(x, y + 0.4, z, Math.round(14 * power), 1.5 * power, 0.16, 2.7);
    this.spawnSmoke(x, y + 0.2, z, Math.round(8 * power), 1.15 * power, 0.36, 1.3);
  }

  public igniteVoxel(vx: number, vy: number, vz: number): void {
    if (this.fires.size >= MAX_FIRES) return;
    const mat = this.world.get(vx, vy, vz);
    const def = getMaterial(mat);
    if (!def.flammable && !def.explosive) return;

    const key = `${vx},${vy},${vz}`;
    if (this.fires.has(key)) return;
    if (def.explosive) {
      this.onBarrelIgnited(vx, vy, vz);
      return;
    }
    this.fires.set(key, {
      x: vx,
      y: vy,
      z: vz,
      life: 4.5 + Math.random() * 4.0,
      spreadTimer: 1.2 + Math.random() * 1.4,
      smokeTimer: 0.08 + Math.random() * 0.12,
    });
  }

  public update(dt: number): void {
    this.elapsed += dt;
    this.updateDebris(dt);
    this.updatePuffs(dt);
    this.updateFlashLights(dt);
    this.updateFires(dt);

    // Gentle sunlit dust drift
    this.dustPoints.position.y = Math.sin(this.elapsed * 0.35) * 0.28;
    this.dustPoints.position.x = Math.cos(this.elapsed * 0.2) * 0.36;
  }

  private updateDebris(dt: number): void {
    const gravity = -21.0;
    let active = 0;
    let dirty = false;

    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (!d.active) continue;

      d.age += dt;
      if (d.age >= d.life) {
        d.active = false;
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(i, this.dummy.matrix);
        dirty = true;
        continue;
      }

      active++;
      if (!d.settled) {
        d.vel.y += gravity * dt;
        const nx = d.pos.x + d.vel.x * dt;
        const ny = d.pos.y + d.vel.y * dt;
        const nz = d.pos.z + d.vel.z * dt;

        const vx = Math.floor(nx / VOXEL_SIZE);
        const vy = Math.floor((ny - VOXEL_SIZE * 0.32) / VOXEL_SIZE);
        const vz = Math.floor(nz / VOXEL_SIZE);

        if (this.world.isSolid(vx, vy, vz)) {
          if (d.vel.y < -0.5) {
            d.vel.y *= -0.32;
            d.vel.x *= 0.62;
            d.vel.z *= 0.62;
            d.angVel.multiplyScalar(0.55);
          } else {
            d.vel.y = 0;
            d.vel.x *= 0.8;
            d.vel.z *= 0.8;
            d.angVel.multiplyScalar(0.6);
          }
          d.pos.set(nx, Math.max(d.pos.y, (vy + 1) * VOXEL_SIZE + VOXEL_SIZE * 0.32), nz);
          if (d.vel.lengthSq() < 0.08) {
            d.settled = true;
          }
        } else {
          d.pos.set(nx, ny, nz);
        }

        d.rot.x += d.angVel.x * dt;
        d.rot.y += d.angVel.y * dt;
        d.rot.z += d.angVel.z * dt;
        dirty = true;
      } else if (d.age > d.life - 1.2) {
        dirty = true;
      }

      if (!d.settled || d.age > d.life - 1.2) {
        const fade = d.age > d.life - 1.2 ? Math.max(0, (d.life - d.age) / 1.2) : 1;
        const sc = d.scale * fade;
        this.dummy.position.copy(d.pos);
        this.dummy.rotation.copy(d.rot);
        this.dummy.scale.set(sc, sc, sc);
        this.dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(i, this.dummy.matrix);
      }
    }

    this.activeDebrisCount = active;
    if (dirty) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private updatePuffs(dt: number): void {
    for (let i = 0; i < MAX_PUFFS; i++) {
      const p = this.puffs[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }

      const t = p.age / p.life;
      if (p.mode === 'spark') {
        p.vel.y -= 10.5 * dt;
      } else if (p.mode === 'smoke' || p.mode === 'fireball') {
        p.vel.multiplyScalar(Math.pow(0.42, dt));
        p.vel.y += 0.5 * dt;
      }

      p.sprite.position.addScaledVector(p.vel, dt);
      p.mat.rotation += p.rotSpeed * dt;
      const s = p.startScale + (p.endScale - p.startScale) * (1 - Math.pow(1 - t, 2));
      p.sprite.scale.set(s, s, 1);

      if (p.mode === 'fireball') {
        if (t < 0.35) {
          p.mat.color.copy(FIRE_COLOR_HOT).lerp(FIRE_COLOR_MID, t / 0.35);
        } else {
          p.mat.color.copy(FIRE_COLOR_MID).lerp(FIRE_COLOR_SOOT, (t - 0.35) / 0.65);
        }
        p.mat.opacity = p.baseOpacity * (1 - t * t);
      } else if (p.mode === 'flash') {
        p.mat.opacity = p.baseOpacity * Math.pow(1 - t, 2.2);
      } else {
        p.mat.opacity = p.baseOpacity * (1 - t * t);
      }
    }
  }

  private updateFlashLights(dt: number): void {
    for (const slot of this.flashLights) {
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.duration) {
        slot.active = false;
        slot.light.intensity = 0;
        slot.light.position.set(0, -100, 0);
        continue;
      }
      const t = slot.age / slot.duration;
      slot.light.intensity = slot.maxIntensity * (1 - t) * (1 - t);
    }
  }

  private updateFires(dt: number): void {
    if (this.fires.size === 0) {
      this.fireLight.intensity = 0;
      return;
    }

    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    let count = 0;

    for (const [key, fire] of this.fires) {
      const mat = this.world.get(fire.x, fire.y, fire.z);
      if (mat === MaterialId.Air) {
        this.fires.delete(key);
        continue;
      }

      fire.life -= dt;
      fire.spreadTimer -= dt;
      fire.smokeTimer -= dt;

      const wx = (fire.x + 0.5) * VOXEL_SIZE;
      const wy = (fire.y + 0.5) * VOXEL_SIZE;
      const wz = (fire.z + 0.5) * VOXEL_SIZE;
      sumX += wx;
      sumY += wy;
      sumZ += wz;
      count++;

      if (fire.smokeTimer <= 0) {
        fire.smokeTimer = 0.22 + Math.random() * 0.25;
        this.world.addScorch(fire.x, fire.y, fire.z, 22);
        this.spawnSparks(wx, wy + 0.1, wz, 1, Math.random() > 0.4 ? 0xff7b1c : 0xffd269);
        if (Math.random() < 0.65) {
          this.spawnSmoke(wx, wy + 0.2, wz, 1, 0.78, 0.2, 1.5);
        }
      }

      if (fire.spreadTimer <= 0) {
        fire.spreadTimer = 1.4 + Math.random() * 1.4;
        const off = FIRE_SPREAD_OFFSETS[Math.floor(Math.random() * FIRE_SPREAD_OFFSETS.length)];
        this.igniteVoxel(fire.x + off[0], fire.y + off[1], fire.z + off[2]);
      }

      if (fire.life <= 0) {
        this.world.set(fire.x, fire.y, fire.z, MaterialId.Air);
        this.onFireBurned(fire.x, fire.y, fire.z, mat);
        this.fires.delete(key);
      }
    }

    if (count > 0) {
      this.fireLight.position.set(sumX / count, sumY / count + 0.6, sumZ / count);
      const flicker = 0.78 + Math.sin(this.elapsed * 22) * 0.14 + Math.random() * 0.16;
      this.fireLight.intensity = Math.min(20, 6 + count * 0.9) * flicker;
    } else {
      this.fireLight.intensity = 0;
    }
  }

  public clear(): void {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris[i].active = false;
      this.debrisMesh.setMatrixAt(i, zero);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffs[i].active = false;
      this.puffs[i].sprite.visible = false;
    }
    for (const slot of this.flashLights) {
      slot.active = false;
      slot.light.intensity = 0;
    }
    this.fires.clear();
    this.fireLight.intensity = 0;
    this.activeDebrisCount = 0;
  }

  public dispose(): void {
    this.debrisMesh.geometry.dispose();
    (this.debrisMesh.material as THREE.Material).dispose();
    for (const p of this.puffs) p.mat.dispose();
    this.dustPoints.geometry.dispose();
    (this.dustPoints.material as THREE.Material).dispose();
    this.smokeTex.dispose();
    this.glowTex.dispose();
    this.bokehTex.dispose();
  }

  public get debrisCount(): number {
    return this.activeDebrisCount;
  }

  public get fireCount(): number {
    return this.fires.size;
  }
}
