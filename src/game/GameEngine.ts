import * as THREE from 'three';
import {
  CHUNKS_X,
  CHUNKS_Y,
  CHUNKS_Z,
  MaterialId,
  ToolId,
  VOXEL_SIZE,
  WORLD_X,
  WORLD_Z,
  type GameMode,
  type HudSnapshot,
  type LightingMood,
} from '../core/types';
import { getMaterial } from '../core/materials';
import { createVoxelFaceTexture } from '../core/textures';
import { SoundEngine } from '../core/audio';
import { type BrokenVoxel, VoxelWorld } from '../voxel/VoxelWorld';
import { type ChunkMaterials, VoxelChunk } from '../voxel/VoxelChunk';
import { DynamicBodyManager } from '../voxel/DynamicBody';
import { buildLockelleMarina, type BuiltWorldData } from '../voxel/WorldBuilder';
import { LightingRig } from './LightingRig';
import { EffectsSystem } from './EffectsSystem';
import { PlayerController } from './PlayerController';
import { type CarveRequest, ToolSystem } from './ToolSystem';
import { HeistManager } from './HeistManager';

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onFlash: (opacity: number) => void;
}

/**
 * Main game orchestrator tying together PBR voxel chunk rendering, physics,
 * destruction effects, IBL sky lighting, tools, heist loop, and procedural audio.
 */
export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly cb: EngineCallbacks;

  private readonly audio = new SoundEngine();
  private readonly world = new VoxelWorld();
  private readonly chunksGroup = new THREE.Group();
  private readonly chunks: VoxelChunk[] = [];
  private readonly voxelTex: THREE.CanvasTexture;
  private readonly chunkMaterials: ChunkMaterials;
  private readonly lighting: LightingRig;
  private readonly effects: EffectsSystem;
  private readonly dynamicBodies: DynamicBodyManager;
  private readonly player: PlayerController;
  private readonly tools: ToolSystem;
  private readonly heist: HeistManager;

  private builtWorld: BuiltWorldData | null = null;
  private rafId: number | null = null;
  private lastTime = 0;
  private menuOrbitAngle = 0.58;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private hudTimer = 0;
  private mouseDownPrimary = false;
  private rightDownPos: { x: number; y: number } | null = null;
  private pendingChainBlasts: Array<{ x: number; y: number; z: number; delay: number }> = [];
  private isDisposed = false;

  private readonly onResizeBound: () => void;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;

  constructor(canvas: HTMLCanvasElement, cb: EngineCallbacks) {
    this.canvas = canvas;
    this.cb = cb;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      70,
      window.innerWidth / window.innerHeight,
      0.12,
      360
    );
    this.scene.add(this.camera);

    // 3 PBR opaque buckets + translucent reflective glass + emissive glow
    this.voxelTex = createVoxelFaceTexture();
    const matteMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.voxelTex,
      roughness: 0.9,
      metalness: 0.02,
    });
    const glossMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.voxelTex,
      roughness: 0.36,
      metalness: 0.28,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.voxelTex,
      roughness: 0.42,
      metalness: 0.72,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      color: 0xaad4e6,
      transparent: true,
      opacity: 0.48,
      roughness: 0.08,
      metalness: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const emissiveMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
    });

    this.chunkMaterials = {
      matte: matteMat,
      gloss: glossMat,
      metal: metalMat,
      glass: glassMat,
      emissive: emissiveMat,
    };

    this.scene.add(this.chunksGroup);
    for (let cy = 0; cy < CHUNKS_Y; cy++) {
      for (let cz = 0; cz < CHUNKS_Z; cz++) {
        for (let cx = 0; cx < CHUNKS_X; cx++) {
          this.chunks.push(new VoxelChunk(this.chunksGroup, this.chunkMaterials, cx, cy, cz));
        }
      }
    }

    this.lighting = new LightingRig(this.scene, this.renderer);
    this.effects = new EffectsSystem(
      this.scene,
      this.world,
      (vx, vy, vz, mat) => {
        const def = getMaterial(mat);
        this.heist.addDamage(def.value, 1);
        this.effects.spawnSmoke(
          (vx + 0.5) * VOXEL_SIZE,
          (vy + 0.5) * VOXEL_SIZE,
          (vz + 0.5) * VOXEL_SIZE,
          2,
          0.75,
          0.18,
          1.4
        );
      },
      (vx, vy, vz) => {
        this.queueBarrelExplosion(vx, vy, vz, 0.25);
      }
    );

    this.dynamicBodies = new DynamicBodyManager(
      this.scene,
      this.world,
      matteMat,
      (body) => {
        const gold = body.voxels.find((v) => v.mat === MaterialId.TargetGold);
        if (gold) {
          const moved = this.heist.relocateTarget(
            (gold.x + 0.5) * VOXEL_SIZE,
            (gold.y + 0.5) * VOXEL_SIZE,
            (gold.z + 0.5) * VOXEL_SIZE,
            body.mesh.position.x,
            body.mesh.position.y,
            body.mesh.position.z
          );
          if (moved) {
            this.lighting.moveTargetLamp(moved.id, moved.x, moved.y, moved.z);
          }
          this.rebuildDirtyChunks();
        }
        this.effects.spawnVoxelDebris(body.voxels, body.mesh.position, 5.4, 80);
        this.effects.spawnSmoke(
          body.mesh.position.x,
          body.mesh.position.y,
          body.mesh.position.z,
          5,
          1.2,
          0.5,
          1.1
        );
        this.audio.playMaterialImpact('wood', 0.9);
        this.player.addShake(0.24);
      }
    );

    this.player = new PlayerController(this.camera, canvas, this.world, this.audio);
    this.tools = new ToolSystem(
      this.scene,
      this.camera,
      this.world,
      this.effects,
      this.audio,
      {
        onCarveBatch: (requests) => this.handleCarveBatch(requests),
        onShake: (amt) => this.player.addShake(amt),
        onFlash: (op) => this.cb.onFlash(op),
        onVoxelsChanged: () => this.rebuildDirtyChunks(),
      }
    );
    this.heist = new HeistManager(this.scene, this.world, this.audio);

    this.rebuildWorld('menu');

    this.onResizeBound = () => this.handleResize();
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onMouseDownBound = (e) => this.handleMouseDown(e);
    this.onMouseUpBound = (e) => this.handleMouseUp(e);
    this.onContextMenuBound = (e) => e.preventDefault();

    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    canvas.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    canvas.addEventListener('contextmenu', this.onContextMenuBound);

    this.lastTime = performance.now();
    this.loop(this.lastTime);
  }

  private touchMode = false;

  public setTouchMode(active: boolean): void {
    this.touchMode = active;
    if (active && this.player.isPointerLocked()) {
      document.exitPointerLock?.();
    } else if (!active) {
      this.player.clearTouchInputs();
    }
  }

  public setTouchMove(x: number, y: number): void {
    this.player.setTouchMove(x, y);
  }

  public addTouchLook(dx: number, dy: number): void {
    this.player.addTouchLook(dx, dy);
  }

  public setTouchSprint(active: boolean): void {
    this.player.setTouchSprint(active);
  }

  public setTouchCrouch(active: boolean): void {
    this.player.setTouchCrouch(active);
  }

  public setTouchJump(active: boolean): void {
    this.player.setTouchJump(active);
  }

  public triggerPrimaryDown(): void {
    if (this.heist.mode === 'menu') return;
    if (this.heist.phase === 'escaped' || this.heist.phase === 'failed') return;
    this.audio.unlock();
    this.mouseDownPrimary = true;
    this.tools.primaryAction();
  }

  public triggerPrimaryUp(): void {
    this.mouseDownPrimary = false;
    this.tools.setTorchHeld(false);
  }

  public triggerGrab(): void {
    if (this.heist.mode === 'menu') return;
    this.audio.unlock();
    const securedId = this.heist.interact(this.player.position);
    if (securedId) {
      this.lighting.removeTargetLamp(securedId);
      this.rebuildDirtyChunks();
      this.emitHud();
    }
  }

  public triggerDetonateC4(): void {
    this.audio.unlock();
    this.tools.detonateAllC4();
  }

  public triggerCancelPlank(): void {
    this.tools.secondaryAction();
  }

  public startGame(mode: 'heist' | 'sandbox'): void {
    this.audio.unlock();
    this.rebuildWorld(mode);
    this.player.setEnabled(true);
    this.tools.setVisible(true);
    if (!this.touchMode) {
      this.player.requestPointerLock();
    }
    this.emitHud();
  }

  public returnToMenu(): void {
    this.heist.mode = 'menu';
    this.player.setEnabled(false);
    this.tools.setVisible(false);
    this.audio.updateAlarmSiren(false, 0);
    this.emitHud();
  }

  public resetLevel(): void {
    if (this.heist.mode === 'menu') return;
    const mode = this.heist.mode;
    this.rebuildWorld(mode);
    this.player.setEnabled(true);
    this.tools.setVisible(true);
    this.emitHud();
  }

  public selectTool(tool: ToolId): void {
    this.audio.unlock();
    this.tools.selectTool(tool);
    this.emitHud();
  }

  public setMood(mood: LightingMood): void {
    this.lighting.setMood(mood);
    const glassMat = this.chunkMaterials.glass as THREE.MeshStandardMaterial;
    glassMat.color.setHex(this.lighting.getGlassTint());
    if (mood === 'night') {
      glassMat.emissive.setHex(0x8c561e);
      glassMat.emissiveIntensity = 0.42;
      glassMat.opacity = 0.68;
    } else if (mood === 'dawn') {
      glassMat.emissive.setHex(0x473016);
      glassMat.emissiveIntensity = 0.14;
      glassMat.opacity = 0.52;
    } else {
      glassMat.emissive.setHex(0x000000);
      glassMat.emissiveIntensity = 0;
      glassMat.opacity = 0.48;
    }
    this.emitHud();
  }

  public cycleMood(): void {
    const order: LightingMood[] = ['golden', 'dawn', 'night'];
    const next = order[(order.indexOf(this.lighting.getMood()) + 1) % order.length];
    this.setMood(next);
  }

  public getDebugState(): Record<string, unknown> {
    const px = this.player.position.x;
    const py = this.player.position.y;
    const pz = this.player.position.z;

    const eye = this.player.getEyePosition();
    const look = this.player.getLookDirection();
    const hit = this.world.raycast(eye.x, eye.y, eye.z, look.x, look.y, look.z, 60);

    const nearby = this.heist.getNearbyTarget(this.player.position);
    const esc = this.heist.escapePos;
    const escapeDist = Math.hypot(esc.x - px, esc.y - py, esc.z - pz);

    return {
      mode: this.heist.mode,
      phase: this.heist.phase,
      mood: this.lighting.getMood(),
      playerPos: {
        x: Number(px.toFixed(2)),
        y: Number(py.toFixed(2)),
        z: Number(pz.toFixed(2)),
      },
      velocity: {
        x: Number(this.player.velocity.x.toFixed(2)),
        y: Number(this.player.velocity.y.toFixed(2)),
        z: Number(this.player.velocity.z.toFixed(2)),
      },
      grounded: this.player.isGrounded(),
      crouching: this.player.isCrouching(),
      pointerLocked: this.player.isPointerLocked(),
      yaw: Number(this.player.yaw.toFixed(3)),
      pitch: Number(this.player.pitch.toFixed(3)),
      timeLeft: Number(this.heist.timeLeft.toFixed(2)),
      targets: this.heist.targets.map((t) => ({
        label: t.label,
        x: Number(t.x.toFixed(2)),
        y: Number(t.y.toFixed(2)),
        z: Number(t.z.toFixed(2)),
        secured: t.secured,
        dist: Number(Math.hypot(t.x - px, t.y - py, t.z - pz).toFixed(2)),
      })),
      nearbyTarget: nearby ? nearby.label : null,
      escapePos: {
        x: Number(esc.x.toFixed(2)),
        y: Number(esc.y.toFixed(2)),
        z: Number(esc.z.toFixed(2)),
      },
      escapeDist: Number(escapeDist.toFixed(2)),
      activeTool: this.tools.activeTool,
      ammo: [...this.tools.ammo],
      armedC4: this.tools.getArmedC4Count(),
      hasPlankAnchor: this.tools.hasPlankAnchor(),
      pendingBlasts: this.pendingChainBlasts.length,
      aimHit: hit
        ? {
            distance: Number(hit.distance.toFixed(2)),
            x: hit.x,
            y: hit.y,
            z: hit.z,
            mat: hit.mat,
          }
        : null,
      damageCost: this.heist.damageCost,
      voxelsBroken: this.heist.voxelsBroken,
      targetsSecured: this.heist.getTargetsSecured(),
      debrisCount: this.effects.debrisCount,
      dynamicBodies: this.dynamicBodies.count,
      fires: this.effects.fireCount,
      fps: this.currentFps,
    };
  }

  public triggerDemoBlast(): void {
    this.audio.unlock();
    this.tools.detonateAt(54 * VOXEL_SIZE, 11 * VOXEL_SIZE, 66 * VOXEL_SIZE, 1.35);
    this.tools.detonateAt(96 * VOXEL_SIZE, 11 * VOXEL_SIZE, 48 * VOXEL_SIZE, 1.15);
  }

  private rebuildWorld(mode: GameMode): void {
    this.pendingChainBlasts.length = 0;
    this.effects.clear();
    this.dynamicBodies.clear();

    this.builtWorld = buildLockelleMarina(this.world);
    this.lighting.setLamps(this.builtWorld.lamps);
    this.heist.setup(mode, this.builtWorld.targets, this.builtWorld.escapePos);
    this.tools.reset(mode === 'sandbox');
    this.tools.selectTool(ToolId.Sledge);

    this.rebuildDirtyChunks(true);

    this.player.spawn(
      this.builtWorld.spawnPos.x,
      this.builtWorld.spawnPos.y,
      this.builtWorld.spawnPos.z,
      this.builtWorld.spawnPos.yaw,
      -0.02
    );
    this.player.setEnabled(mode !== 'menu');
    this.tools.setVisible(mode !== 'menu');
  }

  private rebuildDirtyChunks(all = false): void {
    if (all) this.world.markAllDirty();
    const dirty = this.world.consumeDirtyChunks();
    for (const c of dirty) {
      const idx = c.cx + c.cz * CHUNKS_X + c.cy * CHUNKS_X * CHUNKS_Z;
      this.chunks[idx]?.rebuild(this.world);
    }
  }

  private handleCarveBatch(requests: ReadonlyArray<CarveRequest>): void {
    const allBroken: BrokenVoxel[] = [];
    let anyExplosion = false;
    let firstOrigin = new THREE.Vector3();

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      if (i === 0) firstOrigin.set(req.wx, req.wy, req.wz);
      if (req.isExplosion) anyExplosion = true;

      const { broken, triggeredBarrels } = this.world.carveSphere(
        req.wx / VOXEL_SIZE,
        req.wy / VOXEL_SIZE,
        req.wz / VOXEL_SIZE,
        req.radiusVox,
        req.power,
        req.scorchRadius
      );

      if (broken.length > 0) {
        let cost = 0;
        for (const v of broken) {
          cost += getMaterial(v.mat).value;
          allBroken.push(v);
        }
        this.heist.addDamage(cost, broken.length);

        const origin = new THREE.Vector3(req.wx, req.wy, req.wz);
        this.effects.spawnVoxelDebris(
          broken,
          origin,
          req.isExplosion ? 11.5 : 4.6,
          req.isExplosion ? 140 : 24
        );

        if (req.isExplosion) {
          const sampleStep = Math.max(1, Math.floor(broken.length / 8));
          for (let j = 0; j < broken.length; j += sampleStep) {
            const b = broken[j];
            if (Math.random() < 0.35) {
              this.effects.igniteVoxel(b.x + 1, b.y, b.z);
              this.effects.igniteVoxel(b.x, b.y + 1, b.z);
            }
          }
        }
      }

      for (const b of triggeredBarrels) {
        this.queueBarrelExplosion(b.x, b.y, b.z, 0.14 + Math.random() * 0.18);
      }
    }

    if (allBroken.length > 0) {
      // Wake resting detached slabs near the blast/hit so breaking floors drops them!
      this.dynamicBodies.wakeNear(firstOrigin.x, firstOrigin.y, firstOrigin.z, anyExplosion ? 6.0 : 3.2);
      const detached = this.world.detectDetachedIslands(allBroken, 1400);
      for (const island of detached) {
        this.dynamicBodies.spawnIsland(island, firstOrigin, anyExplosion ? 6.5 : 2.2);
        this.heist.addDamage(island.voxels.length * 14, island.voxels.length);
      }
      this.rebuildDirtyChunks();
    }
  }

  private queueBarrelExplosion(vx: number, vy: number, vz: number, delay: number): void {
    const wx = (vx + 0.5) * VOXEL_SIZE;
    const wy = (vy + 0.5) * VOXEL_SIZE;
    const wz = (vz + 0.5) * VOXEL_SIZE;
    this.pendingChainBlasts.push({ x: wx, y: wy, z: wz, delay });
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.heist.mode === 'menu') {
      if (e.code === 'Enter') {
        this.startGame('heist');
      }
      return;
    }

    if (e.code === 'Digit1') this.selectTool(ToolId.Sledge);
    else if (e.code === 'Digit2') this.selectTool(ToolId.Shotgun);
    else if (e.code === 'Digit3') this.selectTool(ToolId.PipeBomb);
    else if (e.code === 'Digit4') this.selectTool(ToolId.C4);
    else if (e.code === 'Digit5') this.selectTool(ToolId.Blowtorch);
    else if (e.code === 'Digit6') this.selectTool(ToolId.Plank);
    else if (e.code === 'KeyE') {
      this.audio.unlock();
      const securedId = this.heist.interact(this.player.position);
      if (securedId) {
        this.lighting.removeTargetLamp(securedId);
        this.rebuildDirtyChunks();
        this.emitHud();
      }
    } else if (e.code === 'KeyR') {
      this.resetLevel();
    } else if (e.code === 'KeyL') {
      this.cycleMood();
    } else if (e.code === 'KeyM') {
      this.returnToMenu();
    } else if (e.code === 'KeyQ') {
      this.audio.unlock();
      this.tools.detonateAllC4();
    }
  }

  private handleMouseDown(e: MouseEvent): void {
    if (this.heist.mode === 'menu') return;
    if (this.heist.phase === 'escaped' || this.heist.phase === 'failed') return;
    this.audio.unlock();

    if (e.button === 0) {
      if (!this.touchMode && !this.player.isPointerLocked()) {
        this.player.requestPointerLock();
      }
      this.mouseDownPrimary = true;
      this.tools.primaryAction();
    } else if (e.button === 2) {
      // Only trigger secondary action on short click (not drag-look when unlocked!)
      if (this.player.isPointerLocked()) {
        this.tools.secondaryAction();
      } else {
        this.rightDownPos = { x: e.clientX, y: e.clientY };
      }
    }
  }

  private handleMouseUp(e: MouseEvent): void {
    if (e.button === 0) {
      this.mouseDownPrimary = false;
      this.tools.setTorchHeld(false);
    } else if (e.button === 2 && this.rightDownPos) {
      const dist = Math.hypot(
        e.clientX - this.rightDownPos.x,
        e.clientY - this.rightDownPos.y
      );
      this.rightDownPos = null;
      if (dist < 6 && this.heist.mode !== 'menu') {
        this.tools.secondaryAction();
      }
    }
  }

  private handleResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private loop(now: number): void {
    if (this.isDisposed) return;
    this.rafId = requestAnimationFrame((t) => this.loop(t));

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.4) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    for (let i = this.pendingChainBlasts.length - 1; i >= 0; i--) {
      const cb = this.pendingChainBlasts[i];
      cb.delay -= dt;
      if (cb.delay <= 0) {
        this.pendingChainBlasts.splice(i, 1);
        this.tools.detonateAt(cb.x, cb.y, cb.z, 1.38);
      }
    }

    if (this.heist.mode === 'menu') {
      this.updateMenuOrbitCamera(dt);
    } else {
      const isPlaying = this.heist.phase !== 'escaped' && this.heist.phase !== 'failed';
      this.player.update(dt);
      if (isPlaying && this.mouseDownPrimary && this.tools.activeTool === ToolId.Blowtorch) {
        this.tools.setTorchHeld(true);
      }
      this.tools.update(dt, isPlaying);
      this.heist.update(dt, this.player.position);
    }

    this.dynamicBodies.update(dt);
    this.effects.update(dt);
    this.lighting.update(dt, this.heist.mode === 'heist' && this.heist.phase === 'alarm');

    this.rebuildDirtyChunks();
    this.renderer.render(this.scene, this.camera);

    this.hudTimer += dt;
    if (this.hudTimer >= 0.08) {
      this.hudTimer = 0;
      this.emitHud();
    }
  }

  private updateMenuOrbitCamera(dt: number): void {
    this.menuOrbitAngle += dt * 0.085;
    const centerX = WORLD_X * VOXEL_SIZE * 0.5;
    const centerZ = WORLD_Z * VOXEL_SIZE * 0.48;
    const radius = 26;
    const angle = 0.52 + Math.sin(this.menuOrbitAngle) * 0.52;
    const camX = centerX + Math.sin(angle) * radius;
    const camZ = centerZ + Math.cos(angle) * (radius + 6);
    const camY = 12.2 + Math.sin(this.menuOrbitAngle * 0.7) * 1.4;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(centerX, 4.5, centerZ - 4);
  }

  private emitHud(): void {
    const nearby = this.heist.getNearbyTarget(this.player.position);
    this.cb.onHudUpdate({
      mode: this.heist.mode,
      phase: this.heist.phase,
      mood: this.lighting.getMood(),
      timeLeft: this.heist.timeLeft,
      targetsSecured: this.heist.getTargetsSecured(),
      targetsTotal: this.heist.targets.length,
      damageCost: this.heist.damageCost,
      activeTool: this.tools.activeTool,
      ammo: [...this.tools.ammo],
      c4ArmedCount: this.tools.getArmedC4Count(),
      pointerLocked: this.player.isPointerLocked(),
      promptText: nearby ? `SECURE ${nearby.label}` : null,
      plankAnchorActive: this.tools.hasPlankAnchor(),
      fps: this.currentFps,
      voxelsBroken: this.heist.voxelsBroken,
      activeDebris: this.effects.debrisCount,
      activeFires: this.effects.fireCount,
      waypoints: this.heist.projectWaypoints(this.camera, this.player.position),
      grade: this.heist.computeGrade(),
    });
  }

  public dispose(): void {
    this.isDisposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.canvas.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
    this.player.dispose();
    this.tools.dispose();
    this.effects.dispose();
    this.lighting.dispose();
    this.heist.dispose();
    this.audio.dispose();
    this.dynamicBodies.clear();
    for (const c of this.chunks) c.dispose();
    this.chunkMaterials.matte.dispose();
    this.chunkMaterials.gloss.dispose();
    this.chunkMaterials.metal.dispose();
    this.chunkMaterials.glass.dispose();
    this.chunkMaterials.emissive.dispose();
    this.voxelTex.dispose();
    this.renderer.dispose();
  }

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }
}
