import './style.css';
import { ToolId, type HudSnapshot, type LightingMood } from './core/types';
import { GameEngine } from './game/GameEngine';
import { TouchControls } from './game/TouchControls';

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

const canvas = getEl<HTMLCanvasElement>('game-canvas');
const titleOverlay = getEl<HTMLElement>('title-overlay');
const hud = getEl<HTMLElement>('hud');
const resultOverlay = getEl<HTMLElement>('result-overlay');
const flashOverlay = getEl<HTMLElement>('flash-overlay');
const alarmVignette = getEl<HTMLElement>('alarm-vignette');

const hudPhase = getEl<HTMLElement>('hud-phase');
const hudTimer = getEl<HTMLElement>('hud-timer');
const hudTargetsCount = getEl<HTMLElement>('hud-targets-count');
const hudObjectiveText = getEl<HTMLElement>('hud-objective-text');
const hudDamage = getEl<HTMLElement>('hud-damage');
const hudC4Count = getEl<HTMLElement>('hud-c4-count');
const hudFps = getEl<HTMLElement>('hud-fps');
const hudVoxelInfo = getEl<HTMLElement>('hud-voxel-info');
const interactPrompt = getEl<HTMLElement>('interact-prompt');
const interactPromptText = getEl<HTMLElement>('interact-prompt-text');
const lookHint = getEl<HTMLElement>('look-hint');
const plankHint = getEl<HTMLElement>('plank-hint');
const waypointsLayer = getEl<HTMLElement>('waypoints-layer');

const resultTitle = getEl<HTMLElement>('result-title');
const resultTime = getEl<HTMLElement>('result-time');
const resultDamage = getEl<HTMLElement>('result-damage');
const resultTargets = getEl<HTMLElement>('result-targets');
const resultGrade = getEl<HTMLElement>('result-grade');
const btnHudMood = getEl<HTMLButtonElement>('btn-hud-mood');
const btnHudTouch = getEl<HTMLButtonElement>('btn-hud-touch');

let flashValue = 0;
let touchControls: TouchControls | null = null;

function formatDollars(amount: number): string {
  return '$' + Math.round(amount).toLocaleString('en-US');
}

const waypointNodes = new Map<string, { el: HTMLElement; badge: HTMLElement }>();

function updateWaypoints(snapshot: HudSnapshot): void {
  const seen = new Set<string>();
  const vw = window.innerWidth || 800;
  const padX = Math.min(0.16, 78 / vw);
  for (const wp of snapshot.waypoints) {
    seen.add(wp.id);
    let node = waypointNodes.get(wp.id);
    if (!node) {
      const el = document.createElement('div');
      const badge = document.createElement('span');
      badge.className = 'waypoint-badge';
      const diamond = document.createElement('span');
      diamond.className = 'waypoint-diamond';
      el.appendChild(badge);
      el.appendChild(diamond);
      waypointsLayer.appendChild(el);
      node = { el, badge };
      waypointNodes.set(wp.id, node);
    }
    const clampedX = Math.max(padX, Math.min(1 - padX, wp.screenX));
    node.el.className = wp.kind === 'escape' ? 'waypoint escape' : 'waypoint';
    node.el.style.left = `${(clampedX * 100).toFixed(2)}%`;
    node.el.style.top = `${(wp.screenY * 100).toFixed(2)}%`;
    node.badge.textContent = `${wp.label} · ${wp.distanceMeters}m`;
  }
  for (const [id, node] of waypointNodes) {
    if (!seen.has(id)) {
      node.el.remove();
      waypointNodes.delete(id);
    }
  }
}

function renderHud(snap: HudSnapshot): void {
  const inMenu = snap.mode === 'menu';
  titleOverlay.classList.toggle('hidden', !inMenu);
  hud.classList.toggle('hidden', inMenu);

  const touchActive = touchControls?.enabled ?? false;
  hud.classList.toggle('touch-active', touchActive);
  btnHudTouch.classList.toggle('active', touchActive);
  btnHudTouch.textContent = touchActive ? 'TOUCH ON' : 'TOUCH';

  document.querySelectorAll<HTMLButtonElement>('.mood-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.mood === snap.mood);
  });
  btnHudMood.textContent = snap.mood.toUpperCase();

  if (inMenu) {
    resultOverlay.classList.add('hidden');
    alarmVignette.classList.remove('active');
    touchControls?.sync(false, { canGrab: false, c4Armed: 0, plankAnchorActive: false });
    return;
  }

  const alarmActive = snap.mode === 'heist' && snap.phase === 'alarm';
  alarmVignette.classList.toggle('active', alarmActive);

  if (snap.mode === 'sandbox') {
    hudPhase.textContent = 'SANDBOX';
    hudPhase.className = 'phase-tag phase-sandbox';
    hudTimer.classList.add('hidden');
    hudTargetsCount.textContent = 'FREE';
    hudObjectiveText.textContent = 'UNLIMITED DESTRUCTION';
  } else if (snap.phase === 'plan') {
    hudPhase.textContent = 'PLANNING';
    hudPhase.className = 'phase-tag phase-plan';
    hudTimer.classList.add('hidden');
    hudTargetsCount.textContent = `${snap.targetsSecured} / ${snap.targetsTotal}`;
    hudObjectiveText.textContent = 'TARGETS SECURED';
  } else {
    hudPhase.textContent = snap.phase === 'alarm' ? 'ALARM ACTIVE' : snap.phase.toUpperCase();
    hudPhase.className = 'phase-tag phase-alarm';
    hudTimer.classList.remove('hidden');
    hudTimer.textContent = snap.timeLeft.toFixed(1);
    hudTargetsCount.textContent = `${snap.targetsSecured} / ${snap.targetsTotal}`;
    hudObjectiveText.textContent =
      snap.targetsSecured >= snap.targetsTotal ? 'GET TO THE BOAT' : 'TARGETS SECURED';
  }

  hudDamage.textContent = formatDollars(snap.damageCost);
  hudC4Count.textContent = String(snap.c4ArmedCount);
  hudFps.textContent = `${snap.fps} FPS`;
  hudVoxelInfo.textContent = `${snap.voxelsBroken.toLocaleString()} BROKEN · ${snap.activeDebris} DEBRIS${
    snap.activeFires > 0 ? ` · ${snap.activeFires} FIRE` : ''
  }`;

  if (snap.promptText) {
    interactPrompt.classList.remove('hidden');
    interactPromptText.textContent = snap.promptText;
  } else {
    interactPrompt.classList.add('hidden');
  }
  lookHint.classList.toggle(
    'hidden',
    touchActive || snap.pointerLocked || snap.phase === 'escaped' || snap.phase === 'failed'
  );
  plankHint.classList.toggle('hidden', !snap.plankAnchorActive);
  plankHint.textContent = touchActive
    ? 'Tap USE on surface for plank end (CANCEL to clear)'
    : 'Click surface for plank end point (RMB to cancel)';

  document.querySelectorAll<HTMLButtonElement>('.tool-slot').forEach((btn) => {
    const toolIdx = Number(btn.dataset.tool);
    btn.classList.toggle('active', toolIdx === snap.activeTool);
  });
  for (let i = 1; i <= 5; i++) {
    const ammoEl = document.querySelector<HTMLElement>(`[data-ammo="${i}"]`);
    if (ammoEl) {
      ammoEl.textContent = snap.mode === 'sandbox' ? '∞' : String(snap.ammo[i]);
    }
  }

  updateWaypoints(snap);

  const finished = snap.mode === 'heist' && (snap.phase === 'escaped' || snap.phase === 'failed');
  touchControls?.sync(!finished, {
    canGrab: snap.promptText !== null,
    c4Armed: snap.c4ArmedCount,
    plankAnchorActive: snap.plankAnchorActive,
  });

  resultOverlay.classList.toggle('hidden', !finished);
  if (finished) {
    resultTitle.textContent = snap.phase === 'escaped' ? 'HEIST COMPLETE' : 'TIME EXPIRED';
    resultTime.textContent = `${snap.timeLeft.toFixed(1)}s`;
    resultDamage.textContent = formatDollars(snap.damageCost);
    resultTargets.textContent = `${snap.targetsSecured} / ${snap.targetsTotal}`;
    resultGrade.textContent = snap.grade;
  }
}

let flashRafId: number | null = null;
function tickFlash(): void {
  if (flashValue > 0.005) {
    flashValue *= 0.84;
    flashOverlay.style.opacity = flashValue.toFixed(3);
    flashRafId = requestAnimationFrame(tickFlash);
  } else {
    flashValue = 0;
    flashOverlay.style.opacity = '0';
    flashRafId = null;
  }
}

const engine = new GameEngine(canvas, {
  onHudUpdate: renderHud,
  onFlash: (op) => {
    flashValue = Math.max(flashValue, op);
    if (flashRafId === null) {
      flashRafId = requestAnimationFrame(tickFlash);
    }
  },
});

touchControls = new TouchControls({
  onMove: (x, y) => engine.setTouchMove(x, y),
  onLook: (dx, dy) => engine.addTouchLook(dx, dy),
  onSprint: (active) => engine.setTouchSprint(active),
  onCrouch: (active) => engine.setTouchCrouch(active),
  onJump: (active) => engine.setTouchJump(active),
  onFireDown: () => engine.triggerPrimaryDown(),
  onFireUp: () => engine.triggerPrimaryUp(),
  onGrab: () => engine.triggerGrab(),
  onDetonate: () => engine.triggerDetonateC4(),
  onCancelPlank: () => engine.triggerCancelPlank(),
});
engine.setTouchMode(touchControls.enabled);

btnHudTouch.addEventListener('click', () => {
  if (!touchControls) return;
  const next = !touchControls.enabled;
  touchControls.setEnabled(next);
  engine.setTouchMode(next);
  hud.classList.toggle('touch-active', next);
  btnHudTouch.classList.toggle('active', next);
  btnHudTouch.textContent = next ? 'TOUCH ON' : 'TOUCH';
  if (next) {
    touchControls.sync(true, {
      canGrab: !interactPrompt.classList.contains('hidden'),
      c4Armed: Number(hudC4Count.textContent) || 0,
      plankAnchorActive: !plankHint.classList.contains('hidden'),
    });
  }
});

const btnHudAudio = getEl<HTMLButtonElement>('btn-hud-audio');
let isMuted = false;
btnHudAudio.addEventListener('click', () => {
  isMuted = !isMuted;
  engine.setMuted(isMuted);
  btnHudAudio.textContent = isMuted ? 'MUTE' : 'SFX';
});

getEl<HTMLButtonElement>('btn-play-heist').addEventListener('click', () => engine.startGame('heist'));
getEl<HTMLButtonElement>('btn-play-sandbox').addEventListener('click', () => engine.startGame('sandbox'));
getEl<HTMLButtonElement>('btn-hud-mood').addEventListener('click', () => engine.cycleMood());
getEl<HTMLButtonElement>('btn-hud-reset').addEventListener('click', () => engine.resetLevel());
getEl<HTMLButtonElement>('btn-hud-menu').addEventListener('click', () => engine.returnToMenu());
getEl<HTMLButtonElement>('btn-result-retry').addEventListener('click', () => engine.startGame('heist'));
getEl<HTMLButtonElement>('btn-result-sandbox').addEventListener('click', () => engine.startGame('sandbox'));
getEl<HTMLButtonElement>('btn-result-menu').addEventListener('click', () => engine.returnToMenu());

document.querySelectorAll<HTMLButtonElement>('.mood-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const mood = chip.dataset.mood as LightingMood;
    if (mood) engine.setMood(mood);
  });
});

document.querySelectorAll<HTMLButtonElement>('.tool-slot').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tool = Number(btn.dataset.tool) as ToolId;
    engine.selectTool(tool);
  });
});

// Clean debug bridge for verification / inspection
(window as unknown as Record<string, unknown>).__breakdown = {
  getState: () => engine.getDebugState(),
  startGame: (m: 'heist' | 'sandbox') => engine.startGame(m),
  setMood: (m: LightingMood) => engine.setMood(m),
  triggerDemoBlast: () => engine.triggerDemoBlast(),
  selectTool: (t: ToolId) => engine.selectTool(t),
};

(window as unknown as Record<string, unknown>).__GAME_DEBUG__ = {
  getState: () => engine.getDebugState(),
};
