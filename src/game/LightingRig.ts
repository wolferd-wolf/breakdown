import * as THREE from 'three';
import { VOXEL_SIZE, WATER_LEVEL_VOX, WORLD_X, WORLD_Z, type LightingMood } from '../core/types';
import { createGlowTexture, createSunShaftTexture } from '../core/textures';

interface MoodConfig {
  skyZenith: number;
  skyHorizon: number;
  sunColor: number;
  sunDir: [number, number, number];
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  exposure: number;
  waterDeep: number;
  waterShallow: number;
  shaftOpacity: number;
  lampIntensity: number;
  ambientBoost: number;
  glassTint: number;
  windowGlowOpacity: number;
  envIntensity: number;
}

const MOOD_CONFIGS: Record<LightingMood, MoodConfig> = {
  golden: {
    skyZenith: 0x2c5c99,
    skyHorizon: 0xf4b978,
    sunColor: 0xffcf88,
    sunDir: [0.68, 0.3, 0.66],
    sunIntensity: 3.6,
    hemiSky: 0x90bce8,
    hemiGround: 0x6b523c,
    hemiIntensity: 0.96,
    fogColor: 0xf4b978,
    fogDensity: 0.0072,
    exposure: 1.1,
    waterDeep: 0x163a52,
    waterShallow: 0x326a82,
    shaftOpacity: 0.14,
    lampIntensity: 5.5,
    ambientBoost: 0.24,
    glassTint: 0xaad4e6,
    windowGlowOpacity: 0.22,
    envIntensity: 0.75,
  },
  dawn: {
    skyZenith: 0x28436b,
    skyHorizon: 0xebbfa8,
    sunColor: 0xffd5b0,
    sunDir: [0.58, 0.28, 0.76],
    sunIntensity: 2.85,
    hemiSky: 0x8fb4de,
    hemiGround: 0x454e58,
    hemiIntensity: 1.05,
    fogColor: 0xebbfa8,
    fogDensity: 0.0092,
    exposure: 1.12,
    waterDeep: 0x152b3d,
    waterShallow: 0x37586e,
    shaftOpacity: 0.11,
    lampIntensity: 7.2,
    ambientBoost: 0.28,
    glassTint: 0xbfd4de,
    windowGlowOpacity: 0.38,
    envIntensity: 0.82,
  },
  night: {
    skyZenith: 0x0a1529,
    skyHorizon: 0x1f3557,
    sunColor: 0x8fb8eb,
    sunDir: [-0.45, 0.62, -0.64],
    sunIntensity: 1.12,
    hemiSky: 0x33537d,
    hemiGround: 0x1a1d24,
    hemiIntensity: 0.66,
    fogColor: 0x1f3557,
    fogDensity: 0.0102,
    exposure: 1.18,
    waterDeep: 0x091624,
    waterShallow: 0x153147,
    shaftOpacity: 0.0,
    lampIntensity: 14.5,
    ambientBoost: 0.16,
    glassTint: 0x4b7496,
    windowGlowOpacity: 0.72,
    envIntensity: 0.42,
  },
};

export interface LampSpec {
  x: number;
  y: number;
  z: number;
  color: number;
  distance: number;
  kind: 'warm' | 'alarm' | 'boat';
  targetId?: string;
}

/**
 * Teardown-inspired atmospheric lighting rig:
 *  - Custom GLSL sky dome with proper tone-mapping + sRGB output & wispy clouds
 *  - Cached PMREM sky environment reflections per mood for glass, vehicles, & steel
 *  - Distance-fogged, anti-aliased shimmering coastal water shader locked to sky horizon
 *  - Crisp shadowed directional sunlight + hemisphere bounce
 *  - Soft diagonal volumetric sun shafts
 *  - Practical warm interior / streetlamp point lights + reserved pulsing alarm beacons
 */
export class LightingRig {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly envCache = new Map<LightingMood, THREE.WebGLRenderTarget>();

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly ambientLight: THREE.AmbientLight;
  private readonly fog: THREE.FogExp2;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly skyDome: THREE.Mesh;
  private readonly waterMat: THREE.ShaderMaterial;
  private readonly waterMesh: THREE.Mesh;
  private readonly sunSprite: THREE.Sprite;
  private readonly shaftsGroup = new THREE.Group();
  private readonly shaftMat: THREE.MeshBasicMaterial;
  private readonly lampsGroup = new THREE.Group();
  private readonly practicalLights: Array<{
    light: THREE.PointLight;
    kind: LampSpec['kind'];
    targetId?: string;
  }> = [];
  private readonly lampHalos: Array<{
    sprite: THREE.Sprite;
    kind: LampSpec['kind'];
    targetId?: string;
  }> = [];
  private readonly glowTex: THREE.CanvasTexture;
  private readonly shaftTex: THREE.CanvasTexture;
  private currentMood: LightingMood = 'golden';
  private elapsed = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.glowTex = createGlowTexture();
    this.shaftTex = createSunShaftTexture();

    const centerX = WORLD_X * VOXEL_SIZE * 0.5;
    const centerZ = WORLD_Z * VOXEL_SIZE * 0.5;

    this.fog = new THREE.FogExp2(0xe8c49e, 0.009);
    this.scene.fog = this.fog;

    this.sunLight = new THREE.DirectionalLight(0xffd79e, 3.35);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 150;
    const s = 38;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.target.position.set(centerX, 2, centerZ);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x9ec4eb, 0x695542, 1.02);
    this.scene.add(this.hemiLight);
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.28);
    this.scene.add(this.ambientLight);

    // Sky dome shader with proper tone mapping & sRGB output
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color(0x2c5c99) },
        uHorizon: { value: new THREE.Color(0xf4b978) },
        uSunColor: { value: new THREE.Color(0xffcf88) },
        uSunDir: { value: new THREE.Vector3(0.68, 0.3, 0.66).normalize() },
        uTime: { value: 0 },
        uIsNight: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform float uTime;
        uniform float uIsNight;
        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uZenith, pow(h, 0.56));

          // Crisp 3-octave Nordic clouds
          if (dir.y > 0.05) {
            vec2 uv = dir.xz / (dir.y + 0.22) * 1.4 + vec2(uTime * 0.005, uTime * 0.0025);
            float n = noise(uv) * 0.52 + noise(uv * 2.3 + 3.7) * 0.30 + noise(uv * 4.9 + 8.1) * 0.18;
            float cloud = smoothstep(0.56, 0.80, n) * smoothstep(0.05, 0.26, dir.y);
            vec3 cloudCol = mix(uHorizon, vec3(0.95, 0.97, 1.0), uIsNight > 0.5 ? 0.22 : 0.65);
            col = mix(col, cloudCol, cloud * mix(0.32, 0.16, uIsNight));
          }

          // Subtle crisp starfield at Night
          if (uIsNight > 0.5 && dir.y > 0.08) {
            vec2 starUv = floor(dir.xz / (dir.y + 0.15) * 95.0);
            float s = hash21(starUv);
            if (s > 0.9965) {
              float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + s * 628.0);
              col += vec3(0.85, 0.92, 1.0) * twinkle * smoothstep(0.08, 0.32, dir.y) * 0.75;
            }
          }

          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          col += uSunColor * pow(sunDot, 10.0) * 0.36;
          col += uSunColor * pow(sunDot, 140.0) * 1.25;
          col += vec3(1.0, 0.98, 0.92) * smoothstep(0.998, 0.9994, sunDot) * 1.65;

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(240, 32, 20), this.skyMat);
    this.skyDome.position.set(centerX, 0, centerZ);
    this.scene.add(this.skyDome);

    const sunSpriteMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: 0xffd599,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sunSprite = new THREE.Sprite(sunSpriteMat);
    this.sunSprite.scale.set(36, 36, 1);
    this.scene.add(this.sunSprite);

    // Coastal water shader with wave attenuation & exact sky-horizon blending
    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color(0x193d54) },
        uShallowColor: { value: new THREE.Color(0x366e85) },
        uSkyColor: { value: new THREE.Color(0xf4c490) },
        uSunColor: { value: new THREE.Color(0xffd79e) },
        uSunDir: { value: new THREE.Vector3(0.68, 0.34, 0.64).normalize() },
        uFogColor: { value: new THREE.Color(0xf4c490) },
        uFogDensity: { value: 0.009 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying float vWave;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float dist = length(wp.xz - cameraPosition.xz);
          float damp = 1.0 - smoothstep(28.0, 95.0, dist);
          float w = (sin(wp.x * 0.42 + uTime * 1.1) * 0.036
                  + cos(wp.z * 0.54 - uTime * 0.85) * 0.028) * damp;
          wp.y += w;
          vWave = w;
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uSkyColor;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vWorldPos;
        varying float vWave;

        void main() {
          vec3 toCam = cameraPosition - vWorldPos;
          float dist = length(toCam);
          vec3 viewDir = toCam / max(dist, 0.001);

          float rippleFade = 1.0 - smoothstep(18.0, 66.0, dist);
          float nx = (cos(vWorldPos.x * 1.05 + uTime * 1.3) * 0.055 + sin(vWorldPos.z * 1.65 - uTime * 1.6) * 0.032) * rippleFade;
          float nz = (sin(vWorldPos.z * 1.2 - uTime * 1.15) * 0.055 + cos(vWorldPos.x * 1.55 + uTime * 1.4) * 0.032) * rippleFade;
          vec3 normal = normalize(vec3(nx, 1.0, nz));

          float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.4);
          vec3 baseCol = mix(uDeepColor, uShallowColor, clamp(vWave * 7.5 + 0.5, 0.0, 1.0));
          vec3 col = mix(baseCol, uSkyColor, fresnel * 0.58);

          vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(normal, halfVec), 0.0), 84.0) * (0.3 + 0.7 * rippleFade);
          col += uSunColor * spec * 1.15;

          // Blend distant water strictly to exact sky-dome horizon color so zero shelf shows!
          float horizonFade = smoothstep(32.0, 125.0, dist);
          float fogFactor = max(horizonFade, 1.0 - exp(-pow(uFogDensity * dist * 1.25, 2.0)));
          col = mix(col, uSkyColor, clamp(fogFactor, 0.0, 1.0));

          float alpha = mix(0.86, 1.0, clamp(fresnel * 0.55 + fogFactor * 0.75, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const waterGeo = new THREE.PlaneGeometry(320, 320, 72, 72);
    waterGeo.rotateX(-Math.PI / 2);
    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMat);
    this.waterMesh.position.set(centerX, WATER_LEVEL_VOX * VOXEL_SIZE, centerZ);
    this.scene.add(this.waterMesh);

    this.shaftMat = new THREE.MeshBasicMaterial({
      map: this.shaftTex,
      color: 0xffe4b2,
      transparent: true,
      opacity: 0.13,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const shaftPositions: Array<[number, number, number, number, number]> = [
      [22, 12, 21, 9, 28],
      [35, 13, 18, 10, 29],
      [26, 12, 34, 9, 26],
      [42, 11, 29, 8, 24],
    ];
    for (const [x, y, z, w, h] of shaftPositions) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.shaftMat);
      m.position.set(x, y, z);
      m.rotation.z = -0.62;
      m.rotation.y = 0.42;
      this.shaftsGroup.add(m);
    }
    this.scene.add(this.shaftsGroup);
    this.scene.add(this.lampsGroup);

    this.setMood('golden');
  }

  public getGlassTint(): number {
    return MOOD_CONFIGS[this.currentMood].glassTint;
  }

  public setLamps(specs: ReadonlyArray<LampSpec>): void {
    while (this.lampsGroup.children.length > 0) {
      const child = this.lampsGroup.children[0];
      this.lampsGroup.remove(child);
      if ((child as THREE.Sprite).isSprite) {
        (child as THREE.Sprite).material.dispose();
      }
    }
    this.practicalLights.length = 0;
    this.lampHalos.length = 0;

    // Reserve explicit slots so boat + alarm beacons + targets + 3 key warm fixtures shine cleanly
    const boat = specs.filter((s) => s.kind === 'boat').slice(0, 1);
    const alarms = specs.filter((s) => s.kind === 'alarm' && !s.targetId).slice(0, 2);
    const targetLamps = specs.filter((s) => !!s.targetId).slice(0, 3);
    const warm = specs.filter((s) => s.kind === 'warm').slice(0, 3);
    const lightSet = new Set<LampSpec>([...boat, ...alarms, ...targetLamps, ...warm]);

    for (const spec of specs) {
      if (lightSet.has(spec)) {
        const light = new THREE.PointLight(spec.color, 5.5, spec.distance, 1.65);
        light.position.set(spec.x, spec.y, spec.z);
        this.lampsGroup.add(light);
        this.practicalLights.push({ light, kind: spec.kind, targetId: spec.targetId });
      }

      const spriteMat = new THREE.SpriteMaterial({
        map: this.glowTex,
        color: spec.color,
        transparent: true,
        opacity: spec.kind === 'alarm' ? 0.55 : 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Sprite(spriteMat);
      halo.position.set(spec.x, spec.y, spec.z);
      const scale = spec.kind === 'alarm' ? 2.0 : spec.kind === 'boat' ? 3.2 : 2.8;
      halo.scale.set(scale, scale, 1);
      this.lampsGroup.add(halo);
      this.lampHalos.push({ sprite: halo, kind: spec.kind, targetId: spec.targetId });
    }
    this.applyMoodIntensities();
  }

  public moveTargetLamp(targetId: string, x: number, y: number, z: number): void {
    for (const p of this.practicalLights) {
      if (p.targetId === targetId) p.light.position.set(x, y, z);
    }
    for (const h of this.lampHalos) {
      if (h.targetId === targetId) h.sprite.position.set(x, y, z);
    }
  }

  public removeTargetLamp(targetId: string): void {
    for (let i = this.practicalLights.length - 1; i >= 0; i--) {
      const p = this.practicalLights[i];
      if (p.targetId === targetId) {
        this.lampsGroup.remove(p.light);
        this.practicalLights.splice(i, 1);
      }
    }
    for (let i = this.lampHalos.length - 1; i >= 0; i--) {
      const h = this.lampHalos[i];
      if (h.targetId === targetId) {
        this.lampsGroup.remove(h.sprite);
        h.sprite.material.dispose();
        this.lampHalos.splice(i, 1);
      }
    }
  }

  public setMood(mood: LightingMood): void {
    this.currentMood = mood;
    const cfg = MOOD_CONFIGS[mood];
    const centerX = WORLD_X * VOXEL_SIZE * 0.5;
    const centerZ = WORLD_Z * VOXEL_SIZE * 0.5;

    const dir = new THREE.Vector3(...cfg.sunDir).normalize();
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;
    this.sunLight.position.set(centerX + dir.x * 65, dir.y * 65, centerZ + dir.z * 65);
    this.sunLight.target.position.set(centerX, 2, centerZ);

    this.hemiLight.color.setHex(cfg.hemiSky);
    this.hemiLight.groundColor.setHex(cfg.hemiGround);
    this.hemiLight.intensity = cfg.hemiIntensity;
    this.ambientLight.intensity = cfg.ambientBoost;

    this.fog.color.setHex(cfg.fogColor);
    this.fog.density = cfg.fogDensity;
    this.renderer.toneMappingExposure = cfg.exposure;

    this.skyMat.uniforms.uZenith.value.setHex(cfg.skyZenith);
    this.skyMat.uniforms.uHorizon.value.setHex(cfg.skyHorizon);
    this.skyMat.uniforms.uSunColor.value.setHex(cfg.sunColor);
    this.skyMat.uniforms.uSunDir.value.copy(dir);
    this.skyMat.uniforms.uIsNight.value = mood === 'night' ? 1.0 : 0.0;

    this.sunSprite.position.set(centerX + dir.x * 130, dir.y * 130, centerZ + dir.z * 130);
    (this.sunSprite.material as THREE.SpriteMaterial).color.setHex(cfg.sunColor);
    (this.sunSprite.material as THREE.SpriteMaterial).opacity = mood === 'night' ? 0.14 : 0.44;

    this.waterMat.uniforms.uDeepColor.value.setHex(cfg.waterDeep);
    this.waterMat.uniforms.uShallowColor.value.setHex(cfg.waterShallow);
    this.waterMat.uniforms.uSkyColor.value.setHex(cfg.skyHorizon);
    this.waterMat.uniforms.uSunColor.value.setHex(cfg.sunColor);
    this.waterMat.uniforms.uSunDir.value.copy(dir);
    this.waterMat.uniforms.uFogColor.value.setHex(cfg.skyHorizon);
    this.waterMat.uniforms.uFogDensity.value = cfg.fogDensity;

    this.shaftMat.opacity = cfg.shaftOpacity;
    this.shaftMat.color.setHex(cfg.sunColor);
    this.shaftsGroup.visible = cfg.shaftOpacity > 0.02;

    this.applyEnvironmentMap(mood, cfg);
    this.applyMoodIntensities();
  }

  /** Lazily generates & caches sky-dome PMREM maps per mood for instant toggling. */
  private applyEnvironmentMap(mood: LightingMood, cfg: MoodConfig): void {
    let rt = this.envCache.get(mood);
    if (!rt) {
      const envScene = new THREE.Scene();
      const skyGeo = new THREE.SphereGeometry(20, 16, 12);
      const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          uZenith: { value: new THREE.Color(cfg.skyZenith) },
          uHorizon: { value: new THREE.Color(cfg.skyHorizon) },
          uGround: { value: new THREE.Color(cfg.hemiGround) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          uniform vec3 uGround;
          varying vec3 vDir;
          void main() {
            vec3 col = vDir.y >= 0.0
              ? mix(uHorizon, uZenith, pow(vDir.y, 0.55))
              : mix(uHorizon * 0.7, uGround, pow(-vDir.y, 0.6));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      envScene.add(new THREE.Mesh(skyGeo, skyMat));
      rt = this.pmrem.fromScene(envScene, 0.04);
      this.envCache.set(mood, rt);
      skyGeo.dispose();
      skyMat.dispose();
    }
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = cfg.envIntensity;
  }

  private applyMoodIntensities(): void {
    const cfg = MOOD_CONFIGS[this.currentMood];
    for (const p of this.practicalLights) {
      if (p.kind === 'warm') p.light.intensity = cfg.lampIntensity;
      if (p.kind === 'boat') p.light.intensity = cfg.lampIntensity * 0.85;
      if (p.kind === 'alarm') p.light.intensity = 1.6;
    }
    for (const h of this.lampHalos) {
      const mat = h.sprite.material as THREE.SpriteMaterial;
      if (h.kind === 'warm') mat.opacity = this.currentMood === 'night' ? 0.72 : 0.36;
      if (h.kind === 'boat') mat.opacity = this.currentMood === 'night' ? 0.78 : 0.45;
    }
  }

  public getMood(): LightingMood {
    return this.currentMood;
  }

  public update(dt: number, alarmActive: boolean): void {
    this.elapsed += dt;
    this.skyMat.uniforms.uTime.value = this.elapsed;
    this.waterMat.uniforms.uTime.value = this.elapsed;

    const cfg = MOOD_CONFIGS[this.currentMood];
    const pulse = alarmActive ? Math.sin(this.elapsed * 9.5) * 0.5 + 0.5 : 0.16;

    for (const p of this.practicalLights) {
      if (p.kind === 'alarm') {
        p.light.intensity = alarmActive ? 3.5 + pulse * 18 : 1.4;
      } else if (p.kind === 'warm') {
        p.light.intensity =
          cfg.lampIntensity * (0.96 + Math.sin(this.elapsed * 3.8 + p.light.position.x) * 0.04);
      }
    }
    for (const h of this.lampHalos) {
      if (h.kind === 'alarm') {
        const mat = h.sprite.material as THREE.SpriteMaterial;
        mat.opacity = alarmActive ? 0.38 + pulse * 0.62 : 0.28;
        const s = alarmActive ? 1.8 + pulse * 2.1 : 1.15;
        h.sprite.scale.set(s, s, 1);
      }
    }
  }

  public dispose(): void {
    while (this.lampsGroup.children.length > 0) {
      const child = this.lampsGroup.children[0];
      this.lampsGroup.remove(child);
      if ((child as THREE.Sprite).isSprite) {
        (child as THREE.Sprite).material.dispose();
      }
    }
    for (const child of this.shaftsGroup.children) {
      if ((child as THREE.Mesh).isMesh) {
        (child as THREE.Mesh).geometry.dispose();
      }
    }
    this.scene.remove(this.skyDome, this.waterMesh, this.sunSprite, this.shaftsGroup, this.lampsGroup);
    this.shaftMat.dispose();
    this.skyDome.geometry.dispose();
    this.skyMat.dispose();
    this.waterMesh.geometry.dispose();
    this.waterMat.dispose();
    this.sunSprite.material.dispose();
    this.glowTex.dispose();
    this.shaftTex.dispose();
    for (const rt of this.envCache.values()) rt.dispose();
    this.envCache.clear();
    this.pmrem.dispose();
  }
}
