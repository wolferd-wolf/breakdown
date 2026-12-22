#!/usr/bin/env python3
"""
Fast local playtest harness for BREAKDOWN using Cactus Compute's Needle 3
and Mirage in a 2-part "Boss + Hands + Sticky Note" architecture:

  - Sticky Note (Intent): shared dataclass holding the active high-level goal.
  - Hands (fast Python reflex loop): reads window.__GAME_DEBUG__.getState(),
    paces keyboard/mouse inputs by requestAnimationFrame (SwiftShader-safe),
    steers yaw toward the active target, sprints forward, jumps rubble,
    presses E immediately when nearbyTarget is set, backs up and presses Q
    for armed C4, breaches barriers (shotgun/c4/sledge), and sets needs_replan.
  - Boss (Needle 3): wakes up only when needs_replan is True or every ~4s,
    exposing 5 high-level goal tools only (goto_target, breach_obstacle,
    detonate_armed_c4, head_to_escape, flag_bug).
  - Mirage: periodic screenshot checks (start, every ~12s, flagged bugs, final).

Usage:
    python -u playtest_breakdown.py
"""
from __future__ import annotations

import json
import math
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable, Literal

import cactus
from playwright.sync_api import Page, sync_playwright

GAME_URL = "http://localhost:5173"
MAX_HANDS_STEPS = 42
MAX_WALL_S = 180.0
BOSS_HEARTBEAT_S = 4.0
MIRAGE_INTERVAL_S = 12.0  # Elapsed time since last Mirage check completed
ARTIFACTS_DIR = Path(__file__).resolve().parent / "playtest_artifacts"
VIEWPORT = {"width": 800, "height": 450}

TOOL_KEYS: dict[str, str] = {
    "sledge": "1",
    "shotgun": "2",
    "pipe_bomb": "3",
    "c4": "4",
    "torch": "5",
    "plank": "6",
}

TOOL_NAMES: dict[int, str] = {
    0: "sledge",
    1: "shotgun",
    2: "pipe_bomb",
    3: "c4",
    4: "torch",
    5: "plank",
}

LOOK_KEYS: dict[str, str] = {
    "left": "ArrowLeft",
    "right": "ArrowRight",
    "up": "ArrowUp",
    "down": "ArrowDown",
}

BOSS_SYSTEM_PROMPT = (
    "Call the single matching goal tool exactly as instructed. "
    "Use exact target_label, tool_name, or reason values from the user message."
)

# Gate barrier spans x=25.2..31.2, y=3.9..4.2, z=31.5..31.8 in world meters
GATE_BARRIER_Z = 31.2
GATE_WAYPOINT = {"x": 28.5, "y": 2.7, "z": 29.0}


@dataclass
class Intent:
    """Shared 'Sticky Note' connecting the slow Boss (Needle 3) and fast Hands."""
    mode: Literal["goto_target", "breach_obstacle", "detonate_armed_c4", "head_to_escape", "idle"] = "goto_target"
    target_label: str = "PROTOTYPE CORE"
    tool: Literal["sledge", "shotgun", "pipe_bomb", "c4", "torch", "plank"] = "shotgun"
    want_detonate: bool = False
    needs_replan: bool = True
    reason: str = "initial plan"


def has_nan(state: dict[str, Any]) -> bool:
    for vec_name in ("playerPos", "velocity"):
        vec = state.get(vec_name) or {}
        for axis in ("x", "y", "z"):
            val = vec.get(axis)
            if val is None or (isinstance(val, (int, float)) and not math.isfinite(val)):
                return True
    for scalar in ("yaw", "pitch"):
        val = state.get(scalar)
        if isinstance(val, (int, float)) and not math.isfinite(val):
            return True
    return False


def dist_3d(a: dict[str, Any], b: dict[str, Any]) -> float:
    return math.sqrt(
        (float(a["x"]) - float(b["x"])) ** 2
        + (float(a["y"]) - float(b["y"])) ** 2
        + (float(a["z"]) - float(b["z"])) ** 2
    )


def dist_xz(a: dict[str, Any], b: dict[str, Any]) -> float:
    return math.hypot(float(a["x"]) - float(b["x"]), float(a["z"]) - float(b["z"]))


def bearing_to_point(player_pos: dict[str, Any], yaw: float, target: dict[str, Any]) -> tuple[float, float]:
    """
    Returns (signed_bearing_rad, horiz_dist_m) from player facing vector to target.
    Matches PlayerController.ts:
      forward = (-sin(yaw), -cos(yaw)), right = (cos(yaw), -sin(yaw))
    Positive bearing -> target is to the RIGHT (ArrowRight).
    Negative bearing -> target is to the LEFT (ArrowLeft).
    """
    dx = float(target["x"]) - float(player_pos["x"])
    dz = float(target["z"]) - float(player_pos["z"])
    horiz_dist = math.hypot(dx, dz)
    fwd_x, fwd_z = -math.sin(yaw), -math.cos(yaw)
    right_x, right_z = math.cos(yaw), -math.sin(yaw)
    dot_f = dx * fwd_x + dz * fwd_z
    dot_r = dx * right_x + dz * right_z
    return math.atan2(dot_r, dot_f), horiz_dist


def pick_best_target(state: dict[str, Any], unreachable: set[str]) -> dict[str, Any] | None:
    targets = [t for t in (state.get("targets") or []) if not t.get("secured")]
    if not targets:
        return None
    pos = state.get("playerPos") or {"x": 0, "y": 2.7, "z": 0}
    reachable = [t for t in targets if t["label"] not in unreachable]
    pool = reachable if reachable else targets
    # Prefer ground-level targets (small |dy|) first, breaking ties by XZ distance
    return min(pool, key=lambda t: (abs(float(t["y"]) - float(pos["y"])) > 2.2, dist_xz(pos, t)))


def find_target_by_label(state: dict[str, Any], label: str) -> dict[str, Any] | None:
    for t in state.get("targets") or []:
        if t.get("label") == label and not t.get("secured"):
            return t
    return None


def summarize_mirage(raw: dict[str, Any]) -> str:
    if not isinstance(raw, dict):
        return str(raw)[:200]
    parts: list[str] = []
    scene = raw.get("scene")
    if isinstance(scene, dict):
        s_bits = [
            f"{k}={scene[k]}"
            for k in ("setting", "time_of_day", "sky", "style")
            if scene.get(k)
        ]
        if s_bits:
            parts.append("scene(" + ", ".join(s_bits) + ")")
    objects = raw.get("objects")
    if isinstance(objects, list) and objects:
        labels: list[str] = []
        for obj in objects[:12]:
            if isinstance(obj, dict) and obj.get("name"):
                name = str(obj["name"])
                if name not in labels:
                    labels.append(name)
        if labels:
            parts.append(f"objects({len(objects)}): {', '.join(labels[:8])}")
    text = raw.get("text")
    if isinstance(text, list) and text:
        snippets = [
            str(t.get("string", t.get("text", t))) if isinstance(t, dict) else str(t)
            for t in text[:6]
        ]
        snippets = [s.strip() for s in snippets if s and s.strip()]
        if snippets:
            parts.append("ocr: " + " | ".join(snippets))
    elif isinstance(text, str) and text.strip():
        parts.append("ocr: " + text.strip()[:120])
    events = raw.get("events")
    if isinstance(events, list) and events:
        parts.append(f"events({len(events)})")
    return "; ".join(parts)[:300] if parts else json.dumps(raw, ensure_ascii=False)[:220]


# --- SwiftShader-safe requestAnimationFrame-paced input helpers ---
def wait_frames(page: Page, n: int = 1) -> None:
    count = max(1, int(n))
    page.evaluate(
        """(n) => new Promise(resolve => {
            let left = n;
            const step = () => {
                if (--left <= 0) resolve(true);
                else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        })""",
        count,
    )


def get_state(page: Page) -> dict[str, Any]:
    return page.evaluate("() => window.__GAME_DEBUG__.getState()")


def hold_key_frames(
    page: Page,
    code: str,
    n_frames: int,
    sprint: bool = False,
    jump: bool = False,
) -> None:
    if sprint:
        page.keyboard.down("ShiftLeft")
    if jump:
        page.keyboard.down("Space")
    page.keyboard.down(code)
    wait_frames(page, n_frames)
    page.keyboard.up(code)
    if jump:
        page.keyboard.up("Space")
    if sprint:
        page.keyboard.up("ShiftLeft")


def look_by_arrow(
    page: Page,
    direction: Literal["left", "right", "up", "down"],
    n_frames: int,
) -> tuple[float, float, float]:
    """
    Turns or pitches the camera using Arrow keys paced by requestAnimationFrame
    so software-WebGL frames reliably observe the pressed key (Run 2's 450ms
    timeout fell completely between two ~855ms SwiftShader frames).
    Returns (before_val, after_val, delta).
    """
    axis = "yaw" if direction in ("left", "right") else "pitch"
    before = float(get_state(page).get(axis) or 0.0)
    key = LOOK_KEYS[direction]
    page.keyboard.down(key)
    wait_frames(page, max(1, min(int(n_frames), 10)))
    page.keyboard.up(key)
    after = float(get_state(page).get(axis) or 0.0)
    return before, after, after - before


def set_pitch(page: Page, target_pitch: float, max_frames: int = 5) -> float:
    cur = float(get_state(page).get("pitch") or 0.0)
    diff = target_pitch - cur
    if abs(diff) < 0.05:
        return cur
    direction: Literal["up", "down"] = "up" if diff > 0 else "down"
    # PlayerController pitch rate = 2.0 * 0.7 * 0.05 = 0.07 rad / frame
    frames = max(1, min(max_frames, round(abs(diff) / 0.07)))
    _, after, _ = look_by_arrow(page, direction, frames)
    return after


def select_tool_key(page: Page, tool_name: str) -> None:
    key = TOOL_KEYS[tool_name]
    page.keyboard.press(key)
    wait_frames(page, 1)


def fire_primary(page: Page, hold_frames: int = 1, cooldown_frames: int = 2) -> None:
    cx = VIEWPORT["width"] / 2
    cy = VIEWPORT["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down(button="left")
    wait_frames(page, hold_frames)
    page.mouse.up(button="left")
    wait_frames(page, cooldown_frames)


def run_playtest() -> dict[str, Any]:
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    for old_png in ARTIFACTS_DIR.glob("*.png"):
        old_png.unlink()

    console_errors: list[str] = []
    page_errors: list[str] = []
    bugs_flagged: list[dict[str, Any]] = []
    mirage_notes: list[dict[str, Any]] = []
    mirage_errors: list[str] = []
    mirage_times_ms: list[float] = []
    boss_calls: list[dict[str, Any]] = []
    boss_times_ms: list[float] = []
    no_call_steps: list[int] = []
    hands_records: list[dict[str, Any]] = []
    hands_times_ms: list[float] = []
    look_events: list[dict[str, Any]] = []
    breaches_performed: list[dict[str, Any]] = []
    screenshots: list[str] = []
    tools_selected: list[str] = []
    positions_visited: list[dict[str, float]] = []
    unreachable_targets: set[str] = set()

    intent = Intent()
    current_step = 0
    current_state: dict[str, Any] = {}
    last_boss_t = -999.0
    last_mirage_end_t = -999.0
    gate_cleared = False
    min_z_reached = 999.0
    breach_attempts = 0
    stuck_steps = 0
    stuck_events = 0
    stuck_bug_flagged_once = False
    c4_detonated_ok = False
    c4_voxels_broken = 0
    voxels_before_detonate = 0
    nan_detected = False
    backup_steps_for_c4 = 0
    grab_attempts = 0
    grab_successes = 0

    page_ref: dict[str, Page | None] = {"page": None}

    def save_shot(name: str) -> Path:
        page = page_ref["page"]
        assert page is not None
        path = ARTIFACTS_DIR / name
        page.screenshot(path=str(path), timeout=25000)
        pstr = str(path)
        if pstr not in screenshots:
            screenshots.append(pstr)
        return path

    print("[harness] Initializing Mirage...", flush=True)
    t_init = time.perf_counter()
    mirage = cactus.Mirage()
    mirage_init_ms = (time.perf_counter() - t_init) * 1000.0
    print(f"[harness] Mirage ready in {mirage_init_ms:.0f} ms", flush=True)

    def run_mirage_check(tag: str, shot_path: Path) -> str:
        nonlocal last_mirage_end_t
        t0 = time.perf_counter()
        try:
            raw = mirage.describe(str(shot_path))
            dt_ms = (time.perf_counter() - t0) * 1000.0
            mirage_times_ms.append(dt_ms)
            last_mirage_end_t = time.perf_counter()
            summary = summarize_mirage(raw)
            mirage_notes.append({
                "step": current_step,
                "tag": tag,
                "screenshot": str(shot_path),
                "latency_ms": round(dt_ms, 1),
                "summary": summary,
                "raw_keys": list(raw.keys()) if isinstance(raw, dict) else [],
            })
            print(f"  [mirage:{tag}] ({dt_ms:.0f} ms) {summary[:140]}", flush=True)
            return summary
        except Exception as exc:
            dt_ms = (time.perf_counter() - t0) * 1000.0
            last_mirage_end_t = time.perf_counter()
            err = f"{type(exc).__name__}: {exc}"
            mirage_errors.append(err)
            print(f"  [mirage:{tag}] ERROR ({dt_ms:.0f} ms): {err}", flush=True)
            return f"mirage_error: {err}"

    # --- High-level Boss tools ONLY (writes to the Intent "Sticky Note") ---
    @cactus.tool(triggers=["goto", "navigate", "target", "go"])
    def goto_target(target_label: Literal["MARINE SERVER", "SAFE LEDGER", "PROTOTYPE CORE"]) -> dict[str, Any]:
        """Set the active high-level goal to navigate toward the named heist target."""
        intent.mode = "goto_target"
        intent.target_label = target_label
        intent.needs_replan = False
        intent.reason = f"boss goto {target_label}"
        return {"ok": True, "intent": asdict(intent)}

    @cactus.tool(triggers=["breach", "break", "blast", "obstacle", "barrier"])
    def breach_obstacle(tool_name: Literal["sledge", "shotgun", "pipe_bomb", "c4"]) -> dict[str, Any]:
        """Direct Hands to breach a blocking barrier, shutter, or wall using tool_name."""
        intent.mode = "breach_obstacle"
        intent.tool = tool_name
        intent.needs_replan = False
        intent.reason = f"boss breach with {tool_name}"
        return {"ok": True, "intent": asdict(intent)}

    @cactus.tool(triggers=["detonate", "explode", "boom", "detonate_armed_c4"])
    def detonate_armed_c4() -> dict[str, Any]:
        """Direct Hands to back up to a safe distance and detonate armed C4 charges."""
        intent.mode = "detonate_armed_c4"
        intent.want_detonate = True
        intent.needs_replan = False
        intent.reason = "boss detonate armed c4"
        return {"ok": True, "intent": asdict(intent)}

    @cactus.tool(triggers=["escape", "boat", "extract", "head_to_escape"])
    def head_to_escape() -> dict[str, Any]:
        """Direct Hands to navigate to the escape boat once targets are secured."""
        intent.mode = "head_to_escape"
        intent.target_label = "ESCAPE BOAT"
        intent.needs_replan = False
        intent.reason = "boss head to escape"
        return {"ok": True, "intent": asdict(intent)}

    @cactus.tool(triggers=["bug", "glitch", "stuck", "flag_bug"])
    def flag_bug(reason: str) -> dict[str, Any]:
        """Flag a game bug with a short text reason and save screenshot + Mirage note."""
        shot = save_shot(f"bug_step_{current_step:02d}_{len(bugs_flagged)+1}.png")
        visual = run_mirage_check(f"bug_{len(bugs_flagged)+1}", shot)
        bugs_flagged.append({
            "step": current_step,
            "source": "boss_needle3",
            "reason": str(reason),
            "screenshot": str(shot),
            "state": current_state,
            "mirage": visual,
        })
        intent.needs_replan = False
        intent.reason = f"flagged bug: {reason}"
        print(f"  [BUG FLAGGED] step={current_step}: {reason}", flush=True)
        return {"ok": True, "flagged": reason, "screenshot": str(shot)}

    boss_dispatch: dict[str, Callable[..., dict[str, Any]]] = {
        "goto_target": goto_target,
        "breach_obstacle": breach_obstacle,
        "detonate_armed_c4": detonate_armed_c4,
        "head_to_escape": head_to_escape,
        "flag_bug": flag_bug,
    }

    def build_boss_directive(state: dict[str, Any]) -> str:
        """Build a concise, coordinate-free high-level goal directive for Needle 3."""
        nonlocal stuck_bug_flagged_once
        armed_c4 = int(state.get("armedC4") or 0)
        if intent.want_detonate or armed_c4 > 0:
            return "Call detonate_armed_c4."

        targets = [t for t in (state.get("targets") or []) if not t.get("secured")]
        if not targets:
            return "Call head_to_escape."

        if stuck_steps >= 2:
            if breach_attempts == 0:
                return 'Call breach_obstacle with tool_name="c4".'
            if breach_attempts == 1:
                return 'Call breach_obstacle with tool_name="shotgun".'
            if breach_attempts == 2:
                return 'Call breach_obstacle with tool_name="sledge".'
            if not stuck_bug_flagged_once:
                stuck_bug_flagged_once = True
                # No numeric coordinates — verified 100% call rate on Needle 3!
                return 'Call flag_bug with reason="player stuck at gate barrier".'
            # Rotate to another breach tool / target after flagging once
            tool_choice = "shotgun" if breach_attempts % 2 == 1 else "c4"
            return f'Call breach_obstacle with tool_name="{tool_choice}".'

        best = pick_best_target(state, unreachable_targets)
        label = best["label"] if best else "MARINE SERVER"
        return f'Call goto_target with target_label="{label}".'

    print("[harness] Initializing Boss (Needle 3, 5 goal tools)...", flush=True)
    t_needle = time.perf_counter()
    needle = cactus.Needle(
        tools=[goto_target, breach_obstacle, detonate_armed_c4, head_to_escape, flag_bug],
        system=BOSS_SYSTEM_PROMPT,
        stateless=True,
    )
    needle_init_ms = (time.perf_counter() - t_needle) * 1000.0
    print(f"[harness] Needle 3 ready in {needle_init_ms:.0f} ms", flush=True)

    run_start_t = time.perf_counter()
    final_state: dict[str, Any] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=[
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-unsafe-swiftshader",
                "--ignore-gpu-blocklist",
            ],
        )
        context = browser.new_context(viewport=VIEWPORT)
        page = context.new_page()
        page_ref["page"] = page

        page.on(
            "console",
            lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
        )
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        print(f"[harness] Opening {GAME_URL} ...", flush=True)
        page.goto(GAME_URL, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_function("() => Boolean(window.__breakdown && window.__GAME_DEBUG__)", timeout=20000)
        wait_frames(page, 2)

        page.evaluate("() => window.__breakdown.startGame('heist')")
        wait_frames(page, 2)

        start_shot = save_shot("step_00_start.png")
        current_state = get_state(page)
        final_state = current_state
        min_z_reached = float(current_state["playerPos"]["z"])
        positions_visited.append(dict(current_state["playerPos"]))
        print(
            f"[harness] Started heist: pos={current_state['playerPos']} yaw={current_state['yaw']} "
            f"pitch={current_state['pitch']} fps={current_state['fps']}",
            flush=True,
        )

        # Mirage check 1: start frame
        run_mirage_check("start", start_shot)

        for step in range(1, MAX_HANDS_STEPS + 1):
            elapsed_s = time.perf_counter() - run_start_t
            if elapsed_s >= MAX_WALL_S:
                print(f"[harness] Reached wall-clock cap ({elapsed_s:.1f}s), stopping.", flush=True)
                break

            current_step = step
            t_step_start = time.perf_counter()

            current_state = get_state(page)
            final_state = current_state
            pos_before = dict(current_state["playerPos"])
            min_z_reached = min(min_z_reached, float(pos_before["z"]))
            if not gate_cleared and float(pos_before["z"]) < 30.8:
                gate_cleared = True
                print(f"  [GATE CLEARED] step={step} z={pos_before['z']:.2f}!", flush=True)

            if current_state.get("phase") in ("escaped", "failed"):
                print(f"[harness] Ending run at step {step}: phase={current_state.get('phase')}", flush=True)
                break

            # Deterministic NaN check
            if has_nan(current_state):
                nan_detected = True
                shot = save_shot(f"bug_nan_step_{step:02d}.png")
                visual = run_mirage_check("nan_bug", shot)
                bugs_flagged.append({
                    "step": step,
                    "source": "deterministic",
                    "reason": "Non-finite/NaN value detected in playerPos/velocity/rotation",
                    "screenshot": str(shot),
                    "state": current_state,
                    "mirage": visual,
                })
                break

            # Periodic Mirage screenshot check (~every 12s after previous check finished)
            mirage_ran = False
            if (time.perf_counter() - last_mirage_end_t) >= MIRAGE_INTERVAL_S:
                shot = save_shot(f"step_{step:02d}.png")
                run_mirage_check(f"step_{step:02d}", shot)
                mirage_ran = True

            # --- BOSS wake-up check (only on needs_replan or every >= BOSS_HEARTBEAT_S) ---
            now_t = time.perf_counter()
            boss_ran = False
            boss_reason = ""
            if intent.needs_replan or (now_t - last_boss_t) >= BOSS_HEARTBEAT_S:
                boss_ran = True
                boss_reason = f"replan({intent.reason})" if intent.needs_replan else "heartbeat"
                directive = build_boss_directive(current_state)
                t_b0 = time.perf_counter()
                resp = needle.complete(directive, max_new_tokens=64)
                b_ms = (time.perf_counter() - t_b0) * 1000.0
                boss_times_ms.append(b_ms)
                last_boss_t = time.perf_counter()

                calls = resp.get("function_calls") or []
                call_summary = "NO_CALL"
                exec_res: dict[str, Any] | None = None
                if calls:
                    fn_name = str(calls[0].get("name"))
                    fn_args = calls[0].get("arguments") or {}
                    call_summary = f"{fn_name}({json.dumps(fn_args)})"
                    handler = boss_dispatch.get(fn_name)
                    if handler is not None:
                        exec_res = handler(**fn_args)
                    else:
                        exec_res = {"error": f"unknown boss tool: {fn_name}"}
                else:
                    no_call_steps.append(step)
                    intent.needs_replan = False

                boss_calls.append({
                    "step": step,
                    "trigger": boss_reason,
                    "latency_ms": round(b_ms, 1),
                    "directive": directive,
                    "call": call_summary,
                    "confidence": resp.get("confidence"),
                    "intent_after": asdict(intent),
                    "error": resp.get("error"),
                })
                print(
                    f"  [BOSS #{len(boss_calls)}] ({b_ms:.0f} ms) {boss_reason} -> {call_summary}",
                    flush=True,
                )

            # --- HANDS fast reflex execution (zero AI calls!) ---
            hands_action = "none"
            nearby = current_state.get("nearbyTarget")
            armed_c4 = int(current_state.get("armedC4") or 0)
            aim = current_state.get("aimHit")
            aim_dist = float(aim["distance"]) if isinstance(aim, dict) and aim.get("distance") is not None else 999.0

            if nearby:
                # Reflex 1: grab immediately with KeyE!
                grab_attempts += 1
                before_sec = int(current_state.get("targetsSecured") or 0)
                page.keyboard.press("KeyE")
                wait_frames(page, 2)
                after_sec = int(get_state(page).get("targetsSecured") or 0)
                if after_sec > before_sec:
                    grab_successes += 1
                hands_action = f"grab_E({nearby}, ok={after_sec > before_sec})"
                intent.needs_replan = True
                intent.reason = f"grabbed {nearby}"
                stuck_steps = 0

            elif intent.want_detonate or (armed_c4 > 0 and intent.mode == "detonate_armed_c4"):
                # Reflex 2: back up safely then press Q to detonate!
                if backup_steps_for_c4 == 0 and aim_dist < 3.0:
                    hold_key_frames(page, "KeyS", 5)
                    backup_steps_for_c4 += 1
                    hands_action = "backup_for_c4(5f)"
                else:
                    voxels_before_detonate = int(current_state.get("voxelsBroken") or 0)
                    page.keyboard.press("KeyQ")
                    wait_frames(page, 4)
                    c4_detonated_ok = True
                    v_after = int(get_state(page).get("voxelsBroken") or 0)
                    delta_v = v_after - voxels_before_detonate
                    c4_voxels_broken = max(c4_voxels_broken, delta_v)
                    hands_action = f"detonate_Q(+{delta_v}vox)"
                    breaches_performed.append({
                        "step": step,
                        "tool": "c4_detonate",
                        "voxels_delta": delta_v,
                        "pos": pos_before,
                    })
                    backup_steps_for_c4 = 0
                    intent.want_detonate = False
                    intent.mode = "goto_target"
                    intent.needs_replan = True
                    intent.reason = "c4 detonated"
                    stuck_steps = 0
                    # Push forward after clearing barrier!
                    set_pitch(page, -0.02)
                    hold_key_frames(page, "KeyW", 4, sprint=True)

            elif intent.mode == "breach_obstacle":
                # Reflex 3: aim at barrier/wall height, equip tool, fire/throw, then jump forward!
                tool = intent.tool
                breach_attempts += 1
                select_tool_key(page, tool)
                if tool not in tools_selected:
                    tools_selected.append(tool)
                v_before = int(current_state.get("voxelsBroken") or 0)

                # Aim slightly down so chest-height barrier arms (~y=3.9-4.2 vs eye=4.25) are dead-center!
                pitch_now = set_pitch(page, -0.18 if float(pos_before["z"]) > 30.5 else -0.08)

                if tool == "c4":
                    fire_primary(page, hold_frames=1, cooldown_frames=2)
                    hold_key_frames(page, "KeyS", 5)
                    backup_steps_for_c4 = 1
                    intent.want_detonate = True
                    intent.mode = "detonate_armed_c4"
                    intent.needs_replan = True
                    intent.reason = "c4 placed"
                    hands_action = f"breach_place_c4(pitch={pitch_now:.2f})"
                else:
                    # Shotgun / sledge: blast obstacle 3x, restore level pitch, jump + sprint forward!
                    for _ in range(3):
                        fire_primary(page, hold_frames=1, cooldown_frames=2)
                    set_pitch(page, -0.02)
                    hold_key_frames(page, "KeyW", 4, sprint=True, jump=True)
                    v_after = int(get_state(page).get("voxelsBroken") or 0)
                    delta_v = v_after - v_before
                    breaches_performed.append({
                        "step": step,
                        "tool": tool,
                        "voxels_delta": delta_v,
                        "pos": pos_before,
                        "pitch": round(pitch_now, 2),
                    })
                    hands_action = f"breach_{tool}(+{delta_v}vox,jumpW)"
                    intent.mode = "goto_target"
                    intent.needs_replan = True
                    intent.reason = f"breach {tool} done"
                    stuck_steps = 0

            elif intent.mode in ("goto_target", "head_to_escape"):
                # Reflex 4: steer yaw with rAF-paced Arrow keys + sprint forward + jump rubble
                if intent.mode == "head_to_escape":
                    goal = current_state.get("escapePos")
                    goal_label = "ESCAPE BOAT"
                elif float(pos_before["z"]) > GATE_BARRIER_Z:
                    # Route cleanly through the main gate barrier first
                    goal = GATE_WAYPOINT
                    goal_label = "MAIN GATE"
                else:
                    t_obj = find_target_by_label(current_state, intent.target_label)
                    if t_obj is None:
                        t_obj = pick_best_target(current_state, unreachable_targets)
                    goal = t_obj
                    goal_label = t_obj["label"] if t_obj else "ESCAPE BOAT"

                if goal:
                    yaw_now = float(current_state.get("yaw") or 0.0)
                    bearing, h_dist = bearing_to_point(pos_before, yaw_now, goal)

                    # Restore near-level pitch for navigation
                    if abs(float(current_state.get("pitch") or 0.0)) > 0.14:
                        set_pitch(page, -0.02)

                    turn_note = ""
                    if abs(bearing) > 0.15:
                        t_dir: Literal["left", "right"] = "right" if bearing > 0 else "left"
                        # PlayerController turnSpeed = 2.0 rad/s * 0.05s dt = 0.10 rad/rAF
                        n_turn = max(1, min(6, round(abs(bearing) / 0.10)))
                        b_yaw, a_yaw, d_yaw = look_by_arrow(page, t_dir, n_turn)
                        look_events.append({
                            "step": step,
                            "direction": t_dir,
                            "frames": n_turn,
                            "yaw_before": round(b_yaw, 3),
                            "yaw_after": round(a_yaw, 3),
                            "yaw_delta": round(d_yaw, 3),
                        })
                        turn_note = f"look_{t_dir}({n_turn}f,Δy={d_yaw:+.2f})+"
                        # Refresh yaw/bearing after turn; advance immediately if mostly aligned
                        yaw_after_turn = a_yaw
                        bearing, h_dist = bearing_to_point(pos_before, yaw_after_turn, goal)

                    if abs(bearing) <= 0.65:
                        sprint = h_dist > 3.2
                        hold_key_frames(page, "KeyW", 4, sprint=sprint)
                        hands_action = f"{turn_note}moveW(4f,{goal_label}@{h_dist:.1f}m)"
                    else:
                        hands_action = f"{turn_note}turning({goal_label})"

                    # Check progress right away — auto-jump low rubble if stalled
                    mid_state = get_state(page)
                    moved_try = dist_xz(pos_before, mid_state["playerPos"])
                    if abs(bearing) <= 0.65 and moved_try < 0.25:
                        hold_key_frames(page, "KeyW", 3, sprint=True, jump=True)
                        hands_action += "+jumpW"
                        mid_state = get_state(page)
                        moved_try = dist_xz(pos_before, mid_state["playerPos"])

                    if abs(bearing) <= 0.65 and h_dist < 2.2 and not mid_state.get("nearbyTarget"):
                        if goal_label not in ("MAIN GATE", "ESCAPE BOAT"):
                            unreachable_targets.add(goal_label)
                            intent.needs_replan = True
                            intent.reason = f"{goal_label} out of reach vertically"
                    elif abs(bearing) <= 0.65 and moved_try < 0.18:
                        stuck_steps += 1
                        stuck_events += 1
                        if stuck_steps >= 2:
                            intent.needs_replan = True
                            intent.reason = "stuck at obstacle"
                    else:
                        stuck_steps = 0
                        if float(mid_state["playerPos"]["z"]) < 30.8 and not gate_cleared:
                            gate_cleared = True
                            intent.needs_replan = True
                            intent.reason = "cleared gate barrier"
                else:
                    intent.needs_replan = True
                    intent.reason = "no active goal"

            post_state = get_state(page)
            final_state = post_state
            moved_m = dist_3d(pos_before, post_state["playerPos"])
            if moved_m >= 0.05:
                positions_visited.append(dict(post_state["playerPos"]))
                stuck_bug_flagged_once = False
            min_z_reached = min(min_z_reached, float(post_state["playerPos"]["z"]))
            if not gate_cleared and float(post_state["playerPos"]["z"]) < 30.8:
                gate_cleared = True
                print(f"  [GATE CLEARED] step={step} z={post_state['playerPos']['z']:.2f}!", flush=True)

            step_ms = (time.perf_counter() - t_step_start) * 1000.0
            hands_times_ms.append(step_ms)

            best_after = pick_best_target(post_state, unreachable_targets)
            nearest_str = f"{best_after['label']}@{best_after['dist']:.1f}m" if best_after else "DONE"
            print(
                f"[step {step:02d}/{MAX_HANDS_STEPS}] {step_ms:5.0f}ms | "
                f"pos=({post_state['playerPos']['x']:.1f},{post_state['playerPos']['y']:.1f},{post_state['playerPos']['z']:.1f}) "
                f"yaw={post_state['yaw']:.2f} {nearest_str} | "
                f"brk={post_state['voxelsBroken']} dmg=${post_state['damageCost']} "
                f"c4={post_state['armedC4']} tgt={post_state['targetsSecured']}/3 stk={stuck_steps} "
                f"{'BOSS ' if boss_ran else ''}| {hands_action}",
                flush=True,
            )

            hands_records.append({
                "step": step,
                "step_ms": round(step_ms, 1),
                "boss_ran": boss_ran,
                "mirage_ran": mirage_ran,
                "intent_mode": intent.mode,
                "intent_target": intent.target_label,
                "hands_action": hands_action,
                "moved_m": round(moved_m, 3),
                "stuck_steps": stuck_steps,
                "pos_after": post_state["playerPos"],
                "yaw_after": post_state["yaw"],
                "pitch_after": post_state["pitch"],
                "tool_after": TOOL_NAMES.get(post_state.get("activeTool", 0)),
                "voxelsBroken": post_state["voxelsBroken"],
                "damageCost": post_state["damageCost"],
                "targetsSecured": post_state["targetsSecured"],
                "armedC4": post_state["armedC4"],
                "fps": post_state["fps"],
            })

            if post_state.get("phase") in ("escaped", "failed"):
                print(f"[harness] Reached end state: {post_state.get('phase')}", flush=True)
                break

        final_shot = save_shot("step_final.png")
        final_state = get_state(page)
        run_mirage_check("final", final_shot)

        browser.close()

    needle.close()
    total_runtime_s = time.perf_counter() - run_start_t

    avg_boss_ms = sum(boss_times_ms) / len(boss_times_ms) if boss_times_ms else 0.0
    avg_step_ms = sum(hands_times_ms) / len(hands_times_ms) if hands_times_ms else 0.0
    avg_mirage_ms = sum(mirage_times_ms) / len(mirage_times_ms) if mirage_times_ms else 0.0
    total_dist = sum(
        dist_3d(positions_visited[i - 1], positions_visited[i])
        for i in range(1, len(positions_visited))
    )
    yaw_changes_verified = sum(1 for e in look_events if abs(float(e["yaw_delta"])) >= 0.02)

    report = {
        "architecture": "boss_hands_sticky_note",
        "game_url": GAME_URL,
        "hands_steps_completed": len(hands_records),
        "max_hands_steps": MAX_HANDS_STEPS,
        "boss_calls_count": len(boss_calls),
        "total_runtime_s": round(total_runtime_s, 2),
        "cactus_version": getattr(cactus, "__version__", "unknown"),
        "init_timings_ms": {
            "mirage_init_ms": round(mirage_init_ms, 1),
            "needle_init_ms": round(needle_init_ms, 1),
        },
        "avg_timings_ms": {
            "boss_needle_call_ms": round(avg_boss_ms, 1),
            "hands_step_avg_ms": round(avg_step_ms, 1),
            "mirage_call_ms": round(avg_mirage_ms, 1),
        },
        "summary": {
            "final_phase": final_state.get("phase"),
            "final_pos": final_state.get("playerPos"),
            "min_z_reached": round(min_z_reached, 2),
            "gate_barrier_cleared": gate_cleared,
            "total_distance_moved_m": round(total_dist, 2),
            "unique_positions_sampled": len(positions_visited),
            "boss_calls_count": len(boss_calls),
            "no_call_steps": no_call_steps,
            "look_calls": len(look_events),
            "yaw_changes_verified": yaw_changes_verified,
            "breaches_performed": len(breaches_performed),
            "tools_selected": tools_selected,
            "c4_detonated": c4_detonated_ok,
            "c4_voxels_broken": c4_voxels_broken,
            "grab_attempts": grab_attempts,
            "grab_successes": grab_successes,
            "targets_secured": final_state.get("targetsSecured"),
            "targets_final": final_state.get("targets"),
            "voxels_broken": final_state.get("voxelsBroken"),
            "damage_cost": final_state.get("damageCost"),
            "armed_c4": final_state.get("armedC4"),
            "stuck_events": stuck_events,
            "nan_detected": nan_detected,
        },
        "boss_calls": boss_calls,
        "look_events": look_events,
        "breaches_performed": breaches_performed,
        "bugs_flagged": bugs_flagged,
        "mirage_notes": mirage_notes,
        "mirage_errors": mirage_errors,
        "console_errors": console_errors,
        "page_errors": page_errors,
        "screenshots": screenshots,
        "steps": hands_records,
    }

    report_path = ARTIFACTS_DIR / "report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\n[harness] DONE in {total_runtime_s:.1f}s -> {report_path}", flush=True)
    print(
        f"[harness] Hands steps: {len(hands_records)} ({avg_step_ms:.0f} ms/step) | "
        f"Boss calls: {len(boss_calls)} ({avg_boss_ms:.0f} ms/call) | "
        f"Mirage calls: {len(mirage_times_ms)} ({avg_mirage_ms:.0f} ms/call)",
        flush=True,
    )
    print(
        f"[harness] Distance: {total_dist:.2f}m | min_z={min_z_reached:.2f} | "
        f"Gate cleared: {gate_cleared} | Look verified: {yaw_changes_verified}/{len(look_events)} | "
        f"NO_CALL: {no_call_steps}",
        flush=True,
    )
    print(
        f"[harness] Breaches: {len(breaches_performed)} | C4: {c4_detonated_ok} (+{c4_voxels_broken}vox) | "
        f"Total broken: {final_state.get('voxelsBroken')} | Damage: ${final_state.get('damageCost')} | "
        f"Targets: {final_state.get('targetsSecured')}/3",
        flush=True,
    )
    print(
        f"[harness] Bugs: {len(bugs_flagged)} | Console errors: {len(console_errors)} | Page errors: {len(page_errors)}",
        flush=True,
    )
    return report


if __name__ == "__main__":
    run_playtest()
