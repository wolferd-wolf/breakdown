import * as THREE from 'three';
import { ToolId, VOXEL_SIZE } from '../core/types';
import { VoxelWorld } from '../voxel/VoxelWorld';
import { EffectsSystem } from './EffectsSystem';
import { SoundEngine } from '../core/audio';
import { getMaterial } from '../core/materials';

export interface ThrownProjectile {
  mesh: THREE.Group;
  vel: THREE.Vector3;
  kind: 'pipe' | 'c4';
  fuse: number;
  stuck: boolean;
  blinkTimer: number;
  ledMat: THREE.MeshBasicMaterial;
}

export interface CarveRequest {
  wx: number;
  wy: number;
  wz: number;
  radiusVox: number;
  power: number;
  scorchRadius: number;
  isExplosion: boolean;
}

export interface ToolCallbacks {
  onCarveBatch: (requests: ReadonlyArray<CarveRequest>) => void;
  onShake: (amount: number) => void;
  onFlash: (opacity: number) => void;
  onVoxelsChanged: () => void;
}

/**
 * First-person voxel tool viewmodels & firing logic matching Teardown's iconic kit:
 *  0: Sledgehammer (multi-part voxel hammer with rubber grip & brass collar)
 *  1: Shotgun (batched 7-pellet spread punching jagged breaches in 1 rebuild!)
 *  2: Pipe Bomb (axis-aware bouncing fuse bomb with blinking LED)
 *  3: C4 Charge (remote sticky explosive detonated with RMB click / Q)
 *  4: Blowtorch (cuts steel & wood while igniting spreading voxel fires!)
 *  5: Plank Builder (click point A -> point B to bridge gaps & reach upper floors)
 */
export class ToolSystem {
  public activeTool: ToolId = ToolId.Sledge;
  public ammo: number[] = [Infinity, 24, 6, 5, 100, 14];
  public unlimitedAmmo = false;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly world: VoxelWorld;
  private readonly effects: EffectsSystem;
  private readonly audio: SoundEngine;
  private readonly cb: ToolCallbacks;

  private readonly viewRoot = new THREE.Group();
  private readonly toolModels: THREE.Group[] = [];
  private readonly projectiles: ThrownProjectile[] = [];
  private readonly projGroup = new THREE.Group();
  private readonly muzzleLight: THREE.PointLight;
  private readonly plankPreviewLine: THREE.Line;
  private plankAnchor: THREE.Vector3 | null = null;

  // Shared projectile assets (prevents GPU leaks on throw/detonate/reset)
  private readonly pipeGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.34, 8);
  private readonly pipeMat = new THREE.MeshStandardMaterial({ color: 0x626b73, roughness: 0.45, metalness: 0.65 });
  private readonly c4Geo = new THREE.BoxGeometry(0.28, 0.14, 0.22);
  private readonly c4Mat = new THREE.MeshStandardMaterial({ color: 0x5c6648, roughness: 0.85 });
  private readonly ledGeo = new THREE.BoxGeometry(0.07, 0.07, 0.07);

  private swingAnim = 0;
  private recoilAnim = 0;
  private cooldown = 0;
  private torchActive = false;
  private torchTick = 0;
  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    world: VoxelWorld,
    effects: EffectsSystem,
    audio: SoundEngine,
    cb: ToolCallbacks
  ) {
    this.scene = scene;
    this.camera = camera;
    this.world = world;
    this.effects = effects;
    this.audio = audio;
    this.cb = cb;

    this.viewRoot.position.set(0.32, -0.28, -0.5);
    this.camera.add(this.viewRoot);

    this.toolModels.push(this.buildSledgeModel());
    this.toolModels.push(this.buildShotgunModel());
    this.toolModels.push(this.buildPipeBombModel());
    this.toolModels.push(this.buildC4Model());
    this.toolModels.push(this.buildTorchModel());
    this.toolModels.push(this.buildPlankModel());
    for (const m of this.toolModels) {
      m.visible = false;
      this.viewRoot.add(m);
    }
    this.toolModels[0].visible = true;

    this.muzzleLight = new THREE.PointLight(0xffb454, 0, 14, 1.8);
    this.muzzleLight.position.set(0.18, -0.08, -0.78);
    this.camera.add(this.muzzleLight);

    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf7b932, transparent: true, opacity: 0.9 });
    this.plankPreviewLine = new THREE.Line(lineGeo, lineMat);
    this.plankPreviewLine.visible = false;
    this.scene.add(this.plankPreviewLine);
    this.scene.add(this.projGroup);
  }

  public setVisible(visible: boolean): void {
    this.viewRoot.visible = visible;
    if (!visible) {
      this.torchActive = false;
      this.audio.updateTorch(false);
    }
  }

  public reset(unlimited: boolean): void {
    this.unlimitedAmmo = unlimited;
    this.ammo = unlimited
      ? [Infinity, 999, 99, 99, 999, 99]
      : [Infinity, 24, 6, 5, 100, 14];
    this.plankAnchor = null;
    this.plankPreviewLine.visible = false;
    this.torchActive = false;
    this.cooldown = 0;
    this.swingAnim = 0;
    this.recoilAnim = 0;
    this.muzzleLight.intensity = 0;
    this.audio.updateTorch(false);
    for (const p of this.projectiles) {
      this.projGroup.remove(p.mesh);
      p.ledMat.dispose();
    }
    this.projectiles.length = 0;
  }

  public selectTool(tool: ToolId): void {
    if (tool === this.activeTool) return;
    this.activeTool = tool;
    this.torchActive = false;
    this.audio.updateTorch(false);
    this.plankAnchor = null;
    this.plankPreviewLine.visible = false;
    this.toolModels.forEach((m, i) => {
      m.visible = i === tool;
    });
  }

  public setTorchHeld(held: boolean): void {
    this.torchActive = held && this.activeTool === ToolId.Blowtorch;
    if (!this.torchActive) this.audio.updateTorch(false);
  }

  public hasPlankAnchor(): boolean {
    return this.plankAnchor !== null;
  }

  public getArmedC4Count(): number {
    let c = 0;
    for (const p of this.projectiles) if (p.kind === 'c4') c++;
    return c;
  }

  public primaryAction(): void {
    if (this.cooldown > 0) return;

    const origin = new THREE.Vector3();
    const dir = new THREE.Vector3();
    this.camera.getWorldPosition(origin);
    this.camera.getWorldDirection(dir).normalize();

    switch (this.activeTool) {
      case ToolId.Sledge:
        this.useSledge(origin, dir);
        break;
      case ToolId.Shotgun:
        this.useShotgun(origin, dir);
        break;
      case ToolId.PipeBomb:
        this.throwExplosive(origin, dir, 'pipe');
        break;
      case ToolId.C4:
        this.throwExplosive(origin, dir, 'c4');
        break;
      case ToolId.Blowtorch:
        this.torchActive = true;
        break;
      case ToolId.Plank:
        this.usePlank(origin, dir);
        break;
    }
  }

  public secondaryAction(): void {
    if (this.activeTool === ToolId.Plank && this.plankAnchor) {
      this.plankAnchor = null;
      this.plankPreviewLine.visible = false;
      return;
    }
    this.detonateAllC4();
  }

  public detonateAllC4(): void {
    let detonated = false;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (p.kind === 'c4') {
        const pos = p.mesh.position.clone();
        this.projGroup.remove(p.mesh);
        p.ledMat.dispose();
        this.projectiles.splice(i, 1);
        this.detonateAt(pos.x, pos.y, pos.z, 1.35);
        detonated = true;
      }
    }
    if (detonated) {
      this.audio.playC4Beep(true);
    }
  }

  public detonateAt(x: number, y: number, z: number, powerScale = 1.0): void {
    const radiusVox = 5.4 * powerScale;
    const scorchVox = radiusVox + 3.4;
    this.effects.spawnExplosion(x, y, z, powerScale);
    this.audio.playExplosion(powerScale);
    this.cb.onShake(0.85 * powerScale);
    this.cb.onFlash(Math.min(0.42, 0.25 * powerScale));
    this.cb.onCarveBatch([
      {
        wx: x,
        wy: y,
        wz: z,
        radiusVox,
        power: 8.6 * powerScale,
        scorchRadius: scorchVox,
        isExplosion: true,
      },
    ]);
  }

  private useSledge(origin: THREE.Vector3, dir: THREE.Vector3): void {
    this.cooldown = 0.34;
    this.swingAnim = 1.0;
    this.audio.playSledgeSwing();

    const hit = this.world.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, 3.6);
    if (!hit) return;

    const matDef = getMaterial(hit.mat);
    this.audio.playMaterialImpact(matDef.soundGroup, 1.0);
    this.cb.onShake(0.22);
    this.effects.spawnSparks(
      hit.pointX,
      hit.pointY,
      hit.pointZ,
      matDef.soundGroup === 'metal' ? 12 : 6,
      matDef.soundGroup === 'glass' ? 0xcbeeff : 0xffcc70
    );
    this.cb.onCarveBatch([
      {
        wx: hit.pointX,
        wy: hit.pointY,
        wz: hit.pointZ,
        radiusVox: 2.35,
        power: 5.2,
        scorchRadius: 0,
        isExplosion: false,
      },
    ]);
  }

  private useShotgun(origin: THREE.Vector3, dir: THREE.Vector3): void {
    if (!this.unlimitedAmmo && this.ammo[ToolId.Shotgun] <= 0) return;
    if (!this.unlimitedAmmo) this.ammo[ToolId.Shotgun]--;

    this.cooldown = 0.42;
    this.recoilAnim = 1.0;
    this.muzzleLight.intensity = 16;
    this.muzzleLight.color.setHex(0xffc96b);
    this.audio.playShotgun();
    this.cb.onShake(0.32);

    const muzzleWorld = origin.clone().addScaledVector(dir, 0.9);
    this.effects.spawnSmoke(muzzleWorld.x, muzzleWorld.y - 0.1, muzzleWorld.z, 2, 0.5, 0.72, 0.9);
    this.effects.spawnSparks(muzzleWorld.x, muzzleWorld.y - 0.08, muzzleWorld.z, 5, 0xffd27a);

    // Batch all 7 pellets into ONE carveBatch -> single BFS collapse & chunk rebuild!
    const requests: CarveRequest[] = [];
    let soundGroup: 'wood' | 'stone' | 'metal' | 'glass' | 'soft' = 'wood';
    for (let i = 0; i < 7; i++) {
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 0.09,
        (Math.random() - 0.5) * 0.09,
        (Math.random() - 0.5) * 0.09
      );
      const pDir = dir.clone().add(spread).normalize();
      const hit = this.world.raycast(origin.x, origin.y, origin.z, pDir.x, pDir.y, pDir.z, 28);
      if (hit) {
        if (requests.length === 0) {
          soundGroup = getMaterial(hit.mat).soundGroup;
        }
        this.effects.spawnSparks(hit.pointX, hit.pointY, hit.pointZ, 2, 0xffd078);
        requests.push({
          wx: hit.pointX,
          wy: hit.pointY,
          wz: hit.pointZ,
          radiusVox: 1.5,
          power: 5.0,
          scorchRadius: 2.65,
          isExplosion: false,
        });
      }
    }
    if (requests.length > 0) {
      this.audio.playMaterialImpact(soundGroup, 0.72);
      this.cb.onCarveBatch(requests);
    }
  }

  private throwExplosive(origin: THREE.Vector3, dir: THREE.Vector3, kind: 'pipe' | 'c4'): void {
    const toolIdx = kind === 'pipe' ? ToolId.PipeBomb : ToolId.C4;
    if (!this.unlimitedAmmo && this.ammo[toolIdx] <= 0) return;
    if (!this.unlimitedAmmo) this.ammo[toolIdx]--;

    this.cooldown = 0.45;
    this.recoilAnim = 0.55;
    this.audio.playC4Beep(false);

    const mesh = new THREE.Group();
    const body = new THREE.Mesh(
      kind === 'pipe' ? this.pipeGeo : this.c4Geo,
      kind === 'pipe' ? this.pipeMat : this.c4Mat
    );
    mesh.add(body);

    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff3b2c });
    const led = new THREE.Mesh(this.ledGeo, ledMat);
    led.position.set(0, 0.12, 0);
    mesh.add(led);

    mesh.position.copy(origin).addScaledVector(dir, 0.65);
    this.projGroup.add(mesh);

    const vel = dir.clone().multiplyScalar(kind === 'pipe' ? 14.5 : 11.0);
    vel.y += kind === 'pipe' ? 3.2 : 1.8;

    this.projectiles.push({
      mesh,
      vel,
      kind,
      fuse: kind === 'pipe' ? 2.4 : 9999,
      stuck: false,
      blinkTimer: 0.35,
      ledMat,
    });
  }

  private usePlank(origin: THREE.Vector3, dir: THREE.Vector3): void {
    const hit = this.world.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, 10.5);
    if (!hit) return;

    const pt = new THREE.Vector3(hit.pointX, hit.pointY, hit.pointZ);
    if (!this.plankAnchor) {
      this.plankAnchor = pt;
      this.cooldown = 0.18;
      this.audio.playMaterialImpact('wood', 0.5);
      return;
    }

    if (!this.unlimitedAmmo && this.ammo[ToolId.Plank] <= 0) {
      this.plankAnchor = null;
      this.plankPreviewLine.visible = false;
      return;
    }

    const placed = this.world.placePlank(
      this.plankAnchor.x,
      this.plankAnchor.y,
      this.plankAnchor.z,
      pt.x,
      pt.y,
      pt.z
    );
    if (placed > 0) {
      if (!this.unlimitedAmmo) this.ammo[ToolId.Plank]--;
      this.audio.playPlankPlace();
      this.cb.onVoxelsChanged();
      this.recoilAnim = 0.35;
    }
    this.plankAnchor = null;
    this.plankPreviewLine.visible = false;
    this.cooldown = 0.2;
  }

  public update(dt: number, isPlaying: boolean): void {
    this.elapsed += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.swingAnim = Math.max(0, this.swingAnim - dt * 4.2);
    this.recoilAnim = Math.max(0, this.recoilAnim - dt * 5.0);
    this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 95);

    const swayX = Math.sin(this.elapsed * 2.2) * 0.008;
    const swayY = Math.cos(this.elapsed * 4.4) * 0.006;
    const swingRot = Math.sin(this.swingAnim * Math.PI) * -1.15;
    const recoilZ = Math.sin(this.recoilAnim * Math.PI) * 0.16;
    this.viewRoot.position.set(
      0.32 + swayX,
      -0.28 + swayY - this.swingAnim * 0.06,
      -0.5 + recoilZ
    );
    this.viewRoot.rotation.set(swingRot + this.recoilAnim * 0.22, 0, this.swingAnim * 0.35);

    if (isPlaying && this.torchActive && this.activeTool === ToolId.Blowtorch) {
      if (this.unlimitedAmmo || this.ammo[ToolId.Blowtorch] > 0) {
        this.audio.updateTorch(true);
        this.muzzleLight.color.setHex(0x6bd4ff);
        this.muzzleLight.intensity = 7 + Math.random() * 2.5;
        this.torchTick -= dt;
        if (this.torchTick <= 0) {
          this.torchTick = 0.08;
          if (!this.unlimitedAmmo) {
            this.ammo[ToolId.Blowtorch] = Math.max(0, this.ammo[ToolId.Blowtorch] - 1);
          }
          const origin = new THREE.Vector3();
          const dir = new THREE.Vector3();
          this.camera.getWorldPosition(origin);
          this.camera.getWorldDirection(dir).normalize();
          const hit = this.world.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, 3.8);
          if (hit) {
            this.effects.spawnSparks(hit.pointX, hit.pointY, hit.pointZ, 5, 0x99e0ff);
            this.effects.spawnSmoke(hit.pointX, hit.pointY, hit.pointZ, 1, 0.45, 0.45, 1.3);
            this.effects.igniteVoxel(hit.x, hit.y, hit.z);
            this.world.addScorch(hit.x, hit.y, hit.z, 55);
            this.cb.onCarveBatch([
              {
                wx: hit.pointX,
                wy: hit.pointY,
                wz: hit.pointZ,
                radiusVox: 1.25,
                power: 9.2,
                scorchRadius: 1.6,
                isExplosion: false,
              },
            ]);
          }
        }
      } else {
        this.torchActive = false;
        this.audio.updateTorch(false);
      }
    }

    if (isPlaying && this.activeTool === ToolId.Plank && this.plankAnchor) {
      const origin = new THREE.Vector3();
      const dir = new THREE.Vector3();
      this.camera.getWorldPosition(origin);
      this.camera.getWorldDirection(dir).normalize();
      const hit = this.world.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, 10.5);
      const end = hit
        ? new THREE.Vector3(hit.pointX, hit.pointY, hit.pointZ)
        : origin.clone().addScaledVector(dir, 5);
      const posAttr = this.plankPreviewLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      posAttr.setXYZ(0, this.plankAnchor.x, this.plankAnchor.y, this.plankAnchor.z);
      posAttr.setXYZ(1, end.x, end.y, end.z);
      posAttr.needsUpdate = true;
      this.plankPreviewLine.visible = true;
    } else {
      this.plankPreviewLine.visible = false;
    }

    // Update projectiles with axis-separated normal bounce
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.blinkTimer -= dt;
      if (p.blinkTimer <= 0) {
        const fast = p.kind === 'pipe' && p.fuse < 1.0;
        p.blinkTimer = fast ? 0.14 : 0.45;
        p.ledMat.color.setHex(p.ledMat.color.getHex() === 0xff3b2c ? 0x3a0f0a : 0xff3b2c);
        if (p.kind === 'pipe') this.audio.playC4Beep(fast);
      }

      if (!p.stuck) {
        p.vel.y -= 18.5 * dt;
        const pos = p.mesh.position;
        const nx = pos.x + p.vel.x * dt;
        const ny = pos.y + p.vel.y * dt;
        const nz = pos.z + p.vel.z * dt;

        const hitX = this.world.isSolid(Math.floor(nx / VOXEL_SIZE), Math.floor(pos.y / VOXEL_SIZE), Math.floor(pos.z / VOXEL_SIZE));
        const hitY = this.world.isSolid(Math.floor(pos.x / VOXEL_SIZE), Math.floor(ny / VOXEL_SIZE), Math.floor(pos.z / VOXEL_SIZE));
        const hitZ = this.world.isSolid(Math.floor(pos.x / VOXEL_SIZE), Math.floor(pos.y / VOXEL_SIZE), Math.floor(nz / VOXEL_SIZE));

        if (hitX || hitY || hitZ) {
          if (p.kind === 'c4') {
            p.stuck = true;
            p.vel.set(0, 0, 0);
          } else {
            if (hitX) p.vel.x *= -0.42;
            else pos.x = nx;
            if (hitY) {
              p.vel.y *= -0.34;
              p.vel.x *= 0.68;
              p.vel.z *= 0.68;
            } else pos.y = ny;
            if (hitZ) p.vel.z *= -0.42;
            else pos.z = nz;
            if (p.vel.lengthSq() < 0.25) p.stuck = true;
          }
        } else {
          pos.set(nx, ny, nz);
          p.mesh.rotation.x += 5.5 * dt;
          p.mesh.rotation.z += 3.8 * dt;
        }
      }

      if (p.kind === 'pipe') {
        p.fuse -= dt;
        if (p.fuse <= 0) {
          const pos = p.mesh.position.clone();
          this.projGroup.remove(p.mesh);
          p.ledMat.dispose();
          this.projectiles.splice(i, 1);
          this.detonateAt(pos.x, pos.y, pos.z, 1.18);
        }
      }
    }
  }

  private buildSledgeModel(): THREE.Group {
    const g = new THREE.Group();
    const woodMat = new THREE.MeshStandardMaterial({ color: 0xb67f45, roughness: 0.85 });
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.94 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x4b555f, roughness: 0.34, metalness: 0.85 });
    const amberMat = new THREE.MeshStandardMaterial({ color: 0xe3a42b, roughness: 0.45, metalness: 0.25 });

    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.56, 0.042), woodMat);
    handle.position.set(0, 0.05, 0);
    g.add(handle);

    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.16, 0.048), gripMat);
    grip.position.set(0, -0.14, 0);
    g.add(grip);

    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.04, 0.062), steelMat);
    collar.position.set(0, 0.25, 0);
    g.add(collar);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.13, 0.23), steelMat);
    head.position.set(0, 0.32, 0);
    g.add(head);

    // Chamfered strike caps
    const capF = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.115, 0.025), steelMat);
    capF.position.set(0, 0.32, -0.12);
    g.add(capF);
    const capB = capF.clone();
    capB.position.z = 0.12;
    g.add(capB);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.146, 0.028, 0.08), amberMat);
    stripe.position.set(0, 0.32, 0);
    g.add(stripe);

    g.scale.setScalar(0.72);
    g.position.set(0.06, -0.05, 0.02);
    g.rotation.set(0.28, -0.38, -0.32);
    return g;
  }

  private buildShotgunModel(): THREE.Group {
    const g = new THREE.Group();
    const walnut = new THREE.MeshStandardMaterial({ color: 0x6e4526, roughness: 0.78 });
    const gunmetal = new THREE.MeshStandardMaterial({ color: 0x353d45, roughness: 0.34, metalness: 0.85 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0x9aa4ad, roughness: 0.22, metalness: 0.9 });

    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.095, 0.34), walnut);
    stock.position.set(0, -0.02, 0.14);
    g.add(stock);

    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.096, 0.24), gunmetal);
    receiver.position.set(0, 0.022, -0.06);
    g.add(receiver);

    const port = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.03, 0.08), chrome);
    port.position.set(0, 0.03, -0.08);
    g.add(port);

    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.052, 0.48), gunmetal);
    barrel.position.set(0, 0.045, -0.35);
    g.add(barrel);

    const magTube = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.042, 0.38), gunmetal);
    magTube.position.set(0, 0.002, -0.31);
    g.add(magTube);

    const bead = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.018, 0.014), chrome);
    bead.position.set(0, 0.076, -0.57);
    g.add(bead);

    const pump = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.058, 0.16), walnut);
    pump.position.set(0, -0.01, -0.29);
    g.add(pump);

    return g;
  }

  private buildPipeBombModel(): THREE.Group {
    const g = new THREE.Group();
    const tube = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, 0.26, 8),
      new THREE.MeshStandardMaterial({ color: 0x5c6670, roughness: 0.42, metalness: 0.72 })
    );
    tube.rotation.z = 0.28;
    g.add(tube);
    const tape = new THREE.Mesh(
      new THREE.CylinderGeometry(0.059, 0.059, 0.05, 8),
      new THREE.MeshStandardMaterial({ color: 0xb63a2e, roughness: 0.6 })
    );
    tape.rotation.z = 0.28;
    g.add(tape);
    return g;
  }

  private buildC4Model(): THREE.Group {
    const g = new THREE.Group();
    const pack = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.1, 0.14),
      new THREE.MeshStandardMaterial({ color: 0x5d6647, roughness: 0.85 })
    );
    g.add(pack);
    const led = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.04, 0.04),
      new THREE.MeshBasicMaterial({ color: 0xff3b2c })
    );
    led.position.set(0.04, 0.06, 0);
    g.add(led);
    return g;
  }

  private buildTorchModel(): THREE.Group {
    const g = new THREE.Group();
    const tank = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 0.26, 8),
      new THREE.MeshStandardMaterial({ color: 0xc23c2a, roughness: 0.42, metalness: 0.45 })
    );
    tank.position.set(0, -0.06, 0);
    g.add(tank);
    const nozzle = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.03, 0.2),
      new THREE.MeshStandardMaterial({ color: 0xb8964d, roughness: 0.3, metalness: 0.88 })
    );
    nozzle.position.set(0, 0.08, -0.08);
    g.add(nozzle);
    return g;
  }

  private buildPlankModel(): THREE.Group {
    const g = new THREE.Group();
    const wood = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.035, 0.48),
      new THREE.MeshStandardMaterial({ color: 0xcba168, roughness: 0.84 })
    );
    wood.rotation.y = 0.24;
    g.add(wood);
    return g;
  }

  public dispose(): void {
    this.reset(this.unlimitedAmmo);
    for (const model of this.toolModels) {
      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry.dispose();
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else {
            mesh.material.dispose();
          }
        }
      });
    }
    this.pipeGeo.dispose();
    this.pipeMat.dispose();
    this.c4Geo.dispose();
    this.c4Mat.dispose();
    this.ledGeo.dispose();
    this.plankPreviewLine.geometry.dispose();
    (this.plankPreviewLine.material as THREE.Material).dispose();
  }
}
