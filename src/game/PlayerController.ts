import * as THREE from 'three';
import { VOXEL_SIZE, WATER_LEVEL_VOX, WORLD_X, WORLD_Z } from '../core/types';
import { VoxelWorld } from '../voxel/VoxelWorld';
import { SoundEngine } from '../core/audio';

/**
 * Responsive first-person controller with:
 *  - Pointer Lock look + seamless click-drag fallback (so embedded viewers work effortlessly)
 *  - Smooth WASD movement, sprint (Shift), crouch (C), jump (Space)
 *  - Voxel AABB collision resolution with automatic single-voxel step-up for stairs/curbs
 *  - Subtle walking head-bob and landing/explosion camera shake
 */
export class PlayerController {
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;
  public pitch = 0;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly world: VoxelWorld;
  private readonly audio: SoundEngine;
  private readonly keys = new Set<string>();

  private grounded = false;
  private crouching = false;
  private currentEyeHeight = 1.62;
  private bobTimer = 0;
  private stepTimer = 0;
  private shakeIntensity = 0;
  private pointerLocked = false;
  private draggingLook = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private enabled = false;

  // Multi-touch input state
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchSprint = false;
  private touchCrouch = false;
  private touchJump = false;

  private readonly radius = 0.34;
  private readonly standHeight = 1.78;
  private readonly crouchHeight = 1.05;

  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly domElement: HTMLElement;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onPointerLockChangeBound: () => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    world: VoxelWorld,
    audio: SoundEngine
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.world = world;
    this.audio = audio;

    this.onKeyDownBound = (e) => {
      if (e.code === 'Space' && this.enabled) e.preventDefault();
      this.keys.add(e.code);
    };
    this.onKeyUpBound = (e) => {
      this.keys.delete(e.code);
    };
    this.onMouseMoveBound = (e) => {
      if (!this.enabled) return;
      if (this.pointerLocked) {
        this.yaw -= e.movementX * 0.0022;
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0022, -1.48, 1.48);
      } else if (this.draggingLook) {
        const dx = e.clientX - this.lastMouseX;
        const dy = e.clientY - this.lastMouseY;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.yaw -= dx * 0.0042;
        this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0042, -1.48, 1.48);
      }
    };
    this.onMouseDownBound = (e) => {
      if (!this.enabled) return;
      if (e.button === 1 || (e.button === 2 && !this.pointerLocked)) {
        this.draggingLook = true;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }
    };
    this.onMouseUpBound = (e) => {
      if (e.button === 1 || e.button === 2) {
        this.draggingLook = false;
      }
    };
    this.onPointerLockChangeBound = () => {
      this.pointerLocked = document.pointerLockElement === this.domElement;
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    this.domElement.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);
  }

  public setTouchMove(x: number, y: number): void {
    this.touchMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public setTouchSprint(active: boolean): void {
    this.touchSprint = active;
  }

  public setTouchCrouch(active: boolean): void {
    this.touchCrouch = active;
  }

  public setTouchJump(active: boolean): void {
    this.touchJump = active;
  }

  public addTouchLook(dx: number, dy: number): void {
    if (!this.enabled) return;
    const sens = 0.0052;
    this.yaw -= dx * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sens, -1.48, 1.48);
  }

  public clearTouchInputs(): void {
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchSprint = false;
    this.touchCrouch = false;
    this.touchJump = false;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.draggingLook = false;
      this.clearTouchInputs();
      if (document.pointerLockElement === this.domElement) {
        document.exitPointerLock();
      }
    }
  }

  public requestPointerLock(): void {
    if (!this.enabled) return;
    try {
      this.domElement.requestPointerLock?.();
    } catch {
      // Silently fall back to drag look if sandbox restricts pointer lock
    }
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public isGrounded(): boolean {
    return this.grounded;
  }

  public isCrouching(): boolean {
    return this.crouching;
  }

  public spawn(x: number, y: number, z: number, yaw = 0, pitch = -0.04): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = pitch;
    this.grounded = false;
    this.crouching = false;
    this.currentEyeHeight = 1.58;
    this.bobTimer = 0;
    this.stepTimer = 0;
    this.draggingLook = false;
    this.clearTouchInputs();
    this.shakeIntensity = 0;
    this.syncCamera(0);
  }

  public addShake(amount: number): void {
    this.shakeIntensity = Math.min(1.4, this.shakeIntensity + amount);
  }

  public getLookDirection(target = new THREE.Vector3()): THREE.Vector3 {
    this.camera.getWorldDirection(target);
    return target.normalize();
  }

  public getEyePosition(target = new THREE.Vector3()): THREE.Vector3 {
    return target.copy(this.camera.position);
  }

  public update(dt: number): void {
    if (!this.enabled) return;

    // Arrow key look support for accessibility / keyboard-only play
    const turnSpeed = 2.0;
    if (this.keys.has('ArrowLeft')) this.yaw += turnSpeed * dt;
    if (this.keys.has('ArrowRight')) this.yaw -= turnSpeed * dt;
    if (this.keys.has('ArrowUp')) this.pitch = Math.min(1.48, this.pitch + turnSpeed * 0.7 * dt);
    if (this.keys.has('ArrowDown')) this.pitch = Math.max(-1.48, this.pitch - turnSpeed * 0.7 * dt);

    this.crouching = this.touchCrouch || this.keys.has('KeyC') || this.keys.has('ControlLeft');
    const sprinting =
      !this.crouching &&
      (this.touchSprint || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    const maxSpeed = this.crouching ? 3.2 : sprinting ? 8.2 : 5.4;

    const keyZ = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const keyX = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const moveZ = THREE.MathUtils.clamp(keyZ + this.touchMoveY, -1, 1);
    const moveX = THREE.MathUtils.clamp(keyX + this.touchMoveX, -1, 1);

    this.forwardVec.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.rightVec.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const wish = new THREE.Vector3()
      .addScaledVector(this.forwardVec, moveZ)
      .addScaledVector(this.rightVec, moveX);
    if (wish.lengthSq() > 1) wish.normalize();

    const accel = this.grounded ? 14.0 : 4.5;
    this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, wish.x * maxSpeed, Math.min(1, accel * dt));
    this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, wish.z * maxSpeed, Math.min(1, accel * dt));

    // Jump & buoyant water hop
    const inWater = this.position.y < WATER_LEVEL_VOX * VOXEL_SIZE - 0.15;
    if ((this.keys.has('Space') || this.touchJump) && (this.grounded || inWater)) {
      this.velocity.y = inWater ? 4.8 : 7.6;
      this.grounded = false;
    }

    // Gravity / water buoyancy
    this.velocity.y += (inWater ? -6.5 : -20.5) * dt;
    if (inWater && this.velocity.y < -2.2) this.velocity.y = -2.2;

    const height = this.crouching ? this.crouchHeight : this.standHeight;
    this.moveAxis('x', this.velocity.x * dt, height);
    this.moveAxis('z', this.velocity.z * dt, height);
    this.moveAxis('y', this.velocity.y * dt, height);

    // Clamp cleanly inside world boundaries
    const maxW = WORLD_X * VOXEL_SIZE - 1.2;
    const maxD = WORLD_Z * VOXEL_SIZE - 1.2;
    this.position.x = THREE.MathUtils.clamp(this.position.x, 1.2, maxW);
    this.position.z = THREE.MathUtils.clamp(this.position.z, 1.2, maxD);

    // Head bob & footsteps
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && horizSpeed > 0.6) {
      const rate = sprinting ? 12.5 : 8.5;
      this.bobTimer += dt * rate;
      this.stepTimer -= dt;
      if (this.stepTimer <= 0) {
        this.stepTimer = sprinting ? 0.31 : 0.45;
        this.audio.playFootstep(sprinting);
      }
    } else {
      this.bobTimer = 0;
    }

    const targetEye = this.crouching ? 0.94 : 1.58;
    this.currentEyeHeight = THREE.MathUtils.lerp(this.currentEyeHeight, targetEye, Math.min(1, dt * 11));
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.8);

    this.syncCamera(horizSpeed);
  }

  private moveAxis(axis: 'x' | 'y' | 'z', delta: number, height: number): void {
    if (Math.abs(delta) < 1e-6) return;
    const oldVal = this.position[axis];
    this.position[axis] += delta;

    if (!this.collides(height)) {
      if (axis === 'y' && delta < 0) this.grounded = false;
      return;
    }

    // Automatic single-voxel step-up for stairs, curbs, and low planks
    if (axis !== 'y' && this.grounded) {
      const oldY = this.position.y;
      this.position.y += VOXEL_SIZE * 1.12;
      if (!this.collides(height)) {
        return;
      }
      this.position.y = oldY;
    }

    this.position[axis] = oldVal;
    if (axis === 'y') {
      if (delta < 0) this.grounded = true;
      this.velocity.y = 0;
    } else {
      this.velocity[axis] = 0;
    }
  }

  private collides(height: number): boolean {
    const minX = Math.floor((this.position.x - this.radius) / VOXEL_SIZE);
    const maxX = Math.floor((this.position.x + this.radius) / VOXEL_SIZE);
    const minY = Math.floor((this.position.y + 0.03) / VOXEL_SIZE);
    const maxY = Math.floor((this.position.y + height) / VOXEL_SIZE);
    const minZ = Math.floor((this.position.z - this.radius) / VOXEL_SIZE);
    const maxZ = Math.floor((this.position.z + this.radius) / VOXEL_SIZE);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (this.world.isSolid(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  private syncCamera(horizSpeed: number): void {
    const bobAmount = this.grounded ? Math.min(1, horizSpeed / 6) * 0.045 : 0;
    const bobY = Math.sin(this.bobTimer) * bobAmount;
    const bobRight = Math.cos(this.bobTimer * 0.5) * bobAmount * 0.55;

    const shake = this.shakeIntensity * this.shakeIntensity * 0.22;
    const sRight = (Math.random() - 0.5) * shake;
    const sUp = (Math.random() - 0.5) * shake;

    this.rightVec.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    this.camera.position.set(
      this.position.x + this.rightVec.x * (bobRight + sRight),
      this.position.y + this.currentEyeHeight + bobY + sUp,
      this.position.z + this.rightVec.z * (bobRight + sRight)
    );

    const euler = new THREE.Euler(
      this.pitch + (Math.random() - 0.5) * shake * 0.25,
      this.yaw + (Math.random() - 0.5) * shake * 0.25,
      0,
      'YXZ'
    );
    this.camera.quaternion.setFromEuler(euler);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    this.domElement.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
  }
}
