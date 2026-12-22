export const CHUNK_SIZE = 16;
export const CHUNKS_X = 12;
export const CHUNKS_Y = 4;
export const CHUNKS_Z = 12;

export const WORLD_X = CHUNKS_X * CHUNK_SIZE; // 192
export const WORLD_Y = CHUNKS_Y * CHUNK_SIZE; // 64
export const WORLD_Z = CHUNKS_Z * CHUNK_SIZE; // 192

/** World meters per voxel side. 0.3m gives crisp micro-voxel Teardown proportions. */
export const VOXEL_SIZE = 0.3;

/** Water surface height in voxel coordinates. */
export const WATER_LEVEL_VOX = 5.6;

export const MaterialId = {
  Air: 0,
  Grass: 1,
  Dirt: 2,
  Sand: 3,
  Stone: 4,
  Asphalt: 5,
  RoadLine: 6,
  Concrete: 7,
  Brick: 8,
  Plaster: 9,
  Wood: 10,
  DarkWood: 11,
  Plank: 12,
  Metal: 13,
  RoofTin: 14,
  RoofTile: 15,
  Glass: 16,
  LeavesPine: 17,
  LeavesBirch: 18,
  PaintRed: 19,
  PaintTeal: 20,
  PaintYellow: 21,
  PaintWhite: 22,
  Tire: 23,
  Hazard: 24,
  LampWarm: 25,
  AlarmRed: 26,
  TargetGold: 27,
  FuelBarrel: 28,
} as const;

export type MaterialId = (typeof MaterialId)[keyof typeof MaterialId];

export interface MaterialDef {
  readonly id: MaterialId;
  readonly name: string;
  /** Base linear-ish RGB hex color (0xRRGGBB). */
  readonly color: number;
  /** Second subtle variation hex for organic / architectural texture. */
  readonly altColor: number;
  /** 0 = indestructible bedrock, 1 = glass/leaves, 5 = brick, 9 = steel. */
  readonly hardness: number;
  /** Damage dollar value per voxel broken. */
  readonly value: number;
  /** Whether fire can ignite and spread through this material. */
  readonly flammable: boolean;
  /** Whether explosions trigger secondary chain detonation. */
  readonly explosive: boolean;
  /** Translucent glass-like rendering pass. */
  readonly transparent: boolean;
  /** Emissive self-lit voxel pass. */
  readonly emissive: boolean;
  readonly emissiveIntensity: number;
  readonly roughness: number;
  readonly metalness: number;
  /** Audio timbre category when hit or shattered. */
  readonly soundGroup: 'wood' | 'stone' | 'metal' | 'glass' | 'soft';
}

export const ToolId = {
  Sledge: 0,
  Shotgun: 1,
  PipeBomb: 2,
  C4: 3,
  Blowtorch: 4,
  Plank: 5,
} as const;

export type ToolId = (typeof ToolId)[keyof typeof ToolId];

export type GameMode = 'menu' | 'heist' | 'sandbox';
export type HeistPhase = 'plan' | 'alarm' | 'escaped' | 'failed';
export type LightingMood = 'golden' | 'dawn' | 'night';

export interface TargetInfo {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  secured: boolean;
  voxelBounds: {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  };
}

export interface ScreenWaypoint {
  id: string;
  label: string;
  distanceMeters: number;
  screenX: number; // 0..1 viewport fraction
  screenY: number; // 0..1 viewport fraction
  inFront: boolean;
  kind: 'target' | 'escape';
}

export interface HudSnapshot {
  mode: GameMode;
  phase: HeistPhase;
  mood: LightingMood;
  timeLeft: number;
  targetsSecured: number;
  targetsTotal: number;
  damageCost: number;
  activeTool: ToolId;
  ammo: number[];
  c4ArmedCount: number;
  pointerLocked: boolean;
  promptText: string | null;
  plankAnchorActive: boolean;
  fps: number;
  voxelsBroken: number;
  activeDebris: number;
  activeFires: number;
  waypoints: ScreenWaypoint[];
  grade: string;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
