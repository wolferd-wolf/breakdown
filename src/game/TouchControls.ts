export interface TouchControlsCallbacks {
  onMove: (x: number, y: number) => void;
  onLook: (dx: number, dy: number) => void;
  onSprint: (active: boolean) => void;
  onCrouch: (active: boolean) => void;
  onJump: (active: boolean) => void;
  onFireDown: () => void;
  onFireUp: () => void;
  onGrab: () => void;
  onDetonate: () => void;
  onCancelPlank: () => void;
}

/**
 * Multi-touch FPS overlay controller using Pointer Events with independent
 * pointerId tracking so players can move, aim, jump, and fire simultaneously.
 */
export class TouchControls {
  public enabled: boolean;

  private readonly root: HTMLElement;
  private readonly lookZone: HTMLElement;
  private readonly joyZone: HTMLElement;
  private readonly joyBase: HTMLElement;
  private readonly joyKnob: HTMLElement;

  private readonly btnFire: HTMLButtonElement;
  private readonly btnJump: HTMLButtonElement;
  private readonly btnCrouch: HTMLButtonElement;
  private readonly btnSprint: HTMLButtonElement;
  private readonly btnGrab: HTMLButtonElement;
  private readonly btnDetonate: HTMLButtonElement;
  private readonly btnCancel: HTMLButtonElement;

  private readonly cb: TouchControlsCallbacks;

  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private firePointerId: number | null = null;
  private jumpPointerId: number | null = null;

  private sprintActive = false;
  private crouchActive = false;

  private readonly maxRadius = 46;
  private readonly cleanupFns: Array<() => void> = [];

  constructor(cb: TouchControlsCallbacks) {
    this.cb = cb;
    this.enabled = TouchControls.detectTouchDevice();

    this.root = this.el('touch-controls');
    this.lookZone = this.el('touch-look-zone');
    this.joyZone = this.el('touch-joystick-zone');
    this.joyBase = this.el('touch-joystick-base');
    this.joyKnob = this.el('touch-joystick-knob');

    this.btnFire = this.el('btn-touch-fire') as HTMLButtonElement;
    this.btnJump = this.el('btn-touch-jump') as HTMLButtonElement;
    this.btnCrouch = this.el('btn-touch-crouch') as HTMLButtonElement;
    this.btnSprint = this.el('btn-touch-sprint') as HTMLButtonElement;
    this.btnGrab = this.el('btn-touch-grab') as HTMLButtonElement;
    this.btnDetonate = this.el('btn-touch-detonate') as HTMLButtonElement;
    this.btnCancel = this.el('btn-touch-cancel') as HTMLButtonElement;

    this.bindJoystick();
    this.bindLookZone();
    this.bindButtons();
  }

  public static detectTouchDevice(): boolean {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    return coarse || 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetStates();
      this.root.classList.add('hidden');
    }
  }

  public sync(
    visible: boolean,
    opts: { canGrab: boolean; c4Armed: number; plankAnchorActive: boolean }
  ): void {
    const show = this.enabled && visible;
    this.root.classList.toggle('hidden', !show);
    if (!show) {
      this.resetStates();
      return;
    }

    this.btnGrab.classList.toggle('hidden', !opts.canGrab);
    this.btnDetonate.classList.toggle('hidden', opts.c4Armed <= 0);
    this.btnCancel.classList.toggle('hidden', !opts.plankAnchorActive);
  }

  private resetStates(): void {
    this.joyPointerId = null;
    this.lookPointerId = null;
    this.firePointerId = null;
    this.jumpPointerId = null;
    this.sprintActive = false;
    this.crouchActive = false;

    this.joyKnob.style.transform = 'translate(0px, 0px)';
    this.joyBase.classList.remove('active');
    this.btnFire.classList.remove('active');
    this.btnJump.classList.remove('active');
    this.btnSprint.classList.remove('active');
    this.btnCrouch.classList.remove('active');
    this.btnSprint.setAttribute('aria-pressed', 'false');
    this.btnCrouch.setAttribute('aria-pressed', 'false');

    this.cb.onMove(0, 0);
    this.cb.onSprint(false);
    this.cb.onCrouch(false);
    this.cb.onJump(false);
    this.cb.onFireUp();
  }

  private bindJoystick(): void {
    const onDown = (e: PointerEvent): void => {
      if (!this.enabled || this.joyPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      this.joyPointerId = e.pointerId;
      this.joyZone.setPointerCapture?.(e.pointerId);

      const rect = this.joyBase.getBoundingClientRect();
      this.joyOriginX = rect.left + rect.width * 0.5;
      this.joyOriginY = rect.top + rect.height * 0.5;
      this.joyBase.classList.add('active');
      updateStick(e.clientX, e.clientY);
    };

    const updateStick = (clientX: number, clientY: number): void => {
      const dx = clientX - this.joyOriginX;
      const dy = clientY - this.joyOriginY;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(dist, this.maxRadius);
      const angle = dist > 0.001 ? Math.atan2(dy, dx) : 0;
      const kx = Math.cos(angle) * clamped;
      const ky = Math.sin(angle) * clamped;
      this.joyKnob.style.transform = `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px)`;

      // Slight deadzone avoids drift
      const nx = Math.abs(kx / this.maxRadius) < 0.08 ? 0 : kx / this.maxRadius;
      const ny = Math.abs(ky / this.maxRadius) < 0.08 ? 0 : -ky / this.maxRadius;
      this.cb.onMove(nx, ny);
    };

    const onMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    };

    const onEnd = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.joyKnob.style.transform = 'translate(0px, 0px)';
      this.joyBase.classList.remove('active');
      this.cb.onMove(0, 0);
    };

    this.listen(this.joyZone, 'pointerdown', onDown);
    this.listen(this.joyZone, 'pointermove', onMove);
    this.listen(this.joyZone, 'pointerup', onEnd);
    this.listen(this.joyZone, 'pointercancel', onEnd);
  }

  private bindLookZone(): void {
    const onDown = (e: PointerEvent): void => {
      if (!this.enabled || this.lookPointerId !== null) return;
      e.preventDefault();
      this.lookPointerId = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.lookZone.setPointerCapture?.(e.pointerId);
    };

    const onMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.lookPointerId) return;
      e.preventDefault();
      const dx = e.clientX - this.lookLastX;
      const dy = e.clientY - this.lookLastY;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.cb.onLook(dx, dy);
    };

    const onEnd = (e: PointerEvent): void => {
      if (e.pointerId !== this.lookPointerId) return;
      this.lookPointerId = null;
    };

    this.listen(this.lookZone, 'pointerdown', onDown);
    this.listen(this.lookZone, 'pointermove', onMove);
    this.listen(this.lookZone, 'pointerup', onEnd);
    this.listen(this.lookZone, 'pointercancel', onEnd);
  }

  private bindButtons(): void {
    // Primary USE / FIRE button (supports tap & hold for blowtorch)
    const onFireDown = (e: PointerEvent): void => {
      if (!this.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.firePointerId = e.pointerId;
      this.btnFire.setPointerCapture?.(e.pointerId);
      this.btnFire.classList.add('active');
      this.cb.onFireDown();
    };
    const onFireEnd = (e: PointerEvent): void => {
      if (e.pointerId !== this.firePointerId) return;
      this.firePointerId = null;
      this.btnFire.classList.remove('active');
      this.cb.onFireUp();
    };
    this.listen(this.btnFire, 'pointerdown', onFireDown);
    this.listen(this.btnFire, 'pointerup', onFireEnd);
    this.listen(this.btnFire, 'pointercancel', onFireEnd);

    // JUMP button
    const onJumpDown = (e: PointerEvent): void => {
      if (!this.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.jumpPointerId = e.pointerId;
      this.btnJump.setPointerCapture?.(e.pointerId);
      this.btnJump.classList.add('active');
      this.cb.onJump(true);
    };
    const onJumpEnd = (e: PointerEvent): void => {
      if (e.pointerId !== this.jumpPointerId) return;
      this.jumpPointerId = null;
      this.btnJump.classList.remove('active');
      this.cb.onJump(false);
    };
    this.listen(this.btnJump, 'pointerdown', onJumpDown);
    this.listen(this.btnJump, 'pointerup', onJumpEnd);
    this.listen(this.btnJump, 'pointercancel', onJumpEnd);

    // SPRINT toggle
    const onSprint = (e: PointerEvent): void => {
      if (!this.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.sprintActive = !this.sprintActive;
      if (this.sprintActive && this.crouchActive) {
        this.crouchActive = false;
        this.btnCrouch.classList.remove('active');
        this.btnCrouch.setAttribute('aria-pressed', 'false');
        this.cb.onCrouch(false);
      }
      this.btnSprint.classList.toggle('active', this.sprintActive);
      this.btnSprint.setAttribute('aria-pressed', String(this.sprintActive));
      this.cb.onSprint(this.sprintActive);
    };
    this.listen(this.btnSprint, 'pointerdown', onSprint);

    // CROUCH toggle
    const onCrouch = (e: PointerEvent): void => {
      if (!this.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.crouchActive = !this.crouchActive;
      if (this.crouchActive && this.sprintActive) {
        this.sprintActive = false;
        this.btnSprint.classList.remove('active');
        this.btnSprint.setAttribute('aria-pressed', 'false');
        this.cb.onSprint(false);
      }
      this.btnCrouch.classList.toggle('active', this.crouchActive);
      this.btnCrouch.setAttribute('aria-pressed', String(this.crouchActive));
      this.cb.onCrouch(this.crouchActive);
    };
    this.listen(this.btnCrouch, 'pointerdown', onCrouch);

    // Contextual actions
    const onGrab = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.cb.onGrab();
    };
    this.listen(this.btnGrab, 'pointerdown', onGrab);

    const onDetonate = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.cb.onDetonate();
    };
    this.listen(this.btnDetonate, 'pointerdown', onDetonate);

    const onCancel = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.cb.onCancelPlank();
    };
    this.listen(this.btnCancel, 'pointerdown', onCancel);
  }

  private listen(
    target: HTMLElement,
    type: keyof HTMLElementEventMap,
    handler: (e: PointerEvent) => void
  ): void {
    const wrapped = handler as EventListener;
    target.addEventListener(type, wrapped, { passive: false });
    this.cleanupFns.push(() => target.removeEventListener(type, wrapped));
  }

  private el(id: string): HTMLElement {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing touch control element #${id}`);
    return node;
  }

  public dispose(): void {
    this.resetStates();
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns.length = 0;
  }
}
