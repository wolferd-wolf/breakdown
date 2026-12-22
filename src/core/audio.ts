/**
 * Procedural Web Audio synthesizer delivering tactile Teardown-style SFX:
 * material impacts, glass shatter, shotgun blast, explosions, C4 beep,
 * plank snap, footsteps, torch hiss, target pickup chime, and alarm siren.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private sirenTimer = 0;
  private pumpTimer: number | null = null;
  private torchNode: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private muted = false;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.45;
      this.masterGain.connect(this.ctx.destination);

      // Reusable 2-second white noise buffer
      const length = Math.floor(this.ctx.sampleRate * 2);
      const buf = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    } catch {
      this.ctx = null;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.45, this.ctx.currentTime, 0.04);
    }
  }

  private ready(): boolean {
    return !this.muted && this.ctx !== null && this.masterGain !== null && this.noiseBuffer !== null;
  }

  public playSledgeSwing(): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer!;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(680, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.16);
    filter.Q.value = 1.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    src.connect(filter).connect(gain).connect(this.masterGain!);
    src.start(now);
    src.stop(now + 0.2);
  }

  public playMaterialImpact(group: 'wood' | 'stone' | 'metal' | 'glass' | 'soft', intensity = 1): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const vol = Math.min(1, Math.max(0.15, intensity));

    if (group === 'glass') {
      // Crisp crystalline tinkle bursts
      const count = 4;
      for (let i = 0; i < count; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        const f = 2200 + Math.random() * 2600;
        osc.frequency.setValueAtTime(f, now + i * 0.025);
        osc.frequency.exponentialRampToValueAtTime(f * 0.72, now + i * 0.025 + 0.09);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.09 * vol, now + i * 0.025);
        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.025 + 0.11);
        osc.connect(g).connect(this.masterGain!);
        osc.start(now + i * 0.025);
        osc.stop(now + i * 0.025 + 0.12);
      }
      this.playNoiseBurst(0.12, 3400, 0.22 * vol, 'highpass');
      return;
    }

    if (group === 'metal') {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(420 + Math.random() * 140, now);
      osc.frequency.exponentialRampToValueAtTime(175, now + 0.22);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 980;
      bp.Q.value = 4.2;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.28 * vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(bp).connect(g).connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.26);
      this.playNoiseBurst(0.08, 1900, 0.18 * vol, 'bandpass');
      return;
    }

    if (group === 'wood') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(160 + Math.random() * 45, now);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.12);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.35 * vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.14);
      this.playNoiseBurst(0.1, 680, 0.24 * vol, 'bandpass');
      return;
    }

    if (group === 'stone') {
      this.playNoiseBurst(0.18, 420, 0.32 * vol, 'lowpass');
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(115, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.15);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.3 * vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.18);
      return;
    }

    // Soft foliage / soil
    this.playNoiseBurst(0.12, 900, 0.14 * vol, 'bandpass');
  }

  public playShotgun(): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;

    // Punchy low-end kick
    const kick = ctx.createOscillator();
    kick.type = 'sine';
    kick.frequency.setValueAtTime(165, now);
    kick.frequency.exponentialRampToValueAtTime(32, now + 0.22);
    const kg = ctx.createGain();
    kg.gain.setValueAtTime(0.75, now);
    kg.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    kick.connect(kg).connect(this.masterGain!);
    kick.start(now);
    kick.stop(now + 0.25);

    // Wide blast crack
    this.playNoiseBurst(0.32, 1600, 0.72, 'lowpass');
    this.playNoiseBurst(0.14, 3200, 0.4, 'bandpass');

    if (this.pumpTimer !== null) window.clearTimeout(this.pumpTimer);
    this.pumpTimer = window.setTimeout(() => {
      this.pumpTimer = null;
      this.playNoiseBurst(0.05, 2100, 0.12, 'bandpass');
    }, 240);
  }

  public playExplosion(power = 1): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const p = Math.min(1.8, Math.max(0.5, power));

    // Sub-bass shockwave boom
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, now);
    sub.frequency.exponentialRampToValueAtTime(22, now + 0.65 * p);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(Math.min(1, 0.85 * p), now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.72 * p);
    sub.connect(sg).connect(this.masterGain!);
    sub.start(now);
    sub.stop(now + 0.75 * p);

    // Roaring debris rumble
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer!;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400, now);
    lp.frequency.exponentialRampToValueAtTime(160, now + 1.15 * p);

    const ng = ctx.createGain();
    ng.gain.setValueAtTime(Math.min(1, 0.8 * p), now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 1.2 * p);

    src.connect(lp).connect(ng).connect(this.masterGain!);
    src.start(now);
    src.stop(now + 1.25 * p);
  }

  public playC4Beep(high = false): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(high ? 2350 : 1780, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(g).connect(this.masterGain!);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  public playPlankPlace(): void {
    if (!this.ready()) return;
    this.playMaterialImpact('wood', 0.9);
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now + 0.04);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g).connect(this.masterGain!);
    osc.start(now + 0.04);
    osc.stop(now + 0.14);
  }

  public playFootstep(sprinting: boolean): void {
    if (!this.ready()) return;
    this.playNoiseBurst(0.06, sprinting ? 620 : 460, sprinting ? 0.1 : 0.06, 'lowpass');
  }

  public playTargetPickup(): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.065);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22, now + i * 0.065);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.065 + 0.28);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now + i * 0.065);
      osc.stop(now + i * 0.065 + 0.3);
    });
  }

  public playVictory(): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const chord = [392.0, 493.88, 587.33, 783.99];
    chord.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.08);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.2, now + i * 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.9);
      osc.connect(g).connect(this.masterGain!);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.95);
    });
  }

  public updateTorch(active: boolean): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    if (active) {
      if (!this.torchNode) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer!;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 1850;
        filter.Q.value = 1.1;
        const gain = ctx.createGain();
        gain.gain.value = 0.001;
        src.connect(filter).connect(gain).connect(this.masterGain!);
        src.start();
        this.torchNode = { src, gain, filter };
      }
      this.torchNode.gain.gain.setTargetAtTime(0.16, ctx.currentTime, 0.03);
      this.torchNode.filter.frequency.setTargetAtTime(1650 + Math.random() * 550, ctx.currentTime, 0.04);
    } else if (this.torchNode) {
      const node = this.torchNode;
      this.torchNode = null;
      node.gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03);
      try {
        node.src.stop(ctx.currentTime + 0.08);
      } catch {
        // Already stopped
      }
    }
  }

  public dispose(): void {
    if (this.pumpTimer !== null) {
      window.clearTimeout(this.pumpTimer);
      this.pumpTimer = null;
    }
    if (this.torchNode) {
      try {
        this.torchNode.src.stop();
      } catch {
        // Already stopped
      }
      this.torchNode = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.noiseBuffer = null;
  }

  public updateAlarmSiren(active: boolean, dt: number): void {
    if (!active || !this.ready()) {
      this.sirenTimer = 0;
      return;
    }
    this.sirenTimer -= dt;
    if (this.sirenTimer <= 0) {
      this.sirenTimer = 1.15;
      const ctx = this.ctx!;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.linearRampToValueAtTime(760, now + 0.48);
      osc.frequency.linearRampToValueAtTime(520, now + 0.96);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1400;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.065, now + 0.08);
      g.gain.linearRampToValueAtTime(0.055, now + 0.85);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
      osc.connect(lp).connect(g).connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 1.02);
    }
  }

  private playNoiseBurst(
    duration: number,
    frequency: number,
    volume: number,
    type: BiquadFilterType
  ): void {
    if (!this.ready()) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer!;

    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter).connect(gain).connect(this.masterGain!);
    src.start(now, Math.random() * 0.5, duration + 0.02);
  }
}
