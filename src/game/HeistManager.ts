import * as THREE from 'three';
import {
  MaterialId,
  VOXEL_SIZE,
  type GameMode,
  type HeistPhase,
  type ScreenWaypoint,
  type TargetInfo,
} from '../core/types';
import { VoxelWorld } from '../voxel/VoxelWorld';
import { SoundEngine } from '../core/audio';

const ALARM_DURATION = 60.0;

/**
 * Manages the iconic Teardown heist loop:
 *  - PLAN phase: break walls, lay planks, rig C4, scout routes (no timer!)
 *  - ALARM phase: grabbing the first target triggers a 60s countdown + siren
 *  - ESCAPE: once all targets are secured, reach the yellow pier boat to finish!
 */
export class HeistManager {
  public mode: GameMode = 'menu';
  public phase: HeistPhase = 'plan';
  public timeLeft = ALARM_DURATION;
  public damageCost = 0;
  public voxelsBroken = 0;
  public targets: TargetInfo[] = [];
  public escapePos = { x: 0, y: 0, z: 0, radius: 3.8 };

  private readonly world: VoxelWorld;
  private readonly audio: SoundEngine;
  private readonly markerGroup = new THREE.Group();
  private readonly escapeBeacon: THREE.Mesh;
  private readonly targetHalos: THREE.Mesh[] = [];
  private elapsed = 0;

  constructor(scene: THREE.Scene, world: VoxelWorld, audio: SoundEngine) {
    this.world = world;
    this.audio = audio;

    // Subtle floating extraction ring over escape boat pier
    const ringGeo = new THREE.RingGeometry(1.4, 1.75, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x3ed99c,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.escapeBeacon = new THREE.Mesh(ringGeo, ringMat);
    this.markerGroup.add(this.escapeBeacon);
    scene.add(this.markerGroup);
  }

  public setup(
    mode: GameMode,
    targets: TargetInfo[],
    escapePos: { x: number; y: number; z: number; radius: number }
  ): void {
    this.mode = mode;
    this.phase = 'plan';
    this.timeLeft = ALARM_DURATION;
    this.damageCost = 0;
    this.voxelsBroken = 0;
    this.targets = targets.map((t) => ({ ...t, secured: false }));
    this.escapePos = { ...escapePos };

    for (const h of this.targetHalos) {
      this.markerGroup.remove(h);
      h.geometry.dispose();
      (h.material as THREE.MeshBasicMaterial).dispose();
    }
    this.targetHalos.length = 0;

    for (const t of this.targets) {
      const geo = new THREE.RingGeometry(0.62, 0.85, 20);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf7b932,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const halo = new THREE.Mesh(geo, mat);
      halo.position.set(t.x, t.y - 0.36, t.z);
      this.markerGroup.add(halo);
      this.targetHalos.push(halo);
    }

    this.escapeBeacon.position.set(escapePos.x, escapePos.y + 0.08, escapePos.z);
    this.markerGroup.visible = mode === 'heist';
  }

  public addDamage(cost: number, count: number): void {
    this.damageCost += cost;
    this.voxelsBroken += count;
  }

  public getTargetsSecured(): number {
    let count = 0;
    for (const t of this.targets) if (t.secured) count++;
    return count;
  }

  public getNearbyTarget(playerPos: THREE.Vector3): TargetInfo | null {
    if (this.mode !== 'heist') return null;
    for (const t of this.targets) {
      if (t.secured) continue;
      const dist = Math.hypot(t.x - playerPos.x, t.y - playerPos.y, t.z - playerPos.z);
      if (dist <= 3.1) return t;
    }
    return null;
  }

  public relocateTarget(
    oldX: number,
    oldY: number,
    oldZ: number,
    newWorldX: number,
    newWorldY: number,
    newWorldZ: number
  ): { id: string; x: number; y: number; z: number } | null {
    let best: TargetInfo | null = null;
    let bestDist = Infinity;
    for (const t of this.targets) {
      if (t.secured) continue;
      const d = Math.hypot(t.x - oldX, t.y - oldY, t.z - oldZ);
      if (d < bestDist && d < 6.0) {
        bestDist = d;
        best = t;
      }
    }
    if (!best) return null;
    const vx = Math.floor(newWorldX / VOXEL_SIZE);
    const vz = Math.floor(newWorldZ / VOXEL_SIZE);
    // Walk downward to rest cleanly on solid ground/rubble instead of hovering
    let vy = Math.max(9, Math.floor(newWorldY / VOXEL_SIZE));
    while (vy > 2 && !this.world.isSolid(vx, vy - 1, vz)) {
      vy--;
    }
    this.world.fillBox(vx - 1, vy, vz - 1, vx + 1, vy + 2, vz + 1, MaterialId.TargetGold);
    this.world.set(vx, vy + 3, vz, MaterialId.AlarmRed);
    best.x = (vx + 0.5) * VOXEL_SIZE;
    best.y = (vy + 1.5) * VOXEL_SIZE;
    best.z = (vz + 0.5) * VOXEL_SIZE;
    best.voxelBounds = {
      minX: vx - 1,
      minY: vy,
      minZ: vz - 1,
      maxX: vx + 1,
      maxY: vy + 3,
      maxZ: vz + 1,
    };
    const idx = this.targets.indexOf(best);
    if (this.targetHalos[idx]) {
      this.targetHalos[idx].position.set(best.x, best.y - 0.36, best.z);
    }
    return {
      id: best.id,
      x: best.x,
      y: (vy + 3.2) * VOXEL_SIZE,
      z: best.z,
    };
  }

  public interact(playerPos: THREE.Vector3): string | null {
    if (this.mode !== 'heist' || this.phase === 'escaped' || this.phase === 'failed') return null;
    const t = this.getNearbyTarget(playerPos);
    if (!t) return null;

    t.secured = true;
    const b = t.voxelBounds;
    this.world.fillBox(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, MaterialId.Air);
    this.audio.playTargetPickup();

    if (this.phase === 'plan') {
      this.phase = 'alarm';
    }
    return t.id;
  }

  public update(dt: number, playerPos: THREE.Vector3): void {
    this.elapsed += dt;
    this.markerGroup.visible = this.mode === 'heist';

    if (this.mode === 'heist') {
      // Animate subtle rotating pulse on target & extraction beacons
      this.targets.forEach((t, i) => {
        const halo = this.targetHalos[i];
        if (!halo) return;
        halo.visible = !t.secured;
        const s = 0.92 + Math.sin(this.elapsed * 4.5 + i) * 0.12;
        halo.scale.set(s, s, 1);
      });

      const allSecured = this.getTargetsSecured() === this.targets.length && this.targets.length > 0;
      const escapeScale = allSecured ? 1.0 + Math.sin(this.elapsed * 6) * 0.16 : 0.85;
      this.escapeBeacon.scale.set(escapeScale, escapeScale, 1);
      (this.escapeBeacon.material as THREE.MeshBasicMaterial).opacity = allSecured ? 0.9 : 0.3;

      if (this.phase === 'alarm') {
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        this.audio.updateAlarmSiren(true, dt);
        if (this.timeLeft <= 0) {
          this.phase = 'failed';
          this.audio.updateAlarmSiren(false, dt);
        }
      } else {
        this.audio.updateAlarmSiren(false, dt);
      }

      if (allSecured && (this.phase === 'alarm' || this.phase === 'plan')) {
        const dist = Math.hypot(
          playerPos.x - this.escapePos.x,
          playerPos.z - this.escapePos.z
        );
        if (dist <= this.escapePos.radius) {
          this.phase = 'escaped';
          this.audio.updateAlarmSiren(false, dt);
          this.audio.playVictory();
        }
      }
    } else {
      this.audio.updateAlarmSiren(false, dt);
    }
  }

  public projectWaypoints(camera: THREE.PerspectiveCamera, playerPos: THREE.Vector3): ScreenWaypoint[] {
    if (this.mode !== 'heist' || this.phase === 'escaped' || this.phase === 'failed') {
      return [];
    }
    const list: ScreenWaypoint[] = [];
    const proj = new THREE.Vector3();

    const addMarker = (
      id: string,
      label: string,
      wx: number,
      wy: number,
      wz: number,
      kind: 'target' | 'escape'
    ): void => {
      proj.set(wx, wy + 1.0, wz);
      const dist = Math.hypot(wx - playerPos.x, wy - playerPos.y, wz - playerPos.z);
      proj.project(camera);
      const inFront = proj.z < 1;
      let sx = (proj.x + 1) * 0.5;
      let sy = (1 - proj.y) * 0.5;
      if (!inFront) {
        sx = 1 - sx;
        sy = 0.88;
      }
      sx = THREE.MathUtils.clamp(sx, 0.06, 0.94);
      sy = THREE.MathUtils.clamp(sy, 0.12, 0.84);
      list.push({
        id,
        label,
        distanceMeters: Math.round(dist),
        screenX: sx,
        screenY: sy,
        inFront,
        kind,
      });
    };

    for (const t of this.targets) {
      if (!t.secured) {
        addMarker(t.id, t.label, t.x, t.y, t.z, 'target');
      }
    }

    const allSecured = this.getTargetsSecured() === this.targets.length && this.targets.length > 0;
    if (allSecured) {
      addMarker('escape', 'ESCAPE BOAT', this.escapePos.x, this.escapePos.y, this.escapePos.z, 'escape');
    }

    return list;
  }

  public computeGrade(): string {
    if (this.phase === 'failed') return 'F';
    if (this.timeLeft >= 30) return 'S';
    if (this.timeLeft >= 18) return 'A';
    if (this.timeLeft >= 8) return 'B';
    return 'C';
  }

  public dispose(): void {
    for (const h of this.targetHalos) {
      this.markerGroup.remove(h);
      h.geometry.dispose();
      (h.material as THREE.MeshBasicMaterial).dispose();
    }
    this.targetHalos.length = 0;
    this.escapeBeacon.geometry.dispose();
    (this.escapeBeacon.material as THREE.Material).dispose();
    this.markerGroup.parent?.remove(this.markerGroup);
  }
}
