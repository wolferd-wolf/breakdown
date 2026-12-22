import * as THREE from 'three';
import { CHUNK_SIZE, MaterialId, VOXEL_SIZE, WORLD_X, WORLD_Z } from '../core/types';
import {
  getMaterial,
  getSurfaceBucket,
  isLightOccluder,
  isOpaqueMaterial,
  sampleVoxelColor,
} from '../core/materials';
import { VoxelWorld } from './VoxelWorld';

interface FaceDef {
  dir: readonly [number, number, number];
  corners: ReadonlyArray<readonly [number, number, number]>;
  aoOffsets: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>;
  shade: number;
}

const FACES: readonly FaceDef[] = [
  {
    dir: [1, 0, 0],
    corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
    aoOffsets: [
      [[1, -1, 0], [1, 0, 1], [1, -1, 1]],
      [[1, -1, 0], [1, 0, -1], [1, -1, -1]],
      [[1, 1, 0], [1, 0, -1], [1, 1, -1]],
      [[1, 1, 0], [1, 0, 1], [1, 1, 1]],
    ],
    shade: 0.92,
  },
  {
    dir: [-1, 0, 0],
    corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    aoOffsets: [
      [[-1, -1, 0], [-1, 0, -1], [-1, -1, -1]],
      [[-1, -1, 0], [-1, 0, 1], [-1, -1, 1]],
      [[-1, 1, 0], [-1, 0, 1], [-1, 1, 1]],
      [[-1, 1, 0], [-1, 0, -1], [-1, 1, -1]],
    ],
    shade: 0.82,
  },
  {
    dir: [0, 1, 0],
    corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
    aoOffsets: [
      [[-1, 1, 0], [0, 1, 1], [-1, 1, 1]],
      [[1, 1, 0], [0, 1, 1], [1, 1, 1]],
      [[1, 1, 0], [0, 1, -1], [1, 1, -1]],
      [[-1, 1, 0], [0, 1, -1], [-1, 1, -1]],
    ],
    shade: 1.0,
  },
  {
    dir: [0, -1, 0],
    corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    aoOffsets: [
      [[-1, -1, 0], [0, -1, -1], [-1, -1, -1]],
      [[1, -1, 0], [0, -1, -1], [1, -1, -1]],
      [[1, -1, 0], [0, -1, 1], [1, -1, 1]],
      [[-1, -1, 0], [0, -1, 1], [-1, -1, 1]],
    ],
    shade: 0.6,
  },
  {
    dir: [0, 0, 1],
    corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    aoOffsets: [
      [[-1, 0, 1], [0, -1, 1], [-1, -1, 1]],
      [[1, 0, 1], [0, -1, 1], [1, -1, 1]],
      [[1, 0, 1], [0, 1, 1], [1, 1, 1]],
      [[-1, 0, 1], [0, 1, 1], [-1, 1, 1]],
    ],
    shade: 0.96,
  },
  {
    dir: [0, 0, -1],
    corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
    aoOffsets: [
      [[1, 0, -1], [0, -1, -1], [1, -1, -1]],
      [[-1, 0, -1], [0, -1, -1], [-1, -1, -1]],
      [[-1, 0, -1], [0, 1, -1], [-1, 1, -1]],
      [[1, 0, -1], [0, 1, -1], [1, 1, -1]],
    ],
    shade: 0.78,
  },
];

const CORNER_UV: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

// Slightly deeper linear-space AO curve for unmistakable tactile Teardown crevices
const AO_CURVE: readonly number[] = [1.0, 0.72, 0.48, 0.28];

function computeAO(side1: number, side2: number, corner: number): number {
  if (side1 && side2) return 3;
  return side1 + side2 + corner;
}

class GeometryBuilder {
  public positions: number[] = [];
  public normals: number[] = [];
  public colors: number[] = [];
  public uvs: number[] = [];
  public indices: number[] = [];

  public addFace(
    wx: number,
    wy: number,
    wz: number,
    face: FaceDef,
    r: number,
    g: number,
    b: number,
    aoLevels: [number, number, number, number],
    skyBoost: number,
    applyShade: boolean
  ): void {
    const baseVertex = this.positions.length / 3;
    const shade = applyShade ? face.shade * skyBoost : 1.0;

    for (let c = 0; c < 4; c++) {
      const corner = face.corners[c];
      this.positions.push(
        (wx + corner[0]) * VOXEL_SIZE,
        (wy + corner[1]) * VOXEL_SIZE,
        (wz + corner[2]) * VOXEL_SIZE
      );
      this.normals.push(face.dir[0], face.dir[1], face.dir[2]);
      const ao = applyShade ? AO_CURVE[aoLevels[c]] : 1.0;
      const mult = shade * ao;
      this.colors.push(r * mult, g * mult, b * mult);
      this.uvs.push(CORNER_UV[c][0], CORNER_UV[c][1]);
    }

    if (aoLevels[0] + aoLevels[2] > aoLevels[1] + aoLevels[3]) {
      this.indices.push(
        baseVertex + 1,
        baseVertex + 2,
        baseVertex + 3,
        baseVertex + 1,
        baseVertex + 3,
        baseVertex + 0
      );
    } else {
      this.indices.push(
        baseVertex + 0,
        baseVertex + 1,
        baseVertex + 2,
        baseVertex + 0,
        baseVertex + 2,
        baseVertex + 3
      );
    }
  }

  public toGeometry(): THREE.BufferGeometry | null {
    if (this.positions.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

export interface ChunkGeometries {
  matte: THREE.BufferGeometry | null;
  gloss: THREE.BufferGeometry | null;
  metal: THREE.BufferGeometry | null;
  glass: THREE.BufferGeometry | null;
  emissive: THREE.BufferGeometry | null;
}

/**
 * Meshes a single 16x16x16 voxel chunk into 5 PBR layers (matte, gloss, metal,
 * translucent glass, emissive) with linear-space 4-corner Ambient Occlusion,
 * diagonal-flip artifact prevention, and lightweight overhead sky-visibility shading.
 */
export function buildChunkGeometries(
  world: VoxelWorld,
  cx: number,
  cy: number,
  cz: number
): ChunkGeometries {
  const matte = new GeometryBuilder();
  const gloss = new GeometryBuilder();
  const metal = new GeometryBuilder();
  const glass = new GeometryBuilder();
  const emissive = new GeometryBuilder();

  const startX = cx * CHUNK_SIZE;
  const startY = cy * CHUNK_SIZE;
  const startZ = cz * CHUNK_SIZE;
  const rgb: [number, number, number] = [0, 0, 0];
  const ao: [number, number, number, number] = [0, 0, 0, 0];

  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    const wy = startY + ly;
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = startZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = startX + lx;
        const mat = world.get(wx, wy, wz);
        if (mat === MaterialId.Air) continue;

        const def = getMaterial(mat);
        const isGlass = def.transparent;
        const isEmissive = def.emissive;
        const bucket = !isGlass && !isEmissive ? getSurfaceBucket(mat) : 'matte';
        const target =
          bucket === 'metal' ? metal : bucket === 'gloss' ? gloss : matte;

        if (mat === MaterialId.Hazard) {
          // Crisp diagonal yellow-black industrial caution stripes instead of random noise
          sampleVoxelColor(mat, (wx + wy + wz) & 1 ? 255 : 0, world.getScorch(wx, wy, wz), rgb);
        } else {
          sampleVoxelColor(mat, world.getTint(wx, wy, wz), world.getScorch(wx, wy, wz), rgb);
        }

        for (let f = 0; f < 6; f++) {
          const face = FACES[f];
          const nx = wx + face.dir[0];
          const ny = wy + face.dir[1];
          const nz = wz + face.dir[2];
          const nMat = world.get(nx, ny, nz);

          if (isGlass) {
            if (nMat === mat || isOpaqueMaterial(nMat)) continue;
            ao[0] = ao[1] = ao[2] = ao[3] = 0;
            glass.addFace(wx, wy, wz, face, rgb[0], rgb[1], rgb[2], ao, 1.0, true);
          } else {
            if (isOpaqueMaterial(nMat)) continue;
            if (!isEmissive) {
              for (let c = 0; c < 4; c++) {
                const offs = face.aoOffsets[c];
                const s1 = isLightOccluder(
                  world.get(wx + offs[0][0], wy + offs[0][1], wz + offs[0][2])
                )
                  ? 1
                  : 0;
                const s2 = isLightOccluder(
                  world.get(wx + offs[1][0], wy + offs[1][1], wz + offs[1][2])
                )
                  ? 1
                  : 0;
                const cr = isLightOccluder(
                  world.get(wx + offs[2][0], wy + offs[2][1], wz + offs[2][2])
                )
                  ? 1
                  : 0;
                ao[c] = computeAO(s1, s2, cr);
              }
              // Quick 2-tap vertical sky-occlusion gives interiors/eaves rich Teardown contrast
              let skyBoost = 1.0;
              if (face.dir[1] >= 0) {
                if (isLightOccluder(world.get(nx, ny + 1, nz))) skyBoost *= 0.82;
                if (isLightOccluder(world.get(nx, ny + 3, nz))) skyBoost *= 0.86;
              }
              target.addFace(wx, wy, wz, face, rgb[0], rgb[1], rgb[2], ao, skyBoost, true);
            } else {
              ao[0] = ao[1] = ao[2] = ao[3] = 0;
              emissive.addFace(wx, wy, wz, face, rgb[0], rgb[1], rgb[2], ao, 1.0, false);
            }
          }
        }
      }
    }
  }

  return {
    matte: matte.toGeometry(),
    gloss: gloss.toGeometry(),
    metal: metal.toGeometry(),
    glass: glass.toGeometry(),
    emissive: emissive.toGeometry(),
  };
}

/** Build a compact centered BufferGeometry for a detached falling voxel island using integer keys. */
export function buildIslandGeometry(
  voxels: ReadonlyArray<{
    x: number;
    y: number;
    z: number;
    mat: MaterialId;
    tint: number;
    scorch: number;
  }>,
  centerX: number,
  centerY: number,
  centerZ: number
): THREE.BufferGeometry | null {
  const occupied = new Set<number>();
  const strideZ = WORLD_X;
  const strideY = WORLD_X * WORLD_Z;
  for (const v of voxels) {
    occupied.add(v.x + v.z * strideZ + v.y * strideY);
  }
  const builder = new GeometryBuilder();
  const rgb: [number, number, number] = [0, 0, 0];
  const ao: [number, number, number, number] = [0, 0, 0, 0];

  for (const v of voxels) {
    const tint = v.mat === MaterialId.Hazard ? ((v.x + v.y + v.z) & 1 ? 255 : 0) : v.tint;
    sampleVoxelColor(v.mat, tint, v.scorch, rgb);
    for (let f = 0; f < 6; f++) {
      const face = FACES[f];
      const nx = v.x + face.dir[0];
      const ny = v.y + face.dir[1];
      const nz = v.z + face.dir[2];
      if (occupied.has(nx + nz * strideZ + ny * strideY)) continue;
      for (let c = 0; c < 4; c++) {
        const offs = face.aoOffsets[c];
        const s1 = occupied.has((v.x + offs[0][0]) + (v.z + offs[0][2]) * strideZ + (v.y + offs[0][1]) * strideY) ? 1 : 0;
        const s2 = occupied.has((v.x + offs[1][0]) + (v.z + offs[1][2]) * strideZ + (v.y + offs[1][1]) * strideY) ? 1 : 0;
        const cr = occupied.has((v.x + offs[2][0]) + (v.z + offs[2][2]) * strideZ + (v.y + offs[2][1]) * strideY) ? 1 : 0;
        ao[c] = computeAO(s1, s2, cr);
      }
      builder.addFace(
        v.x - centerX / VOXEL_SIZE,
        v.y - centerY / VOXEL_SIZE,
        v.z - centerZ / VOXEL_SIZE,
        face,
        rgb[0],
        rgb[1],
        rgb[2],
        ao,
        1.0,
        true
      );
    }
  }
  return builder.toGeometry();
}
