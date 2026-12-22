import * as THREE from 'three';
import { MaterialId, VOXEL_SIZE } from '../core/types';
import { type DetachedIsland, VoxelWorld } from './VoxelWorld';
import { buildIslandGeometry } from './VoxelMesher';

export interface IslandBody {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  halfSize: THREE.Vector3;
  voxels: DetachedIsland['voxels'];
  age: number;
  settled: boolean;
}

/**
 * Manages structurally disconnected voxel clusters detached during destruction.
 * Computes rotated vertical half-extents (so tilted beams rest flush on asphalt
 * instead of clipping), derives realistic torque from blast offset, wakes settled
 * bodies when voxels break beneath them, and re-places carried TargetGold voxels
 * cleanly if a watchtower carrying a target collapses!
 */
export class DynamicBodyManager {
  private readonly bodies: IslandBody[] = [];
  private readonly group = new THREE.Group();
  private readonly material: THREE.Material;
  private readonly world: VoxelWorld;
  private readonly onShatter: (body: IslandBody) => void;
  private readonly bbox = new THREE.Box3();

  constructor(
    scene: THREE.Scene,
    world: VoxelWorld,
    material: THREE.Material,
    onShatter: (body: IslandBody) => void
  ) {
    this.world = world;
    this.material = material;
    this.onShatter = onShatter;
    scene.add(this.group);
  }

  public spawnIsland(
    island: DetachedIsland,
    impulseOrigin?: THREE.Vector3,
    impulseStrength = 4.5
  ): void {
    const geo = buildIslandGeometry(
      island.voxels,
      island.centerX,
      island.centerY,
      island.centerZ
    );
    if (!geo) return;

    geo.computeBoundingBox();
    const halfSize = new THREE.Vector3(VOXEL_SIZE * 0.5, VOXEL_SIZE * 0.5, VOXEL_SIZE * 0.5);
    if (geo.boundingBox) {
      this.bbox.copy(geo.boundingBox);
      this.bbox.getSize(halfSize).multiplyScalar(0.5);
      halfSize.max(new THREE.Vector3(VOXEL_SIZE * 0.4, VOXEL_SIZE * 0.4, VOXEL_SIZE * 0.4));
    }

    const mesh = new THREE.Mesh(geo, this.material);
    mesh.position.set(island.centerX, island.centerY, island.centerZ);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    const vel = new THREE.Vector3(
      (Math.random() - 0.5) * 0.9,
      0.2 + Math.random() * 0.6,
      (Math.random() - 0.5) * 0.9
    );
    const angVel = new THREE.Vector3();

    if (impulseOrigin) {
      const lever = mesh.position.clone().sub(impulseOrigin);
      const dist = Math.max(0.5, lever.length());
      const pushDir = lever.clone().normalize();
      const massFactor = Math.max(0.28, Math.min(1.0, 38 / Math.max(1, island.voxels.length)));
      vel.addScaledVector(pushDir, (impulseStrength * massFactor) / Math.sqrt(dist));

      // Derive torque from lever arm cross push direction so structures tip realistically!
      const torque = new THREE.Vector3().crossVectors(
        new THREE.Vector3(0, 1, 0),
        pushDir
      );
      angVel.copy(torque).multiplyScalar((1.6 + Math.random() * 1.1) * massFactor);
    } else {
      angVel.set(
        (Math.random() - 0.5) * 1.8,
        (Math.random() - 0.5) * 1.0,
        (Math.random() - 0.5) * 1.8
      );
    }

    this.bodies.push({
      mesh,
      vel,
      angVel,
      halfSize,
      voxels: island.voxels,
      age: 0,
      settled: false,
    });

    if (this.bodies.length > 24) {
      const oldest = this.bodies.shift()!;
      if (oldest.voxels.some((v) => v.mat === MaterialId.TargetGold)) {
        this.onShatter(oldest);
      }
      this.group.remove(oldest.mesh);
      oldest.mesh.geometry.dispose();
    }
  }

  /** Wake settled bodies near a blast/carve so removing a floor drops resting slabs! */
  public wakeNear(wx: number, wy: number, wz: number, radiusMeters: number): void {
    const rSq = radiusMeters * radiusMeters;
    for (const b of this.bodies) {
      if (!b.settled) continue;
      const dx = b.mesh.position.x - wx;
      const dy = b.mesh.position.y - wy;
      const dz = b.mesh.position.z - wz;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        b.settled = false;
      }
    }
  }

  private getRotatedHalfHeight(mesh: THREE.Mesh, hs: THREE.Vector3): number {
    mesh.updateMatrix();
    const e = mesh.matrix.elements;
    // Project local half-extents onto world Y axis using row 1 of rotation matrix
    return Math.abs(e[1]) * hs.x + Math.abs(e[5]) * hs.y + Math.abs(e[9]) * hs.z;
  }

  private sampleFootHit(
    posX: number,
    posY: number,
    posZ: number,
    hs: THREE.Vector3,
    rotHalfY: number
  ): number | null {
    const checkY = Math.floor((posY - rotHalfY) / VOXEL_SIZE);
    const sx = Math.max(0, hs.x * 0.55);
    const sz = Math.max(0, hs.z * 0.55);
    const points: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [-sx, -sz],
      [sx, -sz],
      [-sx, sz],
      [sx, sz],
    ];
    for (const [ox, oz] of points) {
      if (
        this.world.isSolid(
          Math.floor((posX + ox) / VOXEL_SIZE),
          checkY,
          Math.floor((posZ + oz) / VOXEL_SIZE)
        )
      ) {
        return checkY;
      }
    }
    return null;
  }

  public update(dt: number): void {
    const gravity = -19.5;

    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const b = this.bodies[i];
      b.age += dt;
      if (b.age > 18) {
        if (b.voxels.some((v) => v.mat === MaterialId.TargetGold)) {
          this.onShatter(b);
        }
        this.group.remove(b.mesh);
        b.mesh.geometry.dispose();
        this.bodies.splice(i, 1);
        continue;
      }
      if (b.settled) continue;

      b.vel.y += gravity * dt;
      const nextX = b.mesh.position.x + b.vel.x * dt;
      const nextY = b.mesh.position.y + b.vel.y * dt;
      const nextZ = b.mesh.position.z + b.vel.z * dt;

      const rotHalfY = this.getRotatedHalfHeight(b.mesh, b.halfSize);
      const hitY = this.sampleFootHit(nextX, nextY, nextZ, b.halfSize, rotHalfY);

      if (hitY !== null && b.vel.y < 0) {
        const impactSpeed = Math.abs(b.vel.y);
        if (impactSpeed > 8.2 || (b.voxels.length > 180 && impactSpeed > 5.4)) {
          this.onShatter(b);
          this.group.remove(b.mesh);
          b.mesh.geometry.dispose();
          this.bodies.splice(i, 1);
          continue;
        }
        b.mesh.position.y = (hitY + 1) * VOXEL_SIZE + rotHalfY;
        b.vel.y *= -0.22;
        b.vel.x *= 0.6;
        b.vel.z *= 0.6;
        b.angVel.multiplyScalar(0.38);
        // Gently level rotation near ground so planks/slabs rest flush without sinking
        b.mesh.rotation.x *= 0.85;
        b.mesh.rotation.z *= 0.85;
        if (b.vel.lengthSq() < 0.08 && b.angVel.lengthSq() < 0.08) {
          b.settled = true;
        }
      } else {
        if (
          this.world.isSolid(
            Math.floor(nextX / VOXEL_SIZE),
            Math.floor(b.mesh.position.y / VOXEL_SIZE),
            Math.floor(b.mesh.position.z / VOXEL_SIZE)
          )
        ) {
          b.vel.x *= -0.35;
        } else {
          b.mesh.position.x = nextX;
        }
        if (
          this.world.isSolid(
            Math.floor(b.mesh.position.x / VOXEL_SIZE),
            Math.floor(b.mesh.position.y / VOXEL_SIZE),
            Math.floor(nextZ / VOXEL_SIZE)
          )
        ) {
          b.vel.z *= -0.35;
        } else {
          b.mesh.position.z = nextZ;
        }
        b.mesh.position.y = nextY;
      }

      b.mesh.rotation.x += b.angVel.x * dt;
      b.mesh.rotation.y += b.angVel.y * dt;
      b.mesh.rotation.z += b.angVel.z * dt;
    }
  }

  public clear(): void {
    for (const b of this.bodies) {
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
    }
    this.bodies.length = 0;
  }

  public get count(): number {
    return this.bodies.length;
  }
}
