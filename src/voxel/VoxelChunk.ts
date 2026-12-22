import * as THREE from 'three';
import { buildChunkGeometries } from './VoxelMesher';
import { VoxelWorld } from './VoxelWorld';

export interface ChunkMaterials {
  matte: THREE.Material;
  gloss: THREE.Material;
  metal: THREE.Material;
  glass: THREE.Material;
  emissive: THREE.Material;
}

/**
 * Holds Three.js meshes (matte, gloss, metal, translucent glass, emissive)
 * for a single 16x16x16 voxel chunk with clean geometry disposal on rebuild.
 */
export class VoxelChunk {
  public readonly cx: number;
  public readonly cy: number;
  public readonly cz: number;

  private matteMesh: THREE.Mesh | null = null;
  private glossMesh: THREE.Mesh | null = null;
  private metalMesh: THREE.Mesh | null = null;
  private glassMesh: THREE.Mesh | null = null;
  private emissiveMesh: THREE.Mesh | null = null;

  private readonly group: THREE.Group;
  private readonly materials: ChunkMaterials;

  constructor(
    group: THREE.Group,
    materials: ChunkMaterials,
    cx: number,
    cy: number,
    cz: number
  ) {
    this.group = group;
    this.materials = materials;
    this.cx = cx;
    this.cy = cy;
    this.cz = cz;
  }

  public rebuild(world: VoxelWorld): void {
    const geos = buildChunkGeometries(world, this.cx, this.cy, this.cz);

    this.matteMesh = this.swapMesh(this.matteMesh, geos.matte, this.materials.matte, true, true);
    this.glossMesh = this.swapMesh(this.glossMesh, geos.gloss, this.materials.gloss, true, true);
    this.metalMesh = this.swapMesh(this.metalMesh, geos.metal, this.materials.metal, true, true);
    this.glassMesh = this.swapMesh(this.glassMesh, geos.glass, this.materials.glass, false, true);
    this.emissiveMesh = this.swapMesh(
      this.emissiveMesh,
      geos.emissive,
      this.materials.emissive,
      false,
      false
    );
  }

  private swapMesh(
    existing: THREE.Mesh | null,
    geo: THREE.BufferGeometry | null,
    material: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.Mesh | null {
    if (!geo) {
      if (existing) {
        this.group.remove(existing);
        existing.geometry.dispose();
      }
      return null;
    }

    if (existing) {
      existing.geometry.dispose();
      existing.geometry = geo;
      return existing;
    }

    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = true;
    this.group.add(mesh);
    return mesh;
  }

  public dispose(): void {
    for (const mesh of [
      this.matteMesh,
      this.glossMesh,
      this.metalMesh,
      this.glassMesh,
      this.emissiveMesh,
    ]) {
      if (mesh) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
      }
    }
    this.matteMesh = null;
    this.glossMesh = null;
    this.metalMesh = null;
    this.glassMesh = null;
    this.emissiveMesh = null;
  }
}
