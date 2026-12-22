# BREAKDOWN

A Teardown-inspired 3D voxel destruction heist game built with **TypeScript**, **Three.js**, and **Vite**.

## Features
- Destructible voxel compound (warehouse, coastal villa, breakable timber watchtower, guardhouse, perimeter wall, pier, and vehicles).
- Tools: Sledgehammer (`1`), Shotgun (`2`), Pipe Bomb (`3`), Remote C4 (`4` / `Q` to detonate), Blowtorch (`5`), and Plank Builder (`6`).
- Heist and Sandbox modes with golden, dawn, and night lighting moods (`L`).
- Full keyboard/mouse and multi-touch mobile controls.
- Read-only debug hooks (`window.__breakdown` and `window.__GAME_DEBUG__`) for automated playtesting.

## Development

```bash
npm install
npm run dev
```

Type-check and build:

```bash
npx tsc --noEmit
npm run build
```

## Controls
- `WASD`: Move · `Shift`: Sprint · `C`: Crouch · `Space`: Jump
- `Mouse` / `Arrow Keys`: Look
- `LMB`: Use tool · `RMB` / `Q`: Detonate C4 / Cancel
- `E`: Grab target · `1–6`: Switch tool · `L`: Cycle lighting · `R`: Reset map
