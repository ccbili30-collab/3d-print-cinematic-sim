import * as THREE from 'three';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PhysicsLab } from './PhysicsLab';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { MODELS, ModelConfig } from '../config/models';
import {
  createFilamentMaterial,
  createShadowDepthMaterial,
  GrowthMode,
  makePrintUniforms,
  MaterialMode,
  patchDepthMaterial,
} from './PrintMaterial';
import { buildEnvironment, buildLights, buildStage, LightRig, StageRig } from './Stage';
import { Ctx, CustomTrack, evalTrack, RawPose, TrackId } from './Tracks';

export interface Snapshot {
  time: number;
  duration: number;
  progress: number; // print progress 0..1
  playing: boolean;
  finished: boolean;
  track: TrackId;
  free: boolean;
  loading: boolean;
  modelIndex: number;
  modelName: string;
  hasCustom: boolean;
  camX: number;
  camZ: number;
  soundOn: boolean;
  soundBlocked: boolean;
  materialMode: MaterialMode;
  xray: boolean;
  growthMode: GrowthMode;
  snowing: boolean;
  physics: boolean;
  physicsParts: number;
  physicsTacked: boolean;
  tackedCount: number;
  physicsSnapped: boolean;
  hasWeakPoint: boolean;
}

const MATERIAL_MODE_INDEX: Record<MaterialMode, number> = {
  pla: 0,
  silk: 1,
  resin: 2,
  jade: 3,
};

const DEFAULT_DURATION = 79.5; // the BGM (1:17 → end of the original film) sets the real length
const PRINT_END = 0.8; // the print is done at 80% of the film, the rest is the hero reveal
const FOV = 32;
const CUSTOM_KEY = 'layer-custom-track-v1';
const ease = (x: number) => x * x * (3 - 2 * x);

interface AED {
  az: number;
  el: number;
  dm: number;
}

/** Critically damped spring (Unity-style SmoothDamp): continuous velocity, no overshoot. */
function smoothDamp(cur: THREE.Vector3, tgt: THREE.Vector3, vel: THREE.Vector3, smoothTime: number, dt: number): void {
  const st = Math.max(0.0001, smoothTime);
  const omega = 2 / st;
  const x = omega * dt;
  const ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  for (const k of ['x', 'y', 'z'] as const) {
    const change = cur[k] - tgt[k];
    const temp = (vel[k] + omega * change) * dt;
    vel[k] = (vel[k] - omega * temp) * ex;
    cur[k] = tgt[k] + (change + temp) * ex;
  }
}

export class Engine {
  private host: HTMLElement;
  private onChange: (s: Snapshot) => void;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.06, 150);
  private controls: OrbitControls;
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private bokeh: BokehPass;
  private uniforms = makePrintUniforms();
  private shadowDepth = createShadowDepthMaterial(this.uniforms);
  private gltf = new GLTFLoader();
  private holder = new THREE.Group();
  private stage: StageRig;
  private lights: LightRig;
  private snowFactor = 0;
  private snowingState = false;
  private model: { root: THREE.Group; width: number; height: number } | null = null;
  private lab?: PhysicsLab;
  private loadId = 0;
  get physics() { return !!this.lab; }
  get physicsParts() { return this.lab?.count ?? 0; }
  get physicsSnapped() { return this.lab?.snapped ?? false; }
  get hasWeakPoint() { return this.lab?.hasWeakPoint ?? false; }
  private profile: Float32Array | null = null; // max horizontal radius per height bin (anti-clipping)
  private raycaster = new THREE.Raycaster();

  // film state
  private duration = DEFAULT_DURATION;
  private time = 0;
  private prevTime = 0;
  private playing = true;
  private track: TrackId = 'auto';
  private custom: CustomTrack | null = null;
  private free = false;
  private loading = true;
  private modelIndex = 0;
  private modelName = MODELS[0].name;
  private materialMode: MaterialMode = 'pla';
  private xray = false;
  private growthMode: GrowthMode = 'layer';
  private extraAz = 0;
  private frozen: AED = { az: 30, el: 10, dm: 0.5 };
  private lastAED: AED = { az: 30, el: 10, dm: 0.5 };

  // camera smoothing
  private smPos = new THREE.Vector3(8, 3, 8);
  private smTarget = new THREE.Vector3();
  private velPos = new THREE.Vector3();
  private velTarget = new THREE.Vector3();
  private switchT = 0; // 1 right after a track switch / resume → slower, gentler glide
  private snap = true;

  // audio
  private audio: HTMLAudioElement;
  private soundOn = true;
  private soundBlocked = false;
  private gesture = false;
  private lastPlayTry = 0;

  private clock = new THREE.Clock();
  private raf = 0;
  private lastEmit = 0;
  private frame = 0;
  private focusDist = 8;
  private focusTarget = 8;
  private lastCamPos = new THREE.Vector3();
  private centerNdc = new THREE.Vector2(0, 0);
  private dofAmount = 0.25;

  constructor(host: HTMLElement, onChange: (s: Snapshot) => void) {
    this.host = host;
    this.onChange = onChange;

    try {
      const raw = localStorage.getItem(CUSTOM_KEY);
      if (raw) this.custom = JSON.parse(raw);
    } catch {
      /* ignore */
    }

    const bgmUri = (window as unknown as { __BGM_DATA_URI?: string }).__BGM_DATA_URI;
    this.audio = new Audio(bgmUri || './assets/bgm.mp3');
    this.audio.preload = 'auto';
    this.audio.addEventListener('loadedmetadata', () => {
      if (isFinite(this.audio.duration) && this.audio.duration > 10) {
        this.duration = this.audio.duration;
        this.emit();
      }
    });
    const unlock = () => {
      this.gesture = true;
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x000000);
    this.scene.environment = buildEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.72;

    this.stage = buildStage(this.scene);
    this.lights = buildLights(this.scene);
    this.scene.add(this.holder);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.minDistance = 0.3;
    this.controls.maxDistance = 40;
    this.controls.rotateSpeed = 0.7;
    this.controls.addEventListener('start', () => {
      if (!this.free) {
        this.free = true;
        this.emit();
      }
    });

    const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.gtao = new GTAOPass(this.scene, this.camera, 16, 16);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({
      radius: 0.28,
      distanceExponent: 1.4,
      thickness: 0.6,
      scale: 1.1,
      samples: 12,
    });
    this.gtao.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      radius: 4,
      rings: 2,
      samples: 12,
    });
    // Patch GTAO's MeshNormalMaterial override so unprinted geometry casts no phantom AO
    // in either layer or wave growth mode, while keeping the PEI stage (y <= 0) intact.
    // Note: MeshNormalMaterial's fragment shader uses #include <packing> (not #include <common>).
    const gtaoNormal = this.gtao.normalMaterial;
    gtaoNormal.side = THREE.DoubleSide;
    gtaoNormal.customProgramCacheKey = () => 'filament-gtao-normal-v2';
    gtaoNormal.onBeforeCompile = (shader) => {
      shader.uniforms.uPrintHeight = this.uniforms.uPrintHeight;
      shader.uniforms.uGrowthMode = this.uniforms.uGrowthMode;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPW;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvPW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <packing>',
          '#include <packing>\nuniform float uPrintHeight;\nuniform float uGrowthMode;\nvarying vec3 vPW;'
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
if (vPW.y > 0.001) {
  float gDist = uGrowthMode < 0.5
    ? (vPW.y - uPrintHeight)
    : ((vPW.y + length(vPW.xz) * 0.42) - uPrintHeight * 1.48);
  if (gDist > 0.0) discard;
}`
        );
    };
    this.composer.addPass(this.gtao);

    this.bokeh = new BokehPass(this.scene, this.camera, { focus: 8, aperture: 0.00075, maxblur: 0.004 });
    patchDepthMaterial((this.bokeh as unknown as { materialDepth: THREE.Material }).materialDepth, this.uniforms);
    this.composer.addPass(this.bokeh);
    this.composer.addPass(new OutputPass());

    this.camera.position.copy(this.smPos);
    (window as unknown as { __layer?: Engine }).__layer = this; // handy for debugging / automated checks
    window.addEventListener('resize', this.resize);
    this.resize();

    const q = new URLSearchParams(location.search);
    const qm = Number(q.get('m') ?? 0);
    const qt = q.get('track') as TrackId | null;
    if (qt && ['auto', 'probe', 'inside', 'crane', 'top', 'dolly', 'orbit', 'hover'].includes(qt)) this.track = qt;
    this.loadModel(Number.isFinite(qm) && MODELS[qm] ? qm : 0);
    this.loop();
  }

  // ---------------------------------------------------------------- API
  snapshot(): Snapshot {
    return {
      time: this.time,
      duration: this.duration,
      progress: this.printProgress(),
      playing: this.playing,
      finished: this.time >= this.duration - 1e-3,
      track: this.track,
      free: this.free,
      loading: this.loading,
      modelIndex: this.modelIndex,
      modelName: this.modelName,
      hasCustom: !!this.custom,
      camX: this.camera.position.x,
      camZ: this.camera.position.z,
      soundOn: this.soundOn,
      soundBlocked: this.soundBlocked,
      materialMode: this.materialMode,
      xray: this.xray,
      growthMode: this.growthMode,
      snowing: this.snowingState,
      physics: this.physics, physicsParts: this.physicsParts,
      physicsTacked: !!this.lab?.tackedCount, tackedCount: this.lab?.tackedCount ?? 0,
      physicsSnapped: this.physicsSnapped, hasWeakPoint: this.hasWeakPoint,
    };
  }

  setMaterialMode(m: MaterialMode): void {
    this.materialMode = m;
    this.uniforms.uMaterialMode.value = MATERIAL_MODE_INDEX[m];
    this.emit();
  }

  setXray(on: boolean): void {
    this.xray = on;
    this.emit();
  }

  toggleXray(): void {
    this.xray = !this.xray;
    this.emit();
  }

  setGrowthMode(g: GrowthMode): void {
    this.growthMode = g;
    this.uniforms.uGrowthMode.value = g === 'wave' ? 1 : 0;
    this.emit();
  }

  togglePlay(): void {
    this.setPhysics(false);
    this.playing = !this.playing;
    this.emit();
  }

  setPlaying(p: boolean): void {
    if (p) this.setPhysics(false);
    this.playing = p;
    this.emit();
  }

  replay(): void {
    this.setPhysics(false);
    this.time = 0;
    this.extraAz = 0;
    this.playing = true;
    this.resumeAuto();
  }

  /** Scrub the film (0..1). */
  seek(s: number): void {
    this.setPhysics(false);
    this.time = THREE.MathUtils.clamp(s, 0, 1) * this.duration;
    if (this.time < this.duration - 0.01) this.extraAz = 0;
    this.emit();
  }

  setTrack(t: TrackId): void {
    if (t === 'custom' && !this.custom) return;
    if (t === 'hover') this.frozen = { ...this.lastAED };
    this.track = t;
    this.resumeAuto();
  }

  /** Give the camera back to the track (smoothly). */
  resumeAuto(): void {
    this.setPhysics(false);
    this.free = false;
    this.switchT = 1;
    this.emit();
  }

  toggleSound(): void {
    this.soundOn = !this.soundOn;
    this.gesture = true;
    this.emit();
  }

  getCustom(): CustomTrack | null {
    return this.custom;
  }

  /** Sets (or clears) the hand-drawn track, and plays the film from the start so you see it right away. */
  setCustom(c: CustomTrack | null, replay = true): void {
    this.custom = c;
    try {
      if (c) localStorage.setItem(CUSTOM_KEY, JSON.stringify(c));
      else localStorage.removeItem(CUSTOM_KEY);
    } catch {
      /* ignore */
    }
    if (c) {
      this.track = 'custom';
      if (replay) {
        this.time = 0;
        this.extraAz = 0;
        this.playing = true;
        this.snap = true; // start exactly at the first point of the line
      }
      this.resumeAuto();
    } else {
      if (this.track === 'custom') this.track = 'auto';
      this.emit();
    }
  }

  getModelInfo(): { R: number; H: number } {
    return { R: (this.model?.width ?? 4) / 2, H: this.model?.height ?? 3 };
  }

  /** Current camera pose (for debugging / checks). */
  cameraState(): { pos: number[]; target: number[]; t: number } {
    return { pos: this.camera.position.toArray(), target: this.controls.target.toArray(), t: this.time };
  }

  /** Ground (X/Z) path of the current track, for the plan view. */
  samplePlan(n = 140): [number, number][] {
    if (!this.model) return [];
    const out: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const r = evalTrack(this.track, this.ctx(u), this.custom);
      out.push([r.pos.x, r.pos.z]);
    }
    return out;
  }

  setPhysics(on: boolean) {
    if (on === this.physics || !this.model) return;
    if (on) {
      if (this.loading) return;
      this.lab = new PhysicsLab(this.scene, this.model.root, this.camera, this.controls,
        this.renderer.domElement, () => this.materialMode, () => this.soundOn);
      this.time = Math.max(this.time, this.duration * PRINT_END);
      this.uniforms.uPrintHeight.value = this.model.height + 0.08;
      this.playing = false;
      this.free = true;
    } else {
      this.lab?.dispose();
      this.lab = undefined;
    }
    this.emit();
  }

  togglePhysics() { this.setPhysics(!this.physics); }
  breakTack() { this.lab?.breakTack(); this.emit(); }
  snapWeakPoint() { this.lab?.snap(); this.emit(); }
  resetPhysics() { this.lab?.reset(); this.emit(); }

  async loadFile(file: File): Promise<void> {
    const id = ++this.loadId;
    this.loading = true;
    this.emit();
    try {
      const ext = file.name.split('.').pop()?.toLowerCase();
      const data = await file.arrayBuffer();
      const manager = new THREE.LoadingManager();
      manager.setURLModifier(url => {
        if (/^(data|blob):/i.test(url)) return url;
        throw new Error('请将缓冲区和贴图嵌入文件后再导入');
      });
      let object: THREE.Object3D;
      if (ext === '3mf') object = new ThreeMFLoader(manager).parse(data);
      else if (ext === 'stl') {
        const geometry = new STLLoader().parse(data);
        const colored = !!geometry.attributes.color;
        object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
          color: colored ? 0xffffff : 0xe8e0d2, vertexColors: colored
        }));
      } else if (ext === 'obj') {
        object = new OBJLoader().parse(new TextDecoder().decode(data));
        object.traverse(o => {
          if (!(o instanceof THREE.Mesh) || o.geometry.attributes.color) return;
          for (const m of Array.isArray(o.material) ? o.material : [o.material])
            if (!m.map) m.color?.setHex(0xe8e0d2);
        });
      } else if (ext === 'glb' || ext === 'gltf') object = (await new GLTFLoader(manager).parseAsync(data, '')).scene;
      else throw new Error('请选择 3MF、STL、GLB、glTF 或 OBJ 模型');
      if (id !== this.loadId) return;
      const wrapper = new THREE.Group();
      wrapper.add(object);
      if (ext === 'stl' || ext === '3mf') wrapper.rotateX(-Math.PI / 2);
      const box = new THREE.Box3().setFromObject(wrapper, true);
      if (box.isEmpty() || !Number.isFinite(box.min.length() + box.max.length()))
        throw new Error('模型缺少有效几何体');
      this.setPhysics(false);
      this.modelIndex = -1;
      this.modelName = file.name.replace(/\.[^.]+$/, '');
      this.mount([wrapper], {width: 4.4, maxHeight: 3.6});
    } finally {
      if (id === this.loadId) { this.loading = false; this.emit(); }
    }
  }

  async loadModel(index: number): Promise<void> {
    const cfg = MODELS[index];
    const id = ++this.loadId;
    this.loading = true;
    this.emit();
    const parts: THREE.Object3D[] = [];
    const gzMap = (window as unknown as { __MODELS_GZ?: Record<string, string> }).__MODELS_GZ;
    const b64Map = (window as unknown as { __MODELS_B64?: Record<string, string> }).__MODELS_B64;
    for (const part of cfg.parts) {
      const key = part.url.replace(/^\/?models\//, '');
      let g;
      if (gzMap && gzMap[key]) {
        const bin = atob(gzMap[key]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const ds = new DecompressionStream('gzip');
        const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
        g = await this.gltf.parseAsync(buf, '');
      } else if (b64Map && b64Map[key]) {
        const bin = atob(b64Map[key]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        g = await this.gltf.parseAsync(bytes.buffer, '');
      } else {
        g = await this.gltf.loadAsync(part.url);
      }
      const obj = g.scene;
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      const s = part.scale / Math.max(size.x, size.z, 1e-3);
      const wrap = new THREE.Group();
      obj.position.set(-c.x, -box.min.y, -c.z);
      wrap.add(obj);
      wrap.scale.setScalar(s);
      wrap.rotation.y = part.rotationY ?? 0;
      wrap.position.set(...part.offset);
      parts.push(wrap);
    }
    if (id !== this.loadId) return;
    this.setPhysics(false);
    this.modelIndex = index;
    this.modelName = cfg.name;
    this.mount(parts, cfg);
  }

  dispose(): void {
    ++this.loadId;
    this.lab?.dispose();
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    this.audio.pause();
    this.gtao.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------------------------------------------------------------- internals
  private mount(parts: THREE.Object3D[], cfg: Pick<ModelConfig, 'width' | 'maxHeight'>): void {
    const group = new THREE.Group();
    parts.forEach((p) => group.add(p));
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group, true);
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    const s = Math.min(cfg.width / Math.max(size.x, size.z, 1e-3), cfg.maxHeight / Math.max(size.y, 1e-3));
    const root = new THREE.Group();
    group.position.set(-c.x, -box.min.y, -c.z);
    root.add(group);
    root.scale.setScalar(s);
    root.updateMatrixWorld(true);

    const cache = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
      const convert = (m: THREE.Material) => {
        let r = cache.get(m);
        if (!r) {
          r = createFilamentMaterial(m, this.uniforms);
          cache.set(m, r);
        }
        return r;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);
      mesh.customDepthMaterial = this.shadowDepth;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });

    const fb = new THREE.Box3().setFromObject(root, true);
    const fs = fb.getSize(new THREE.Vector3());
    this.holder.clear();
    this.holder.add(root);
    this.model = { root, width: Math.max(fs.x, fs.z), height: fb.max.y };
    this.uniforms.uLayerH.value = THREE.MathUtils.clamp(this.model.height / 320, 0.006, 0.014);
    this.uniforms.uModelHeight.value = this.model.height;
    this.buildProfile(root, this.model.height);

    this.time = 0;
    this.prevTime = 0;
    this.extraAz = 0;
    this.playing = true;
    this.free = false;
    this.loading = false;
    this.snap = true;
    const qt = new URLSearchParams(location.search).get('t');
    if (qt !== null) {
      this.playing = false;
      this.time = THREE.MathUtils.clamp(parseFloat(qt), 0, this.duration);
      this.prevTime = this.time;
    }
    this.emit();
  }

  /** Max horizontal radius of the model per height bin: lets the camera stay outside the printed walls. */
  private buildProfile(root: THREE.Object3D, H: number): void {
    const bins = 96;
    const rad = new Float32Array(bins);
    const v = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const b = Math.min(bins - 1, Math.max(0, Math.floor((v.y / H) * (bins - 1))));
        const r = Math.hypot(v.x, v.z);
        if (r > rad[b]) rad[b] = r;
      }
    });
    const out = new Float32Array(bins);
    for (let i = 0; i < bins; i++) {
      let m = 0;
      for (let k = -4; k <= 1; k++) m = Math.max(m, rad[Math.min(bins - 1, Math.max(0, i + k))]);
      out[i] = m;
    }
    this.profile = out;
  }

  private printProgress(): number {
    return THREE.MathUtils.clamp(this.time / (this.duration * PRINT_END), 0, 1);
  }

  private resize = (): void => {
    const W = this.host.clientWidth || window.innerWidth;
    const H = this.host.clientHeight || window.innerHeight;
    const aspect = W / Math.max(H, 1);
    this.renderer.setSize(W, H);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(W, H);
    this.camera.aspect = aspect;
    if (aspect < 1) {
      const hFov = THREE.MathUtils.degToRad(38);
      const vFov = 2 * Math.atan(Math.tan(hFov / 2) / Math.max(aspect, 0.42));
      this.camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(vFov), FOV, 60);
    } else {
      this.camera.fov = FOV;
    }
    this.camera.updateProjectionMatrix();
  };

  private ctx(u: number): Ctx {
    const m = this.model!;
    const H = m.height;
    const R = m.width / 2;
    const fit = (Math.max(R, H * 0.55) / Math.tan(THREE.MathUtils.degToRad(FOV / 2))) * 1.1;
    const p = THREE.MathUtils.clamp(u / PRINT_END, 0, 1);
    return { H, R, fit, u, p, frontier: Math.max(0.05 * H, p * H), frozen: this.frozen };
  }

  /** Keeps the camera outside whatever has been printed so far, and above the plate. */
  private guard(pos: THREE.Vector3): void {
    if (!this.profile || !this.model) return;
    const H = this.model.height;
    pos.y = Math.max(pos.y, 0.14);
    const ph = Math.min(H, this.uniforms.uPrintHeight.value);
    if (pos.y > ph + 0.5) return;
    const n = this.profile.length;
    const f = THREE.MathUtils.clamp((pos.y / H) * (n - 1), 0, n - 1);
    const i = Math.floor(f);
    const r = THREE.MathUtils.lerp(this.profile[i], this.profile[Math.min(n - 1, i + 1)], f - i) + 0.35;
    const hd = Math.hypot(pos.x, pos.z);
    if (hd < r) {
      if (hd < 1e-3) pos.z = r;
      else {
        const k = r / hd;
        pos.x *= k;
        pos.z *= k;
      }
    }
  }

  private trackPose(dt: number): RawPose {
    const u = this.time / this.duration;
    const raw = evalTrack(this.track, this.ctx(u), this.custom);
    // remember the look so "hover" can freeze exactly where we are
    const v = raw.pos.clone().sub(raw.target);
    const len = Math.max(1e-3, v.length());
    const fit = this.ctx(u).fit;
    this.lastAED = {
      az: THREE.MathUtils.radToDeg(Math.atan2(v.x, v.z)),
      el: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(v.y / len, -1, 1))),
      dm: len / fit,
    };
    // after the film ends keep drifting around the finished model
    if (this.track === 'custom') return raw; // 1:1 with the drawn line: no drift, no collision push
    if (this.time >= this.duration - 1e-3 && this.playing) this.extraAz += 7 * dt;
    if (this.extraAz !== 0) raw.pos.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(this.extraAz));
    if (this.track === 'inside') {
      raw.pos.y = Math.max(raw.pos.y, 0.08);
    } else {
      this.guard(raw.pos);
    }
    return raw;
  }

  private measureFocus(): number {
    const fallback = this.camera.position.distanceTo(this.controls.target);
    if (!this.model) return fallback;
    this.raycaster.setFromCamera(this.centerNdc, this.camera);
    const ph = this.uniforms.uPrintHeight.value;
    const hit = this.raycaster.intersectObject(this.model.root, true).find((h) => h.point.y <= ph + 1e-3);
    if (hit) return hit.distance;
    const ray = this.raycaster.ray;
    if (ray.direction.y < -1e-3) {
      const d = -ray.origin.y / ray.direction.y;
      if (d > 0 && d < fallback * 1.6) return d;
    }
    return fallback;
  }

  private syncAudio(): void {
    const a = this.audio;
    const want = this.soundOn && this.playing && !this.loading && this.time < this.duration - 0.03;
    if (!want) {
      if (!a.paused) a.pause();
      return;
    }
    if (Math.abs(a.currentTime - this.time) > 0.4) a.currentTime = Math.min(this.time, (a.duration || this.time) - 0.01);
    if (a.paused) {
      const now = performance.now();
      if (this.soundBlocked && !this.gesture) return;
      if (now - this.lastPlayTry < 800) return;
      this.lastPlayTry = now;
      a.play()
        .then(() => {
          if (this.soundBlocked) {
            this.soundBlocked = false;
            this.emit();
          }
        })
        .catch(() => {
          if (!this.soundBlocked) {
            this.soundBlocked = true;
            this.emit();
          }
        });
    }
  }

  private emit(): void {
    this.lastEmit = performance.now();
    this.onChange(this.snapshot());
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 1 / 20);

    if (this.playing && !this.loading) this.time = Math.min(this.duration, this.time + dt);
    const jumped = Math.abs(this.time - this.prevTime) > 0.2;
    this.prevTime = this.time;

    this.uniforms.uTime.value = this.clock.elapsedTime;
    this.uniforms.uModelHeight.value = this.model?.height ?? 3;
    const targetXray = this.xray ? 1 : 0;
    this.uniforms.uXray.value += (targetXray - this.uniforms.uXray.value) * (1 - Math.exp(-6 * dt));
    this.gtao.blendIntensity = THREE.MathUtils.lerp(0.85, 0.2, this.uniforms.uXray.value);

    // Temple of Heaven (model 0) finished printing -> dreamy white winter sky + falling snow
    const wantSnow = this.modelIndex === 0 && !this.loading && this.printProgress() >= 0.999 ? 1 : 0;
    this.snowFactor += (wantSnow - this.snowFactor) * (1 - Math.exp(-(wantSnow ? 1.6 : 4.5) * dt));
    if (Math.abs(this.snowFactor - wantSnow) < 0.002) this.snowFactor = wantSnow;
    this.stage.updateSnow(this.snowFactor, dt, this.clock.elapsedTime);
    this.uniforms.uSnow.value = this.snowFactor;
    this.lights.hemi.intensity = THREE.MathUtils.lerp(0.24, 1.05, this.snowFactor);
    this.lights.hemi.groundColor.setRGB(
      THREE.MathUtils.lerp(0.29, 0.82, this.snowFactor),
      THREE.MathUtils.lerp(0.18, 0.86, this.snowFactor),
      THREE.MathUtils.lerp(0.1, 0.9, this.snowFactor)
    );
    const nowSnowing = this.snowFactor > 0.35;
    if (nowSnowing !== this.snowingState) {
      this.snowingState = nowSnowing;
      this.emit();
    }

    if (this.model) {
      const p = this.printProgress();
      const topH = this.model.height + 0.08;
      // continuous growth (no layer stepping) so even macro shots stay silky,
      // reaching h + 0.08 at progress === 1 so both 'layer' and 'wave' modes complete 100% cleanly
      this.uniforms.uPrintHeight.value = p >= 1 ? topH : Math.max(-0.001, p * topH);

      if (!this.free) {
        const raw = this.trackPose(dt);
        if (this.snap || jumped) {
          this.smPos.copy(raw.pos);
          this.smTarget.copy(raw.target);
          this.velPos.set(0, 0, 0);
          this.velTarget.set(0, 0, 0);
          this.snap = false;
        } else {
          const st = this.track === 'custom' ? 0.02 : THREE.MathUtils.lerp(0.22, 1.0, ease(this.switchT));
          smoothDamp(this.smPos, raw.pos, this.velPos, st, dt);
          smoothDamp(this.smTarget, raw.target, this.velTarget, st * 0.8, dt);
        }
        this.switchT = Math.max(0, this.switchT - dt / 1.6);
        this.camera.position.copy(this.smPos);
        this.controls.target.copy(this.smTarget);
        this.camera.lookAt(this.smTarget);
      } else {
        this.controls.update();
        this.smPos.copy(this.camera.position);
        this.smTarget.copy(this.controls.target);
        this.velPos.set(0, 0, 0);
        this.velTarget.set(0, 0, 0);
      }
    }

    this.lab?.update(dt, this.clock.elapsedTime);
    this.syncAudio();

    // autofocus on whatever printed surface is in the frame center, gently smoothed & jump-clamped
    const u = this.bokeh.uniforms as Record<string, THREE.IUniform>;
    this.bokeh.enabled = this.dofAmount > 0.001;
    if (this.bokeh.enabled) {
      const jumpedCam = this.camera.position.distanceTo(this.lastCamPos) > 0.6;
      this.lastCamPos.copy(this.camera.position);
      if (jumpedCam) {
        this.focusTarget = this.focusDist = THREE.MathUtils.clamp(this.measureFocus(), 0.35, 30);
      } else if (this.frame++ % 4 === 0) {
        const measured = THREE.MathUtils.clamp(this.measureFocus(), 0.35, 30);
        const maxJump = Math.max(0.8, this.focusDist * 0.45);
        this.focusTarget = THREE.MathUtils.clamp(measured, this.focusDist - maxJump, this.focusDist + maxJump);
      }
      this.focusDist += (this.focusTarget - this.focusDist) * (1 - Math.exp(-3.5 * dt));
      u.focus.value = this.focusDist;
      u.aperture.value = 0.00075;
      u.maxblur.value = 0.004;
    }

    // Lifted bodies can travel above the printable envelope in all depth passes.
    const printHeight = this.uniforms.uPrintHeight.value;
    if (this.physics) this.uniforms.uPrintHeight.value = 1e6;
    this.composer.render();
    this.uniforms.uPrintHeight.value = printHeight;
    if (performance.now() - this.lastEmit > 33) this.emit();
  };
}
