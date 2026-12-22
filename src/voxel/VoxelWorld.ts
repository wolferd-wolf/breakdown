import {
  CHUNK_SIZE,
  CHUNKS_X,
  CHUNKS_Y,
  CHUNKS_Z,
  MaterialId,
  VOXEL_SIZE,
  WORLD_X,
  WORLD_Y,
  WORLD_Z,
} from '../core/types';
import { getMaterial, isSolidMaterial, voxelHash } from '../core/materials';

export interface BrokenVoxel {
  x: number;
  y: number;
  z: number;
  mat: MaterialId;
  tint: number;
  scorch: number;
}

export interface RaycastHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  distance: number; // world meters
  mat: MaterialId;
  pointX: number;
  pointY: number;
  pointZ: number;
}

export interface DetachedIsland {
  voxels: BrokenVoxel[];
  centerX: number;
  centerY: number;
  centerZ: number;
}

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Chunked 3D voxel storage backed by flat TypedArrays for fast reads, edits,
 * DDA raycasting, blast carving, scorch marking, and bounded structural island detachment.
 */
export class VoxelWorld {
  public readonly mats: Uint8Array;
  public readonly tints: Uint8Array;
  public readonly scorches: Uint8Array;
  private readonly dirtyChunks: Uint8Array;
  private readonly visitStamps: Int32Array;
  private stampCounter = 0;
  private dirtyCount = 0;
  private readonly chunkCount = CHUNKS_X * CHUNKS_Y * CHUNKS_Z;

  constructor() {
    const total = WORLD_X * WORLD_Y * WORLD_Z;
    this.mats = new Uint8Array(total);
    this.tints = new Uint8Array(total);
    this.scorches = new Uint8Array(total);
    this.dirtyChunks = new Uint8Array(this.chunkCount);
    this.visitStamps = new Int32Array(total);
  }

  public clear(): void {
    this.mats.fill(0);
    this.tints.fill(0);
    this.scorches.fill(0);
    this.visitStamps.fill(0);
    this.stampCounter = 0;
    this.dirtyChunks.fill(1);
    this.dirtyCount = this.chunkCount;
  }

  public inBounds(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < WORLD_X && y < WORLD_Y && z < WORLD_Z;
  }

  private index(x: number, y: number, z: number): number {
    return x + z * WORLD_X + y * WORLD_X * WORLD_Z;
  }

  private chunkIndex(cx: number, cy: number, cz: number): number {
    return cx + cz * CHUNKS_X + cy * CHUNKS_X * CHUNKS_Z;
  }

  public markChunkDirty(cx: number, cy: number, cz: number): void {
    if (cx < 0 || cy < 0 || cz < 0 || cx >= CHUNKS_X || cy >= CHUNKS_Y || cz >= CHUNKS_Z) return;
    const ci = this.chunkIndex(cx, cy, cz);
    if (this.dirtyChunks[ci] === 0) {
      this.dirtyChunks[ci] = 1;
      this.dirtyCount++;
    }
  }

  public markVoxelDirty(x: number, y: number, z: number): void {
    const cx = x >> 4;
    const cy = y >> 4;
    const cz = z >> 4;
    this.markChunkDirty(cx, cy, cz);
    const lx = x & 15;
    const ly = y & 15;
    const lz = z & 15;
    if (lx === 0) this.markChunkDirty(cx - 1, cy, cz);
    if (lx === CHUNK_SIZE - 1) this.markChunkDirty(cx + 1, cy, cz);
    if (ly === 0) this.markChunkDirty(cx, cy - 1, cz);
    if (ly === CHUNK_SIZE - 1) this.markChunkDirty(cx, cy + 1, cz);
    if (lz === 0) this.markChunkDirty(cx, cy, cz - 1);
    if (lz === CHUNK_SIZE - 1) this.markChunkDirty(cx, cy, cz + 1);
  }

  public markAllDirty(): void {
    this.dirtyChunks.fill(1);
    this.dirtyCount = this.chunkCount;
  }

  public consumeDirtyChunks(): Array<{ cx: number; cy: number; cz: number }> {
    if (this.dirtyCount === 0) return [];
    const list: Array<{ cx: number; cy: number; cz: number }> = [];
    for (let cy = 0; cy < CHUNKS_Y; cy++) {
      for (let cz = 0; cz < CHUNKS_Z; cz++) {
        for (let cx = 0; cx < CHUNKS_X; cx++) {
          const ci = this.chunkIndex(cx, cy, cz);
          if (this.dirtyChunks[ci] === 1) {
            this.dirtyChunks[ci] = 0;
            list.push({ cx, cy, cz });
          }
        }
      }
    }
    this.dirtyCount = 0;
    return list;
  }

  public get(x: number, y: number, z: number): MaterialId {
    if (x < 0 || y < 0 || z < 0 || x >= WORLD_X || y >= WORLD_Y || z >= WORLD_Z) {
      return MaterialId.Air;
    }
    return this.mats[this.index(x, y, z)] as MaterialId;
  }

  public getTint(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0;
    return this.tints[this.index(x, y, z)];
  }

  public getScorch(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return 0;
    return this.scorches[this.index(x, y, z)];
  }

  public isSolid(x: number, y: number, z: number): boolean {
    if (x < 0 || y < 0 || z < 0 || x >= WORLD_X || y >= WORLD_Y || z >= WORLD_Z) {
      return false;
    }
    return isSolidMaterial(this.mats[this.index(x, y, z)]);
  }

  public set(x: number, y: number, z: number, mat: MaterialId, customTint?: number): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    if (!this.inBounds(ix, iy, iz)) return;
    const i = this.index(ix, iy, iz);
    this.mats[i] = mat;
    this.tints[i] = customTint !== undefined ? customTint & 255 : voxelHash(ix, iy, iz);
    this.scorches[i] = 0;
    this.markVoxelDirty(ix, iy, iz);
  }

  public fillBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: MaterialId
  ): void {
    const minX = Math.max(0, Math.min(x0, x1));
    const maxX = Math.min(WORLD_X - 1, Math.max(x0, x1));
    const minY = Math.max(0, Math.min(y0, y1));
    const maxY = Math.min(WORLD_Y - 1, Math.max(y0, y1));
    const minZ = Math.max(0, Math.min(z0, z1));
    const maxZ = Math.min(WORLD_Z - 1, Math.max(z0, z1));

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const i = this.index(x, y, z);
          this.mats[i] = mat;
          this.tints[i] = voxelHash(x, y, z);
          this.scorches[i] = 0;
        }
      }
    }
    const cMinX = minX >> 4;
    const cMaxX = maxX >> 4;
    const cMinY = minY >> 4;
    const cMaxY = maxY >> 4;
    const cMinZ = minZ >> 4;
    const cMaxZ = maxZ >> 4;
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      for (let cz = cMinZ; cz <= cMaxZ; cz++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          this.markChunkDirty(cx, cy, cz);
        }
      }
    }
  }

  public addScorch(x: number, y: number, z: number, amount: number): void {
    if (!this.inBounds(x, y, z)) return;
    const i = this.index(x, y, z);
    if (this.mats[i] === MaterialId.Air) return;
    const next = Math.min(255, this.scorches[i] + Math.round(amount));
    if (next !== this.scorches[i]) {
      this.scorches[i] = next;
      this.markVoxelDirty(x, y, z);
    }
  }

  /**
   * Removes voxels within a sphere (in voxel coords) whose hardness <= power / falloff.
   * Also applies authentic Teardown blast scorch marks on surviving adjacent shell voxels.
   */
  public carveSphere(
    cx: number,
    cy: number,
    cz: number,
    radiusVox: number,
    power: number,
    scorchRadius = 0
  ): { broken: BrokenVoxel[]; triggeredBarrels: Array<{ x: number; y: number; z: number }> } {
    const broken: BrokenVoxel[] = [];
    const triggeredBarrels: Array<{ x: number; y: number; z: number }> = [];
    const outerR = Math.max(radiusVox, scorchRadius);
    const minX = Math.max(0, Math.floor(cx - outerR));
    const maxX = Math.min(WORLD_X - 1, Math.ceil(cx + outerR));
    const minY = Math.max(1, Math.floor(cy - outerR)); // protect bedrock y=0
    const maxY = Math.min(WORLD_Y - 1, Math.ceil(cy + outerR));
    const minZ = Math.max(0, Math.floor(cz - outerR));
    const maxZ = Math.min(WORLD_Z - 1, Math.ceil(cz + outerR));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let z = minZ; z <= maxZ; z++) {
        const dz = z - cz;
        for (let x = minX; x <= maxX; x++) {
          const dx = x - cx;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist > outerR) continue;

          const i = this.index(x, y, z);
          const mat = this.mats[i] as MaterialId;
          if (mat === MaterialId.Air || mat === MaterialId.TargetGold) continue;

          const def = getMaterial(mat);
          // Irregular noisy edge makes blast holes & sledge breaks look organic, not spherical cutouts
          const jitter = (voxelHash(x, y, z) / 255 - 0.5) * 0.65;
          const effectivePower = power * (1 - (dist / (radiusVox + 0.001)) * 0.62) + jitter;

          if (dist <= radiusVox && effectivePower >= def.hardness) {
            broken.push({
              x,
              y,
              z,
              mat,
              tint: this.tints[i],
              scorch: this.scorches[i],
            });
            if (def.explosive) {
              triggeredBarrels.push({ x, y, z });
            }
            this.mats[i] = MaterialId.Air;
            this.scorches[i] = 0;
            this.markVoxelDirty(x, y, z);
          } else if (scorchRadius > 0 && dist <= scorchRadius) {
            const scorchAmt = (1 - dist / scorchRadius) * 210;
            if (scorchAmt > 8) {
              const next = Math.min(255, this.scorches[i] + Math.round(scorchAmt));
              if (next !== this.scorches[i]) {
                this.scorches[i] = next;
                this.markVoxelDirty(x, y, z);
              }
            }
          }
        }
      }
    }

    return { broken, triggeredBarrels };
  }

  /**
   * Builds a solid pine wood plank between two world-space points (Teardown's signature plank tool!).
   */
  public placePlank(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number
  ): number {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const distM = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (distM < VOXEL_SIZE * 1.5) return 0;

    // Horizontal perpendicular vector for plank width (~2 voxels wide)
    const horizLen = Math.hypot(dx, dz);
    const px = horizLen > 0.001 ? (-dz / horizLen) * (VOXEL_SIZE * 0.48) : VOXEL_SIZE * 0.48;
    const pz = horizLen > 0.001 ? (dx / horizLen) * (VOXEL_SIZE * 0.48) : 0;

    const steps = Math.ceil(distM / (VOXEL_SIZE * 0.45));
    let placed = 0;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = ax + dx * t;
      const cy = ay + dy * t;
      const cz = az + dz * t;
      for (const side of [-1, 0, 1]) {
        const vx = Math.floor((cx + px * side) / VOXEL_SIZE);
        const vy = Math.floor(cy / VOXEL_SIZE);
        const vz = Math.floor((cz + pz * side) / VOXEL_SIZE);
        if (this.inBounds(vx, vy, vz) && this.get(vx, vy, vz) === MaterialId.Air) {
          this.set(vx, vy, vz, MaterialId.Plank);
          placed++;
        }
      }
    }
    return placed;
  }

  /**
   * Bounded flood-fill structural connectivity check near recently destroyed voxels.
   * Any small/medium voxel cluster no longer connected to the ground (y <= 1) or
   * exceeding the search horizon is detached as a falling dynamic voxel island!
   */
  public detectDetachedIslands(
    seedVoxels: ReadonlyArray<{ x: number; y: number; z: number }>,
    maxIslandVoxels = 1400
  ): DetachedIsland[] {
    const detached: DetachedIsland[] = [];
    if (seedVoxels.length === 0) return detached;

    const seenSeeds = new Set<number>();
    const candidates: Array<[number, number, number]> = [];
    const limitSeeds = Math.min(seedVoxels.length, 56);
    const step = Math.max(1, Math.floor(seedVoxels.length / limitSeeds));

    for (let s = 0; s < seedVoxels.length; s += step) {
      const v = seedVoxels[s];
      for (const [ox, oy, oz] of NEIGHBOR_OFFSETS) {
        const nx = v.x + ox;
        const ny = v.y + oy;
        const nz = v.z + oz;
        if (!this.inBounds(nx, ny, nz) || ny <= 1) continue;
        const idx = this.index(nx, ny, nz);
        if (seenSeeds.has(idx)) continue;
        const mat = this.mats[idx] as MaterialId;
        if (mat === MaterialId.Air || mat === MaterialId.TargetGold) continue;
        seenSeeds.add(idx);
        candidates.push([nx, ny, nz]);
      }
    }

    for (const [sx, sy, sz] of candidates) {
      if (this.get(sx, sy, sz) === MaterialId.Air) continue;

      this.stampCounter++;
      if (this.stampCounter > 0x70000000) {
        this.visitStamps.fill(0);
        this.stampCounter = 1;
      }
      const stamp = this.stampCounter;

      const startIdx = this.index(sx, sy, sz);
      this.visitStamps[startIdx] = stamp;
      const queue: Array<[number, number, number]> = [[sx, sy, sz]];
      let grounded = false;
      let head = 0;

      while (head < queue.length) {
        const [x, y, z] = queue[head++];
        if (y <= 1) {
          grounded = true;
          break;
        }
        if (queue.length > maxIslandVoxels) {
          grounded = true;
          break;
        }
        for (const [ox, oy, oz] of NEIGHBOR_OFFSETS) {
          const nx = x + ox;
          const ny = y + oy;
          const nz = z + oz;
          if (!this.inBounds(nx, ny, nz)) continue;
          const ni = this.index(nx, ny, nz);
          if (this.visitStamps[ni] === stamp) continue;
          const mat = this.mats[ni];
          if (mat === MaterialId.Air) continue;
          // TargetGold rides along inside the collapsing island instead of anchoring it floating!
          this.visitStamps[ni] = stamp;
          queue.push([nx, ny, nz]);
        }
        if (grounded) break;
      }

      if (!grounded && queue.length >= 1) {
        const voxels: BrokenVoxel[] = [];
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (const [x, y, z] of queue) {
          const idx = this.index(x, y, z);
          const mat = this.mats[idx] as MaterialId;
          if (mat === MaterialId.Air) continue;
          voxels.push({
            x,
            y,
            z,
            mat,
            tint: this.tints[idx],
            scorch: this.scorches[idx],
          });
          sumX += x + 0.5;
          sumY += y + 0.5;
          sumZ += z + 0.5;
          this.mats[idx] = MaterialId.Air;
          this.scorches[idx] = 0;
          this.markVoxelDirty(x, y, z);
        }
        if (voxels.length > 0) {
          detached.push({
            voxels,
            centerX: (sumX / voxels.length) * VOXEL_SIZE,
            centerY: (sumY / voxels.length) * VOXEL_SIZE,
            centerZ: (sumZ / voxels.length) * VOXEL_SIZE,
          });
        }
      }
    }

    return detached;
  }

  /**
   * Amanatides & Woo fast 3D DDA raycast in world meters.
   */
  public raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDistMeters: number
  ): RaycastHit | null {
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;

    const rox = ox / VOXEL_SIZE;
    const roy = oy / VOXEL_SIZE;
    const roz = oz / VOXEL_SIZE;
    const maxVoxDist = maxDistMeters / VOXEL_SIZE;

    let x = Math.floor(rox);
    let y = Math.floor(roy);
    let z = Math.floor(roz);

    const stepX = ndx > 0 ? 1 : ndx < 0 ? -1 : 0;
    const stepY = ndy > 0 ? 1 : ndy < 0 ? -1 : 0;
    const stepZ = ndz > 0 ? 1 : ndz < 0 ? -1 : 0;

    const tDeltaX = stepX !== 0 ? Math.abs(1 / ndx) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / ndy) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / ndz) : Infinity;

    let tMaxX = stepX > 0 ? (x + 1 - rox) * tDeltaX : stepX < 0 ? (rox - x) * tDeltaX : Infinity;
    let tMaxY = stepY > 0 ? (y + 1 - roy) * tDeltaY : stepY < 0 ? (roy - y) * tDeltaY : Infinity;
    let tMaxZ = stepZ > 0 ? (z + 1 - roz) * tDeltaZ : stepZ < 0 ? (roz - z) * tDeltaZ : Infinity;

    let t = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;

    const maxSteps = Math.ceil(maxVoxDist * 2.5) + 4;
    for (let step = 0; step < maxSteps; step++) {
      if (this.inBounds(x, y, z)) {
        const mat = this.get(x, y, z);
        if (mat !== MaterialId.Air) {
          const distM = t * VOXEL_SIZE;
          return {
            x,
            y,
            z,
            nx,
            ny,
            nz,
            distance: distM,
            mat,
            pointX: ox + ndx * distM,
            pointY: oy + ndy * distM,
            pointZ: oz + ndz * distM,
          };
        }
      }

      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          t = tMaxX;
          x += stepX;
          tMaxX += tDeltaX;
          nx = -stepX;
          ny = 0;
          nz = 0;
        } else {
          t = tMaxZ;
          z += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0;
          ny = 0;
          nz = -stepZ;
        }
      } else if (tMaxY < tMaxZ) {
        t = tMaxY;
        y += stepY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        t = tMaxZ;
        z += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }

      if (t > maxVoxDist) break;
    }

    return null;
  }

  /** Helper converting voxel coord to world center meters. */
  public voxelToWorldCenter(x: number, y: number, z: number): { x: number; y: number; z: number } {
    return {
      x: (x + 0.5) * VOXEL_SIZE,
      y: (y + 0.5) * VOXEL_SIZE,
      z: (z + 0.5) * VOXEL_SIZE,
    };
  }
}
