import {
  MaterialId,
  VOXEL_SIZE,
  WORLD_X,
  WORLD_Z,
  type TargetInfo,
} from '../core/types';
import { VoxelWorld } from './VoxelWorld';
import type { LampSpec } from '../game/LightingRig';

export interface BuiltWorldData {
  spawnPos: { x: number; y: number; z: number; yaw: number };
  escapePos: { x: number; y: number; z: number; radius: number };
  targets: TargetInfo[];
  lamps: LampSpec[];
}

/**
 * Procedurally constructs "LOCKELLE MARINA" — a sunlit Nordic coastal compound
 * inspired directly by Teardown's iconic marina heist aesthetic:
 *  - Coastal harbor basin with shimmering water, concrete seawall, & timber pier
 *  - Yellow escape boat bobbing at pier end with extraction beacon
 *  - Main Brick Warehouse (skylights, wood rafters, interior crates, loading bay, fuel barrels)
 *  - 2-Story Scandinavian Villa/Office (plaster walls, terracotta roof, balcony, interior stairs & desk)
 *  - Breakable Timber Watchtower (cut the legs to bring it crashing down!)
 *  - Guardhouse Gate & Perimeter Stone Wall + Iron Fence
 *  - Detailed Red Utility Pickup Truck & Teal Box Van
 *  - Spruce/Pine & Birch trees, streetlamps, bollards, wooden crates, explosive fuel drums
 */
export function buildLockelleMarina(world: VoxelWorld): BuiltWorldData {
  world.clear();
  const lamps: LampSpec[] = [];
  const targets: TargetInfo[] = [];

  const groundY = 8; // concrete/yard surface voxel Y
  const harborZ = 142; // z >= 142 is harbor water basin

  // 1. Bedrock + seabed + coastal terrain
  world.fillBox(0, 0, 0, WORLD_X - 1, 1, WORLD_Z - 1, MaterialId.Stone);
  world.fillBox(0, 2, 0, WORLD_X - 1, 2, WORLD_Z - 1, MaterialId.Sand);

  // Landmass (z < harborZ)
  world.fillBox(0, 3, 0, WORLD_X - 1, groundY - 1, harborZ - 1, MaterialId.Dirt);
  world.fillBox(0, groundY, 0, WORLD_X - 1, groundY, harborZ - 1, MaterialId.Grass);

  // Concrete seawall edge along harbor
  world.fillBox(0, 2, harborZ - 3, WORLD_X - 1, groundY, harborZ, MaterialId.Concrete);
  // Subtle seawall coping & yellow hazard lip near pier
  world.fillBox(40, groundY, harborZ, 152, groundY, harborZ, MaterialId.Concrete);
  world.fillBox(66, groundY, harborZ, 126, groundY, harborZ, MaterialId.Hazard);

  // Raised Nordic rocky cliffs framing North & West & East edges
  buildCoastalCliff(world, 0, 0, 191, 24, groundY, 16);
  buildCoastalCliff(world, 0, 0, 20, harborZ - 2, groundY, 11);
  buildCoastalCliff(world, 174, 0, 191, harborZ - 2, groundY, 12);

  // 2. Main asphalt road & gravel compound yard
  world.fillBox(22, groundY, 34, 172, groundY, 136, MaterialId.Dirt); // gravel yard base
  world.fillBox(24, groundY, 108, 170, groundY, 128, MaterialId.Asphalt); // main road
  world.fillBox(82, groundY, 80, 114, groundY, 108, MaterialId.Asphalt); // yard apron
  // Dashed road center stripes
  for (let x = 28; x < 168; x += 10) {
    world.fillBox(x, groundY, 117, x + 5, groundY, 118, MaterialId.RoadLine);
  }
  // Concrete parking pad beneath warehouse & villa
  world.fillBox(34, groundY, 44, 96, groundY, 92, MaterialId.Concrete);
  world.fillBox(112, groundY, 46, 162, groundY, 92, MaterialId.Concrete);

  // 3. Perimeter stone wall along road front with open gate gap & guardhouse
  buildPerimeterWall(world, 22, 106, 80, 106, groundY);
  buildPerimeterWall(world, 116, 106, 170, 106, groundY);
  buildPerimeterWall(world, 22, 34, 22, 106, groundY);
  buildPerimeterWall(world, 170, 34, 170, 106, groundY);

  // Guardhouse / security gate booth (x: 116..126, z: 96..106)
  buildGuardhouse(world, 117, groundY + 1, 96, lamps);
  // Red-white lifting barrier arm spanning part of gate
  world.fillBox(81, groundY + 1, 105, 83, groundY + 5, 106, MaterialId.PaintWhite);
  for (let bx = 84; bx < 104; bx += 2) {
    world.fillBox(
      bx,
      groundY + 4,
      105,
      bx + 1,
      groundY + 4,
      105,
      (bx / 2) % 2 === 0 ? MaterialId.PaintRed : MaterialId.PaintWhite
    );
  }

  // 4. Main Brick Warehouse (x: 38..90, z: 48..84)
  buildWarehouse(world, 38, groundY + 1, 48, 52, 36, lamps);

  // 5. Two-Story Scandinavian Coastal Villa / Office (x: 118..156, z: 50..82)
  buildVilla(world, 118, groundY + 1, 50, 38, 32, lamps);

  // 6. Breakable Timber Watchtower (x: 94..108, z: 46..60) — smash the 4 stilts to collapse!
  buildWatchtower(world, 96, groundY + 1, 48, lamps);

  // 7. Harbor Pier extending into shimmering water (x: 84..106, z: 141..180)
  buildPierAndBoat(world, 84, groundY, harborZ, lamps);

  // 8. Detailed Voxel Vehicles
  // Red Utility Pickup Truck parked near warehouse loading apron
  buildPickupTruck(world, 66, groundY + 1, 114, MaterialId.PaintRed);
  // Teal Harbor Box Van parked by the villa gate
  buildBoxVan(world, 134, groundY + 1, 113, MaterialId.PaintTeal);

  // 9. Streetlamps along road, yard & seawall
  const poleCoords: Array<[number, number]> = [
    [42, 134],
    [82, 134],
    [110, 134],
    [148, 134],
    [54, 96],
    [142, 96],
  ];
  for (const [px, pz] of poleCoords) {
    buildStreetLamp(world, px, groundY + 1, pz, lamps);
  }

  // 10. Juicy explosive red fuel barrels & wooden crate clusters for destruction fun
  buildBarrel(world, 34, groundY + 1, 86);
  buildBarrel(world, 34, groundY + 1, 89);
  buildBarrel(world, 92, groundY + 1, 78);
  buildBarrel(world, 114, groundY + 1, 80);
  buildBarrel(world, 52, groundY + 1, 66); // inside warehouse near wood crates!
  buildBarrel(world, 55, groundY + 1, 66);
  buildBarrel(world, 82, groundY + 1, 144); // pier edge

  buildCrateStack(world, 28, groundY + 1, 96);
  buildCrateStack(world, 108, groundY + 1, 90);
  buildCrateStack(world, 86, groundY + 1, 152);
  buildCrateStack(world, 160, groundY + 1, 96);

  // 11. Nordic Spruce/Pine & Birch Trees framing the compound
  const pinePositions: Array<[number, number, number]> = [
    [26, 40, 22],
    [16, 62, 24],
    [14, 96, 20],
    [176, 48, 22],
    [178, 86, 24],
    [56, 24, 24],
    [102, 22, 26],
    [146, 24, 23],
    [168, 26, 21],
    [32, 26, 19],
  ];
  for (const [tx, tz, h] of pinePositions) {
    buildPineTree(world, tx, groundY + 1, tz, h);
  }
  const birchPositions: Array<[number, number, number]> = [
    [28, 128, 15],
    [162, 126, 16],
    [110, 42, 14],
    [164, 68, 15],
  ];
  for (const [bx, bz, h] of birchPositions) {
    buildBirchTree(world, bx, groundY + 1, bz, h);
  }

  // 12. Place the 3 high-value Heist Targets (amber/gold glowing crates with alarm sensors)
  targets.push(placeTarget(world, 't-warehouse', 'MARINE SERVER', 48, groundY + 3, 56, lamps));
  targets.push(placeTarget(world, 't-villa', 'SAFE LEDGER', 142, groundY + 13, 60, lamps));
  targets.push(placeTarget(world, 't-tower', 'PROTOTYPE CORE', 102, groundY + 16, 54, lamps));

  // Decorative perimeter alarm beacons
  const beaconCoords: Array<[number, number, number]> = [
    [39, groundY + 16, 84],
    [119, groundY + 19, 82],
    [118, groundY + 9, 105],
  ];
  for (const [bx, by, bz] of beaconCoords) {
    world.fillBox(bx, by, bz, bx, by + 1, bz, MaterialId.AlarmRed);
    lamps.push({
      x: (bx + 0.5) * VOXEL_SIZE,
      y: (by + 1) * VOXEL_SIZE,
      z: (bz + 0.5) * VOXEL_SIZE,
      color: 0xff3b2c,
      distance: 14,
      kind: 'alarm',
    });
  }

  // Spawn facing the dramatic compound vista from the harbor seawall road
  const spawnX = 95 * VOXEL_SIZE;
  const spawnY = (groundY + 1) * VOXEL_SIZE;
  const spawnZ = 132 * VOXEL_SIZE;

  const escapePos = {
    x: 95 * VOXEL_SIZE,
    y: (groundY + 1.5) * VOXEL_SIZE,
    z: 173 * VOXEL_SIZE,
    radius: 3.8,
  };

  return {
    spawnPos: { x: spawnX, y: spawnY, z: spawnZ, yaw: 0 }, // looking North (-Z) toward compound
    escapePos,
    targets,
    lamps,
  };
}

function buildCoastalCliff(
  world: VoxelWorld,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  baseY: number,
  height: number
): void {
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      // Soft undulating granite height profile
      const edgeDistX = Math.min(x - x0, x1 - x);
      const edgeDistZ = Math.min(z - z0, z1 - z);
      const edge = Math.min(edgeDistX, edgeDistZ);
      const wave =
        Math.sin(x * 0.14) * 2.5 +
        Math.cos(z * 0.17) * 2.5 +
        Math.sin((x + z) * 0.09) * 1.8;
      const h = Math.max(0, Math.round(Math.min(height, edge * 1.3 + wave)));
      if (h <= 0) continue;
      for (let y = baseY; y <= baseY + h; y++) {
        world.set(x, y, z, y === baseY + h ? MaterialId.Grass : MaterialId.Stone);
      }
    }
  }
}

function buildPerimeterWall(
  world: VoxelWorld,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  groundY: number
): void {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) {
      const isPost = (x - minX + z - minZ) % 10 === 0;
      world.fillBox(x, groundY + 1, z, x, groundY + (isPost ? 6 : 4), z, isPost ? MaterialId.Concrete : MaterialId.Brick);
      if (isPost) {
        world.set(x, groundY + 7, z, MaterialId.PaintWhite);
      }
    }
  }
}

function buildGuardhouse(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  lamps: LampSpec[]
): void {
  const w = 10;
  const d = 10;
  const h = 8;
  // Concrete base
  world.fillBox(x0, y0, z0, x0 + w, y0, z0 + d, MaterialId.Concrete);
  // Walls (hollow)
  world.fillBox(x0, y0 + 1, z0, x0 + w, y0 + h, z0 + d, MaterialId.Plaster);
  world.fillBox(x0 + 1, y0 + 1, z0 + 1, x0 + w - 1, y0 + h - 1, z0 + d - 1, MaterialId.Air);
  // Wide observation glass wrap
  world.fillBox(x0 + 1, y0 + 4, z0 + d, x0 + w - 1, y0 + 6, z0 + d, MaterialId.Glass);
  world.fillBox(x0, y0 + 4, z0 + 2, x0, y0 + 6, z0 + d - 2, MaterialId.Glass);
  world.fillBox(x0 + w, y0 + 4, z0 + 2, x0 + w, y0 + 6, z0 + d - 2, MaterialId.Glass);
  // Door opening on north side
  world.fillBox(x0 + 3, y0 + 1, z0, x0 + 6, y0 + 6, z0, MaterialId.Air);
  // Roof overhang
  world.fillBox(x0 - 1, y0 + h, z0 - 1, x0 + w + 1, y0 + h, z0 + d + 1, MaterialId.RoofTin);
  // Warm desk light inside
  world.set(x0 + 5, y0 + h - 1, z0 + 5, MaterialId.LampWarm);
  lamps.push({
    x: (x0 + 5.5) * VOXEL_SIZE,
    y: (y0 + h - 1.5) * VOXEL_SIZE,
    z: (z0 + 5.5) * VOXEL_SIZE,
    color: 0xffd28c,
    distance: 11,
    kind: 'warm',
  });
}

function buildWarehouse(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  w: number,
  d: number,
  lamps: LampSpec[]
): void {
  const wallH = 14;
  // Floor slab
  world.fillBox(x0, y0 - 1, z0, x0 + w, y0 - 1, z0 + d, MaterialId.Concrete);

  // Outer brick walls with steel corner pilasters
  world.fillBox(x0, y0, z0, x0 + w, y0 + wallH, z0 + 1, MaterialId.Brick); // north
  world.fillBox(x0, y0, z0 + d - 1, x0 + w, y0 + wallH, z0 + d, MaterialId.Brick); // south
  world.fillBox(x0, y0, z0, x0 + 1, y0 + wallH, z0 + d, MaterialId.Brick); // west
  world.fillBox(x0 + w - 1, y0, z0, x0 + w, y0 + wallH, z0 + d, MaterialId.Brick); // east

  // Concrete wainscot stripe around lower wall
  world.fillBox(x0, y0, z0, x0 + w, y0 + 2, z0 + 1, MaterialId.Concrete);
  world.fillBox(x0, y0, z0 + d - 1, x0 + w, y0 + 2, z0 + d, MaterialId.Concrete);
  world.fillBox(x0, y0, z0, x0 + 1, y0 + 2, z0 + d, MaterialId.Concrete);
  world.fillBox(x0 + w - 1, y0, z0, x0 + w, y0 + 2, z0 + d, MaterialId.Concrete);

  // Industrial steel corner columns
  for (const cx of [x0, x0 + w - 1]) {
    for (const cz of [z0, z0 + d - 1]) {
      world.fillBox(cx, y0, cz, cx + 1, y0 + wallH, cz + 1, MaterialId.Metal);
    }
  }

  // Tall south loading bay door (openable/smashable wooden slats + hazard header)
  world.fillBox(x0 + 20, y0, z0 + d - 1, x0 + 34, y0 + 9, z0 + d, MaterialId.Air);
  world.fillBox(x0 + 20, y0 + 9, z0 + d - 1, x0 + 34, y0 + 10, z0 + d, MaterialId.Hazard);
  // Partially lowered shutter wooden panel so you can peek in and smash through
  world.fillBox(x0 + 20, y0 + 6, z0 + d - 1, x0 + 34, y0 + 8, z0 + d - 1, MaterialId.Wood);

  // Side walk-in door facing East toward watchtower
  world.fillBox(x0 + w - 1, y0, z0 + 18, x0 + w, y0 + 7, z0 + 24, MaterialId.Air);
  world.fillBox(x0 + w - 1, y0, z0 + 18, x0 + w - 1, y0 + 7, z0 + 23, MaterialId.Wood);

  // Multi-pane industrial windows along South, West, and East walls
  for (let wx = x0 + 5; wx <= x0 + 14; wx += 5) {
    buildWindow(world, wx, y0 + 6, z0 + d - 1, 3, 5, 'z', 2);
  }
  for (let wx = x0 + 39; wx <= x0 + 46; wx += 5) {
    buildWindow(world, wx, y0 + 6, z0 + d - 1, 3, 5, 'z', 2);
  }
  for (let wz = z0 + 8; wz <= z0 + 28; wz += 10) {
    buildWindow(world, x0, y0 + 7, wz, 5, 4, 'x', 2);
  }
  buildWindow(world, x0 + w - 1, y0 + 7, z0 + 6, 5, 4, 'x', 2);

  // Pitched corrugated tin roof with glowing central skylight strip
  const midZ = z0 + d / 2;
  for (let z = z0 - 2; z <= z0 + d + 2; z++) {
    const distFromCenter = Math.abs(z - midZ);
    const ry = y0 + wallH + Math.max(0, Math.round((d / 2 - distFromCenter) * 0.34));
    for (let x = x0 - 2; x <= x0 + w + 2; x++) {
      const isSkylight = distFromCenter <= 3 && x > x0 + 8 && x < x0 + w - 8 && (x % 8 > 1);
      world.set(x, ry, z, isSkylight ? MaterialId.Glass : MaterialId.RoofTin);
    }
    // Gable brick triangles aligned cleanly with east/west wall thickness
    if (z >= z0 && z <= z0 + d) {
      for (let y = y0 + wallH; y < ry; y++) {
        world.set(x0, y, z, MaterialId.Brick);
        world.set(x0 + 1, y, z, MaterialId.Brick);
        world.set(x0 + w - 1, y, z, MaterialId.Brick);
        world.set(x0 + w, y, z, MaterialId.Brick);
      }
    }
  }

  // Interior walnut rafters
  for (let rx = x0 + 10; rx < x0 + w - 6; rx += 10) {
    world.fillBox(rx, y0 + wallH - 1, z0 + 2, rx, y0 + wallH - 1, z0 + d - 2, MaterialId.DarkWood);
  }

  // Hanging warm industrial pendant lamps with rods extending to the pitched roof
  for (const lx of [x0 + 14, x0 + 28, x0 + 42]) {
    const lz = z0 + 16;
    const roofAtLamp = y0 + wallH + Math.max(0, Math.round((d / 2 - Math.abs(lz - midZ)) * 0.34));
    world.fillBox(lx, y0 + wallH - 1, lz, lx, roofAtLamp - 1, lz, MaterialId.Metal);
    world.fillBox(lx - 1, y0 + wallH - 2, lz, lx + 1, y0 + wallH - 2, lz, MaterialId.LampWarm);
    lamps.push({
      x: (lx + 0.5) * VOXEL_SIZE,
      y: (y0 + wallH - 2.5) * VOXEL_SIZE,
      z: (lz + 0.5) * VOXEL_SIZE,
      color: 0xffcf88,
      distance: 18,
      kind: 'warm',
    });
  }

  // Interior storage shelving & wooden pallets/crates
  for (let sx = x0 + 6; sx < x0 + 36; sx += 14) {
    world.fillBox(sx, y0, z0 + 4, sx, y0 + 8, z0 + 4, MaterialId.Metal);
    world.fillBox(sx + 8, y0, z0 + 4, sx + 8, y0 + 8, z0 + 4, MaterialId.Metal);
    world.fillBox(sx, y0 + 3, z0 + 3, sx + 8, y0 + 3, z0 + 7, MaterialId.Wood);
    world.fillBox(sx, y0 + 7, z0 + 3, sx + 8, y0 + 7, z0 + 7, MaterialId.Wood);
    world.fillBox(sx + 1, y0 + 4, z0 + 4, sx + 3, y0 + 6, z0 + 6, MaterialId.PaintTeal);
    world.fillBox(sx + 5, y0 + 4, z0 + 4, sx + 7, y0 + 6, z0 + 6, MaterialId.Wood);
  }
  // Wooden interior office partition around Marine Server target
  world.fillBox(x0 + 4, y0, z0 + 13, x0 + 18, y0 + 7, z0 + 13, MaterialId.Wood);
  world.fillBox(x0 + 18, y0, z0 + 4, x0 + 18, y0 + 7, z0 + 13, MaterialId.Wood);
  world.fillBox(x0 + 9, y0 + 2, z0 + 13, x0 + 15, y0 + 5, z0 + 13, MaterialId.Glass);
  // Target pedestal
  world.fillBox(x0 + 8, y0, z0 + 6, x0 + 12, y0 + 1, z0 + 10, MaterialId.Metal);
}

function buildVilla(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  w: number,
  d: number,
  lamps: LampSpec[]
): void {
  const floor1H = 9;
  const floor2H = 9;
  const totalH = floor1H + floor2H;

  // Ground slab
  world.fillBox(x0, y0 - 1, z0, x0 + w, y0 - 1, z0 + d, MaterialId.Concrete);

  // Exterior plaster shell
  world.fillBox(x0, y0, z0, x0 + w, y0 + totalH, z0 + 1, MaterialId.Plaster);
  world.fillBox(x0, y0, z0 + d - 1, x0 + w, y0 + totalH, z0 + d, MaterialId.Plaster);
  world.fillBox(x0, y0, z0, x0 + 1, y0 + totalH, z0 + d, MaterialId.Plaster);
  world.fillBox(x0 + w - 1, y0, z0, x0 + w, y0 + totalH, z0 + d, MaterialId.Plaster);

  // Crisp Scandinavian white corner trim
  for (const cx of [x0, x0 + w]) {
    for (const cz of [z0, z0 + d]) {
      world.fillBox(cx, y0, cz, cx, y0 + totalH, cz, MaterialId.PaintWhite);
    }
  }

  // Second floor timber deck
  world.fillBox(x0 + 1, y0 + floor1H, z0 + 1, x0 + w - 1, y0 + floor1H, z0 + d - 1, MaterialId.Wood);
  // Stairwell cutout on west side
  world.fillBox(x0 + 3, y0 + floor1H, z0 + 12, x0 + 8, y0 + floor1H, z0 + 24, MaterialId.Air);
  // Buildable/smashable interior staircase connecting ground -> 2nd floor
  for (let i = 0; i <= floor1H; i++) {
    world.fillBox(x0 + 3, y0 + i, z0 + 24 - i, x0 + 7, y0 + i, z0 + 25 - i, MaterialId.DarkWood);
  }

  // Front entrance double door (south face)
  world.fillBox(x0 + 14, y0, z0 + d - 1, x0 + 20, y0 + 7, z0 + d, MaterialId.Air);
  world.fillBox(x0 + 14, y0, z0 + d - 1, x0 + 19, y0 + 6, z0 + d - 1, MaterialId.DarkWood);
  // Entry awning
  world.fillBox(x0 + 12, y0 + 7, z0 + d + 1, x0 + 22, y0 + 7, z0 + d + 4, MaterialId.RoofTile);

  // Ground floor & 2nd floor generous glass windows
  for (const wx of [x0 + 5, x0 + 25, x0 + 31]) {
    buildWindow(world, wx, y0 + 2, z0 + d - 1, 4, 4, 'z', 2);
  }
  for (const wx of [x0 + 5, x0 + 15, x0 + 26]) {
    buildWindow(world, wx, y0 + floor1H + 2, z0 + d - 1, 5, 4, 'z', 2);
  }
  // West balcony facing the warehouse & watchtower (fun plank jump gap!)
  world.fillBox(x0 - 6, y0 + floor1H, z0 + 8, x0, y0 + floor1H, z0 + 22, MaterialId.Wood);
  world.fillBox(x0 - 6, y0 + floor1H + 1, z0 + 8, x0 - 6, y0 + floor1H + 3, z0 + 22, MaterialId.PaintWhite);
  world.fillBox(x0 - 6, y0 + floor1H + 1, z0 + 8, x0, y0 + floor1H + 3, z0 + 8, MaterialId.PaintWhite);
  world.fillBox(x0 - 6, y0 + floor1H + 1, z0 + 22, x0, y0 + floor1H + 3, z0 + 22, MaterialId.PaintWhite);
  // Balcony doorway
  world.fillBox(x0, y0 + floor1H + 1, z0 + 13, x0 + 1, y0 + floor1H + 6, z0 + 17, MaterialId.Air);
  // Side glass windows on west & east
  buildWindow(world, x0, y0 + 2, z0 + 6, 5, 4, 'x', 2);
  buildWindow(world, x0 + w - 1, y0 + floor1H + 2, z0 + 10, 6, 4, 'x', 2);

  // Warm terracotta pitched clay tile roof
  const midX = x0 + w / 2;
  for (let x = x0 - 2; x <= x0 + w + 2; x++) {
    const dist = Math.abs(x - midX);
    const ry = y0 + totalH + Math.max(0, Math.round((w / 2 - dist) * 0.42));
    for (let z = z0 - 2; z <= z0 + d + 2; z++) {
      world.set(x, ry, z, MaterialId.RoofTile);
    }
    if (x >= x0 && x <= x0 + w) {
      for (let y = y0 + totalH; y < ry; y++) {
        world.set(x, y, z0, MaterialId.Plaster);
        world.set(x, y, z0 + d, MaterialId.Plaster);
      }
    }
  }

  // Interior warm ceiling lamps on both floors
  for (const ly of [y0 + floor1H - 1, y0 + totalH - 1]) {
    world.fillBox(x0 + 18, ly, z0 + 14, x0 + 20, ly, z0 + 16, MaterialId.LampWarm);
    lamps.push({
      x: (x0 + 19.5) * VOXEL_SIZE,
      y: (ly - 0.5) * VOXEL_SIZE,
      z: (z0 + 15.5) * VOXEL_SIZE,
      color: 0xffcf88,
      distance: 16,
      kind: 'warm',
    });
  }

  // Interior furnishings: ground floor table & couch, 2nd floor executive desk & safe pedestal
  world.fillBox(x0 + 16, y0, z0 + 8, x0 + 24, y0 + 2, z0 + 12, MaterialId.DarkWood);
  world.fillBox(x0 + 26, y0, z0 + 18, x0 + 32, y0 + 2, z0 + 21, MaterialId.PaintTeal);
  world.fillBox(x0 + 22, y0 + floor1H + 1, z0 + 8, x0 + 28, y0 + floor1H + 2, z0 + 12, MaterialId.DarkWood);
}

function buildWatchtower(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  lamps: LampSpec[]
): void {
  const span = 12;
  const platY = y0 + 12;
  // Four slender breakable cedar legs (2x2 voxels) — knock these out to bring it down!
  for (const lx of [x0, x0 + span - 1]) {
    for (const lz of [z0, z0 + span - 1]) {
      world.fillBox(lx, y0, lz, lx + 1, platY - 1, lz + 1, MaterialId.DarkWood);
    }
  }
  // Cross bracing beams
  for (let i = 2; i < span - 1; i++) {
    world.set(x0 + i, y0 + 4, z0, MaterialId.Wood);
    world.set(x0 + i, y0 + 4, z0 + span, MaterialId.Wood);
    world.set(x0, y0 + 7, z0 + i, MaterialId.Wood);
    world.set(x0 + span, y0 + 7, z0 + i, MaterialId.Wood);
  }
  // Platform deck
  world.fillBox(x0 - 1, platY, z0 - 1, x0 + span + 1, platY, z0 + span + 1, MaterialId.Wood);
  // Half walls + glass lookout cab
  world.fillBox(x0 - 1, platY + 1, z0 - 1, x0 + span + 1, platY + 3, z0 - 1, MaterialId.PaintWhite);
  world.fillBox(x0 - 1, platY + 1, z0 + span + 1, x0 + span + 1, platY + 3, z0 + span + 1, MaterialId.PaintWhite);
  world.fillBox(x0 - 1, platY + 1, z0 - 1, x0 - 1, platY + 3, z0 + span + 1, MaterialId.PaintWhite);
  world.fillBox(x0 + span + 1, platY + 1, z0 - 1, x0 + span + 1, platY + 3, z0 + span + 1, MaterialId.PaintWhite);
  // Corner roof posts + glass
  for (const cx of [x0 - 1, x0 + span + 1]) {
    for (const cz of [z0 - 1, z0 + span + 1]) {
      world.fillBox(cx, platY + 4, cz, cx, platY + 8, cz, MaterialId.Wood);
    }
  }
  world.fillBox(x0, platY + 4, z0 + span + 1, x0 + span, platY + 6, z0 + span + 1, MaterialId.Glass);
  // Flat overhanging lookout roof
  world.fillBox(x0 - 2, platY + 9, z0 - 2, x0 + span + 2, platY + 9, z0 + span + 2, MaterialId.RoofTin);
  // Ladder with solid vertical side rails & rungs on south face
  world.fillBox(x0 + 4, y0, z0 + span + 1, x0 + 4, platY, z0 + span + 1, MaterialId.DarkWood);
  world.fillBox(x0 + 8, y0, z0 + span + 1, x0 + 8, platY, z0 + span + 1, MaterialId.DarkWood);
  for (let ly = y0 + 1; ly < platY; ly += 2) {
    world.fillBox(x0 + 5, ly, z0 + span + 1, x0 + 7, ly, z0 + span + 1, MaterialId.Plank);
  }
  world.set(x0 + 6, platY + 8, z0 + 6, MaterialId.LampWarm);
  lamps.push({
    x: (x0 + 6.5) * VOXEL_SIZE,
    y: (platY + 7.5) * VOXEL_SIZE,
    z: (z0 + 6.5) * VOXEL_SIZE,
    color: 0xffd288,
    distance: 14,
    kind: 'warm',
  });
}

function buildPierAndBoat(
  world: VoxelWorld,
  x0: number,
  groundY: number,
  harborZ: number,
  lamps: LampSpec[]
): void {
  const pierW = 22;
  const pierLen = 38;
  // Support pilings standing in seawater
  for (let pz = harborZ + 4; pz <= harborZ + pierLen; pz += 10) {
    world.fillBox(x0 + 1, 2, pz, x0 + 2, groundY - 1, pz + 1, MaterialId.DarkWood);
    world.fillBox(x0 + pierW - 2, 2, pz, x0 + pierW - 1, groundY - 1, pz + 1, MaterialId.DarkWood);
  }
  // Wooden plank decking
  world.fillBox(x0, groundY, harborZ, x0 + pierW, groundY, harborZ + pierLen, MaterialId.Wood);
  // Edge curb trim & bollards
  for (let pz = harborZ + 2; pz < harborZ + pierLen; pz += 9) {
    world.fillBox(x0 + 1, groundY + 1, pz, x0 + 2, groundY + 2, pz + 1, MaterialId.Metal);
    world.fillBox(x0 + pierW - 2, groundY + 1, pz, x0 + pierW - 1, groundY + 2, pz + 1, MaterialId.Metal);
  }
  // Yellow Extraction Zone marker at tip of pier
  world.fillBox(x0 + 6, groundY, harborZ + pierLen - 10, x0 + pierW - 6, groundY, harborZ + pierLen - 2, MaterialId.Hazard);

  // Iconic bright yellow Escape Boat docked on the starboard side of the pier!
  const bx = x0 + 5;
  const bz = harborZ + pierLen + 2;
  const waterY = 5;
  // Hull
  world.fillBox(bx, waterY, bz, bx + 12, waterY + 2, bz + 8, MaterialId.PaintYellow);
  world.fillBox(bx - 1, waterY + 1, bz + 2, bx + 13, waterY + 2, bz + 6, MaterialId.PaintYellow);
  // Interior hollow deck
  world.fillBox(bx + 1, waterY + 2, bz + 1, bx + 11, waterY + 2, bz + 7, MaterialId.DarkWood);
  // White pilothouse cabin
  world.fillBox(bx + 3, waterY + 3, bz + 2, bx + 8, waterY + 6, bz + 6, MaterialId.PaintWhite);
  world.fillBox(bx + 4, waterY + 4, bz + 2, bx + 7, waterY + 5, bz + 2, MaterialId.Glass);
  world.fillBox(bx + 4, waterY + 4, bz + 6, bx + 7, waterY + 5, bz + 6, MaterialId.Glass);
  // Warm marine cabin beacon
  world.set(bx + 5, waterY + 7, bz + 4, MaterialId.LampWarm);
  lamps.push({
    x: (bx + 5.5) * VOXEL_SIZE,
    y: (waterY + 7.5) * VOXEL_SIZE,
    z: (bz + 4.5) * VOXEL_SIZE,
    color: 0xffe49e,
    distance: 14,
    kind: 'boat',
  });
}

function buildPickupTruck(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  bodyMat: MaterialId
): void {
  // Wheels with subtle inset rims
  for (const wx of [x0 + 2, x0 + 11]) {
    world.fillBox(wx, y0, z0, wx + 2, y0 + 2, z0, MaterialId.Tire);
    world.set(wx + 1, y0 + 1, z0, MaterialId.Metal);
    world.fillBox(wx, y0, z0 + 6, wx + 2, y0 + 2, z0 + 6, MaterialId.Tire);
    world.set(wx + 1, y0 + 1, z0 + 6, MaterialId.Metal);
  }
  // Steel front & rear bumpers + undercarriage chassis
  world.fillBox(x0 - 1, y0 + 1, z0, x0 - 1, y0 + 1, z0 + 6, MaterialId.Metal);
  world.fillBox(x0 + 15, y0 + 1, z0, x0 + 15, y0 + 1, z0 + 6, MaterialId.Metal);
  world.fillBox(x0, y0 + 1, z0 + 1, x0 + 14, y0 + 2, z0 + 5, MaterialId.Metal);
  world.fillBox(x0, y0 + 2, z0, x0 + 14, y0 + 4, z0 + 6, bodyMat);
  // Hollow cargo bed at rear
  world.fillBox(x0 + 1, y0 + 3, z0 + 1, x0 + 6, y0 + 4, z0 + 5, MaterialId.DarkWood);
  // Cab + tinted glass windshield & rear window
  world.fillBox(x0 + 7, y0 + 5, z0, x0 + 11, y0 + 7, z0 + 6, bodyMat);
  world.fillBox(x0 + 8, y0 + 5, z0 + 1, x0 + 10, y0 + 6, z0 + 5, MaterialId.Air);
  world.fillBox(x0 + 11, y0 + 5, z0 + 1, x0 + 11, y0 + 6, z0 + 5, MaterialId.Glass);
  world.fillBox(x0 + 7, y0 + 5, z0 + 1, x0 + 7, y0 + 6, z0 + 5, MaterialId.Glass);
  world.fillBox(x0 + 9, y0 + 5, z0, x0 + 10, y0 + 6, z0, MaterialId.Glass);
  world.fillBox(x0 + 9, y0 + 5, z0 + 6, x0 + 10, y0 + 6, z0 + 6, MaterialId.Glass);
  // Grille & framed headlights/taillights
  world.fillBox(x0 + 14, y0 + 2, z0 + 2, x0 + 14, y0 + 3, z0 + 4, MaterialId.Tire);
  world.set(x0 + 14, y0 + 3, z0 + 1, MaterialId.LampWarm);
  world.set(x0 + 14, y0 + 3, z0 + 5, MaterialId.LampWarm);
  world.set(x0, y0 + 3, z0 + 1, MaterialId.AlarmRed);
  world.set(x0, y0 + 3, z0 + 5, MaterialId.AlarmRed);
  // White roof accent trim strip & side mirrors
  world.fillBox(x0 + 7, y0 + 7, z0 + 2, x0 + 10, y0 + 7, z0 + 4, MaterialId.PaintWhite);
  world.set(x0 + 11, y0 + 5, z0 - 1, MaterialId.Metal);
  world.set(x0 + 11, y0 + 5, z0 + 7, MaterialId.Metal);
  // Dark rubber wheel-well running step strip
  world.fillBox(x0 + 6, y0 + 1, z0, x0 + 9, y0 + 1, z0, MaterialId.Tire);
  world.fillBox(x0 + 6, y0 + 1, z0 + 6, x0 + 9, y0 + 1, z0 + 6, MaterialId.Tire);
}

function buildBoxVan(
  world: VoxelWorld,
  x0: number,
  y0: number,
  z0: number,
  bodyMat: MaterialId
): void {
  // Wheels with steel rims
  for (const wx of [x0 + 2, x0 + 13]) {
    world.fillBox(wx, y0, z0, wx + 2, y0 + 2, z0, MaterialId.Tire);
    world.set(wx + 1, y0 + 1, z0, MaterialId.Metal);
    world.fillBox(wx, y0, z0 + 7, wx + 2, y0 + 2, z0 + 7, MaterialId.Tire);
    world.set(wx + 1, y0 + 1, z0 + 7, MaterialId.Metal);
  }
  // Bumpers
  world.fillBox(x0 - 1, y0 + 1, z0, x0 - 1, y0 + 1, z0 + 7, MaterialId.Metal);
  world.fillBox(x0 + 17, y0 + 1, z0, x0 + 17, y0 + 1, z0 + 7, MaterialId.Metal);
  // Box cargo body
  world.fillBox(x0, y0 + 2, z0, x0 + 11, y0 + 8, z0 + 7, bodyMat);
  world.fillBox(x0 + 1, y0 + 3, z0 + 1, x0 + 10, y0 + 7, z0 + 6, MaterialId.Air);
  // White stripe accent along cargo sides + roof AC unit
  world.fillBox(x0, y0 + 5, z0, x0 + 11, y0 + 5, z0, MaterialId.PaintWhite);
  world.fillBox(x0, y0 + 5, z0 + 7, x0 + 11, y0 + 5, z0 + 7, MaterialId.PaintWhite);
  world.fillBox(x0 + 4, y0 + 9, z0 + 2, x0 + 7, y0 + 9, z0 + 5, MaterialId.PaintWhite);
  // Forward cab
  world.fillBox(x0 + 12, y0 + 2, z0, x0 + 16, y0 + 7, z0 + 7, bodyMat);
  world.fillBox(x0 + 13, y0 + 4, z0 + 1, x0 + 15, y0 + 6, z0 + 6, MaterialId.Air);
  world.fillBox(x0 + 16, y0 + 4, z0 + 1, x0 + 16, y0 + 6, z0 + 6, MaterialId.Glass);
  world.fillBox(x0 + 16, y0 + 2, z0 + 2, x0 + 16, y0 + 3, z0 + 5, MaterialId.Tire);
  world.set(x0 + 16, y0 + 3, z0 + 1, MaterialId.LampWarm);
  world.set(x0 + 16, y0 + 3, z0 + 6, MaterialId.LampWarm);
  world.set(x0 + 15, y0 + 4, z0 - 1, MaterialId.Metal);
  world.set(x0 + 15, y0 + 4, z0 + 8, MaterialId.Metal);
}

function buildStreetLamp(
  world: VoxelWorld,
  x: number,
  y0: number,
  z: number,
  lamps: LampSpec[]
): void {
  world.fillBox(x, y0, z, x, y0 + 12, z, MaterialId.Metal);
  world.fillBox(x, y0 + 12, z, x + 2, y0 + 12, z, MaterialId.Metal);
  world.set(x + 2, y0 + 11, z, MaterialId.LampWarm);
  lamps.push({
    x: (x + 2.5) * VOXEL_SIZE,
    y: (y0 + 10.6) * VOXEL_SIZE,
    z: (z + 0.5) * VOXEL_SIZE,
    color: 0xffd088,
    distance: 16,
    kind: 'warm',
  });
}

function buildWindow(
  world: VoxelWorld,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  axis: 'x' | 'z',
  depth: number
): void {
  if (axis === 'z') {
    world.fillBox(x, y, z, x + width - 1, y + height - 1, z + depth - 1, MaterialId.Air);
    world.fillBox(x, y, z, x + width - 1, y + height - 1, z, MaterialId.Glass);
    // Crisp Scandinavian window sill trim + central mullion on wide panes
    world.fillBox(x, y - 1, z + depth - 1, x + width - 1, y - 1, z + depth - 1, MaterialId.PaintWhite);
    if (width >= 4) {
      const mx = x + Math.floor(width / 2);
      world.fillBox(mx, y, z, mx, y + height - 1, z, MaterialId.PaintWhite);
    }
  } else {
    world.fillBox(x, y, z, x + depth - 1, y + height - 1, z + width - 1, MaterialId.Air);
    world.fillBox(x, y, z, x, y + height - 1, z + width - 1, MaterialId.Glass);
    world.fillBox(x, y - 1, z, x, y - 1, z + width - 1, MaterialId.PaintWhite);
    if (width >= 4) {
      const mz = z + Math.floor(width / 2);
      world.fillBox(x, y, mz, x, y + height - 1, mz, MaterialId.PaintWhite);
    }
  }
}

function buildBarrel(world: VoxelWorld, x: number, y0: number, z: number): void {
  world.fillBox(x, y0, z, x + 1, y0 + 3, z + 1, MaterialId.FuelBarrel);
  world.fillBox(x, y0 + 1, z, x + 1, y0 + 1, z + 1, MaterialId.Hazard);
}

function buildCrateStack(world: VoxelWorld, x: number, y0: number, z: number): void {
  world.fillBox(x, y0, z, x + 3, y0 + 3, z + 3, MaterialId.Wood);
  world.fillBox(x + 4, y0, z + 1, x + 6, y0 + 2, z + 3, MaterialId.Wood);
  world.fillBox(x + 1, y0 + 4, z + 1, x + 3, y0 + 6, z + 3, MaterialId.Plank);
}

function buildPineTree(world: VoxelWorld, x: number, y0: number, z: number, height: number): void {
  const trunkH = Math.round(height * 0.45);
  world.fillBox(x, y0, z, x + 1, y0 + trunkH + 4, z + 1, MaterialId.DarkWood);
  const startY = y0 + Math.round(height * 0.25);
  for (let y = startY; y <= y0 + height; y++) {
    const t = (y - startY) / Math.max(1, y0 + height - startY);
    const baseR = Math.max(0, Math.round((1 - t) * 5.2) + (y % 2 === 0 ? 1 : 0));
    for (let dz = -baseR; dz <= baseR; dz++) {
      for (let dx = -baseR; dx <= baseR; dx++) {
        // Subtle organic drooping edge irregularity so pines aren't rigid cones
        const jitter = ((x * 7 + y * 13 + z * 19 + dx * 31 + dz * 17) & 7) === 0 ? -1 : 0;
        const r = Math.max(0, baseR + jitter);
        if (dx * dx + dz * dz <= r * r + 1) {
          if (world.get(x + dx, y, z + dz) === MaterialId.Air) {
            world.set(x + dx, y, z + dz, MaterialId.LeavesPine);
          }
        }
      }
    }
  }
}

function buildBirchTree(world: VoxelWorld, x: number, y0: number, z: number, height: number): void {
  const trunkH = Math.round(height * 0.55);
  for (let y = y0; y <= y0 + trunkH; y++) {
    world.set(x, y, z, (y + x) % 4 === 0 ? MaterialId.Tire : MaterialId.PaintWhite);
  }
  const cy = y0 + trunkH + 2;
  const r = 4;
  for (let dy = -r; dy <= r; dy++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        // Asymmetric layered canopy instead of blocky ball
        const asym = (dy === -r && (dx + dz) % 2 === 0) || (dx * dx + dz * dz + dy * dy * 1.25 > r * r + 1.5);
        if (!asym && world.get(x + dx, cy + dy, z + dz) === MaterialId.Air) {
          world.set(x + dx, cy + dy, z + dz, MaterialId.LeavesBirch);
        }
      }
    }
  }
}

function placeTarget(
  world: VoxelWorld,
  id: string,
  label: string,
  x: number,
  y: number,
  z: number,
  lamps: LampSpec[]
): TargetInfo {
  world.fillBox(x - 1, y, z - 1, x + 1, y + 2, z + 1, MaterialId.TargetGold);
  world.set(x, y + 3, z, MaterialId.AlarmRed);
  lamps.push({
    x: (x + 0.5) * VOXEL_SIZE,
    y: (y + 3.2) * VOXEL_SIZE,
    z: (z + 0.5) * VOXEL_SIZE,
    color: 0xffc240,
    distance: 10,
    kind: 'alarm',
    targetId: id,
  });
  return {
    id,
    label,
    x: (x + 0.5) * VOXEL_SIZE,
    y: (y + 1.5) * VOXEL_SIZE,
    z: (z + 0.5) * VOXEL_SIZE,
    secured: false,
    voxelBounds: {
      minX: x - 1,
      minY: y,
      minZ: z - 1,
      maxX: x + 1,
      maxY: y + 3,
      maxZ: z + 1,
    },
  };
}
