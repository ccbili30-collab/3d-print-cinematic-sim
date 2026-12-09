import * as THREE from 'three';

export type TrackId = 'auto' | 'probe' | 'inside' | 'crane' | 'top' | 'dolly' | 'orbit' | 'hover' | 'custom';

export const TRACKS: { id: TrackId; name: string; tip: string }[] = [
  { id: 'auto', name: '导演剪辑', tip: '综合多种镜头：微距 → 俯视织造 → 低角度扫过 → 拉远亮相' },
  { id: 'probe', name: '微距探针', tip: '贴着生长前沿爬行的探针镜头' },
  { id: 'inside', name: '穿行内窥', tip: '微距穿梭内部结构' },
  { id: 'crane', name: '升降螺旋', tip: '随打印一起螺旋上升，最后俯冲回平视' },
  { id: 'top', name: '俯视织造', tip: '从正上方看内部结构一层层织出来' },
  { id: 'dolly', name: '推轨穿梭', tip: '横移推轨，穿过前景制造视差，再绕到背面' },
  { id: 'orbit', name: '绕圈', tip: '围着模型持续环绕' },
  { id: 'hover', name: '悬停', tip: '机位定住，只跟随生长的高度' },
];

export interface CustomTrack {
  /** Hand-drawn ground path in world X/Z (plate is ±3) */
  pts: [number, number][];
  /** Camera height as a multiple of model height */
  h0: number;
  h1: number;
  heightMode: 'ramp' | 'follow';
  look: 'frontier' | 'center' | 'ahead';
}

export interface Ctx {
  H: number; // model height
  R: number; // model half width
  fit: number; // distance at which the whole model fits the frame
  u: number; // film progress 0..1
  p: number; // print progress 0..1
  frontier: number; // current printed height
  frozen: { az: number; el: number; dm: number };
}

export interface RawPose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

const ease = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const rad = THREE.MathUtils.degToRad;

function crom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  return (
    0.5 *
    (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)
  );
}

// ------------------------------------------------------------------ cylindrical tracks
// beat = [azimuth°, elevation°, distance (× fit distance), w]
// w: 0 = look at the growing layer, 1 = look at the model's center.
type Beat = [number, number, number, number];

const BEATS: Partial<Record<TrackId, Beat[]>> = {
  auto: [
    [24, 9, 0.46, 0.0], //  macro skim along the first layers
    [58, 7, 0.34, 0.0], //  push in low
    [96, 14, 0.4, 0.0], //  slide around the build front
    [128, 44, 0.5, 0.08], // rise
    [170, 66, 0.52, 0.2], // top-down over the infill
    [214, 48, 0.58, 0.35], // tilt down, orbit
    [250, 22, 0.62, 0.52], // drop to eye level
    [292, 11, 0.55, 0.62], // low sweep, hugging the walls
    [330, 28, 0.78, 0.78], // rise & pull back
    [372, 34, 0.98, 0.92],
    [412, 25, 1.12, 1.0], //  hero
    [446, 20, 1.2, 1.0],
  ],
  probe: [
    [20, 8, 0.3, 0],
    [90, 6, 0.24, 0],
    [160, 9, 0.28, 0],
    [230, 6, 0.22, 0],
    [300, 10, 0.26, 0.05],
    [370, 7, 0.24, 0.1],
    [440, 10, 0.3, 0.15],
    [510, 9, 0.34, 0.3],
    [570, 22, 0.7, 0.8],
    [620, 24, 1.1, 1],
    [660, 22, 1.2, 1],
  ],
  crane: [
    [30, 6, 0.36, 0],
    [110, 12, 0.36, 0],
    [190, 22, 0.4, 0.05],
    [270, 34, 0.44, 0.1],
    [350, 46, 0.5, 0.15],
    [430, 58, 0.52, 0.25],
    [510, 68, 0.56, 0.4],
    [570, 60, 0.7, 0.7],
    [620, 40, 0.95, 0.95],
    [665, 24, 1.15, 1],
    [700, 22, 1.2, 1],
  ],
  top: [
    [40, 78, 0.46, 0],
    [75, 84, 0.42, 0],
    [110, 86, 0.4, 0],
    [150, 80, 0.44, 0.05],
    [190, 74, 0.5, 0.15],
    [230, 70, 0.55, 0.3],
    [270, 64, 0.6, 0.5],
    [300, 52, 0.7, 0.7],
    [330, 36, 0.95, 0.9],
    [360, 26, 1.15, 1],
    [385, 22, 1.2, 1],
  ],
};

function beatParams(beats: Beat[], u: number) {
  const n = beats.length - 1;
  const x = Math.min(0.99999, Math.max(0, u)) * n;
  const i = Math.floor(x);
  const t = x - i;
  const at = (k: number) => beats[Math.min(n, Math.max(0, k))];
  const ch = (c: number) => crom(at(i - 1)[c], at(i)[c], at(i + 1)[c], at(i + 2)[c], t);
  return { az: ch(0), el: ch(1), dm: ch(2), w: clamp01(ch(3)) };
}

function cyl(az: number, el: number, dm: number, w: number, c: Ctx): RawPose {
  const ty = Math.max(0.05 * c.H, c.frontier) * 0.92 * (1 - w) + c.H * 0.46 * w;
  const a = rad(az);
  const e = rad(Math.max(4, el));
  const target = new THREE.Vector3(0, ty, 0);
  const pos = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e))
    .multiplyScalar(dm * c.fit)
    .add(target);
  return { pos, target };
}

// ------------------------------------------------------------------ Cartesian dolly track
const DOLLY: [number, number, number][] = [
  [-2.1, 0.1, 1.9],
  [-1.2, 0.12, 1.75],
  [-0.2, 0.15, 1.7],
  [0.9, 0.2, 1.7],
  [1.9, 0.28, 1.55],
  [2.5, 0.4, 0.6],
  [2.3, 0.55, -0.7],
  [1.5, 0.7, -1.9],
  [0.2, 0.85, -2.3],
  [-1.2, 0.8, -1.9],
  [-2.4, 0.65, -0.6],
  [-2.6, 0.55, 0.9],
];
const curveCache = new Map<string, THREE.CatmullRomCurve3>();
function dollyCurve(c: Ctx): THREE.CatmullRomCurve3 {
  const key = `dolly|${c.H.toFixed(2)}|${c.R.toFixed(2)}|${c.fit.toFixed(2)}`;
  let cv = curveCache.get(key);
  if (!cv) {
    const pts = DOLLY.map(([x, y, z]) => new THREE.Vector3(x * c.R, Math.max(0.2, y * c.H), z * c.R));
    for (const [az, dm, el] of [
      [-50, 1.0, 24],
      [-20, 1.2, 22],
    ]) {
      const e = rad(el);
      pts.push(
        new THREE.Vector3(Math.sin(rad(az)) * Math.cos(e), Math.sin(e), Math.cos(rad(az)) * Math.cos(e))
          .multiplyScalar(dm * c.fit)
          .add(new THREE.Vector3(0, c.H * 0.46, 0))
      );
    }
    cv = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    curveCache.set(key, cv);
  }
  return cv;
}

// ------------------------------------------------------------------ "Beyond 3D Printing" interior fly-through track
// [x (×R), z (×R), frontierMul, heightOffset (×H)]
const INSIDE_WAYPOINTS: [number, number, number, number][] = [
  [-1.25, 1.35, 1.0, 0.1], // low outside approach
  [-0.68, 0.82, 1.0, 0.08], // skimming up to the active rim
  [-0.12, 0.24, 1.0, 0.06], // swooping right across the Gyroid cross-section
  [0.58, -0.34, 1.0, 0.07], // gliding over the open infill
  [0.48, -0.58, 0.82, 0.0], // diving into the rising interior volume
  [-0.18, -0.35, 0.76, 0.0], // threading through the heart of the structure
  [-0.42, 0.26, 0.84, 0.0], // spiraling up inside interior cavities
  [0.12, 0.78, 0.92, 0.0], // emerging through the upper-front opening
  [0.75, 1.95, 0.0, 0.84], // pulling out into open air as print finishes
];

function insideCurve(c: Ctx): THREE.CatmullRomCurve3 {
  const key = `inside|${c.H.toFixed(2)}|${c.R.toFixed(2)}|${c.fit.toFixed(2)}`;
  let cv = curveCache.get(key);
  if (!cv) {
    const totalPts = INSIDE_WAYPOINTS.length + 2;
    const pts = INSIDE_WAYPOINTS.map(([x, z, fm, ho], i) => {
      const u = i / (totalPts - 1);
      const p = clamp01(u / 0.8);
      const f = Math.max(0.05 * c.H, p * c.H);
      const y = Math.max(0.1, f * fm + c.H * ho);
      return new THREE.Vector3(x * c.R, y, z * c.R);
    });
    for (const [az, dm, el] of [
      [28, 0.98, 24],
      [44, 1.18, 21],
    ]) {
      const e = rad(el);
      pts.push(
        new THREE.Vector3(Math.sin(rad(az)) * Math.cos(e), Math.sin(e), Math.cos(rad(az)) * Math.cos(e))
          .multiplyScalar(dm * c.fit)
          .add(new THREE.Vector3(0, c.H * 0.46, 0))
      );
    }
    cv = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    curveCache.set(key, cv);
  }
  return cv;
}

// ------------------------------------------------------------------ hand-drawn track
const customCache = new WeakMap<CustomTrack, THREE.CatmullRomCurve3 | null>();
function customCurve(t: CustomTrack): THREE.CatmullRomCurve3 | null {
  if (customCache.has(t)) return customCache.get(t)!;
  let pts = t.pts.map(([x, z]) => new THREE.Vector2(x, z));
  let cv: THREE.CatmullRomCurve3 | null = null;
  if (pts.length >= 3) {
    // light smoothing of the freehand stroke (keeps the end points)
    for (let pass = 0; pass < 1; pass++) {
      pts = pts.map((p, i) =>
        i === 0 || i === pts.length - 1 ? p : pts[i - 1].clone().add(p.clone().multiplyScalar(2)).add(pts[i + 1]).multiplyScalar(0.25)
      );
    }
    // resample evenly by arc length
    const seg: number[] = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const total = seg[seg.length - 1];
    if (total > 0.5) {
      const N = 200;
      const out: THREE.Vector3[] = [];
      let k = 1;
      for (let i = 0; i <= N; i++) {
        const d = (i / N) * total;
        while (k < seg.length - 1 && seg[k] < d) k++;
        const f = (d - seg[k - 1]) / Math.max(1e-6, seg[k] - seg[k - 1]);
        const q = pts[k - 1].clone().lerp(pts[k], clamp01(f));
        out.push(new THREE.Vector3(q.x, 0, q.y));
      }
      cv = new THREE.CatmullRomCurve3(out, false, 'centripetal');
      cv.arcLengthDivisions = 2000;
    }
  }
  customCache.set(t, cv);
  return cv;
}

function customPose(t: CustomTrack, c: Ctx): RawPose | null {
  const cv = customCurve(t);
  if (!cv) return null;
  const s = clamp01(c.u); // 1:1 — constant speed along exactly the line you drew, start → end of the film
  const g = cv.getPointAt(clamp01(s));
  const y =
    t.heightMode === 'follow'
      ? c.frontier + c.H * t.h0
      : c.H * THREE.MathUtils.lerp(t.h0, t.h1, clamp01(c.u));
  const pos = new THREE.Vector3(g.x, Math.max(0.2, y), g.z);
  const fy = Math.max(0.05 * c.H, c.frontier) * 0.92;
  let target: THREE.Vector3;
  if (t.look === 'center') target = new THREE.Vector3(0, c.H * 0.46, 0);
  else if (t.look === 'ahead') {
    const a = cv.getPointAt(clamp01(s + 0.06));
    target = new THREE.Vector3(a.x, fy, a.z);
    if (target.distanceTo(new THREE.Vector3(pos.x, fy, pos.z)) < 0.05) target.set(0, fy, 0);
  } else target = new THREE.Vector3(0, fy, 0);
  return { pos, target };
}

// ------------------------------------------------------------------ public evaluation
export function evalTrack(id: TrackId, c: Ctx, custom: CustomTrack | null): RawPose {
  const done = clamp01(c.u);
  const w = ease(clamp01((c.p - 0.4) / 0.6));
  switch (id) {
    case 'orbit':
      return cyl(30 + done * 720, 22 + 5 * Math.sin(done * Math.PI * 4), THREE.MathUtils.lerp(0.62, 1.05, ease(c.p)), w, c);
    case 'hover':
      return cyl(c.frozen.az, c.frozen.el, c.frozen.dm, w, c);
    case 'dolly': {
      const cv = dollyCurve(c);
      const pos = cv.getPointAt(clamp01(done * 0.85 + ease(done) * 0.15));
      const wd = ease(clamp01((done - 0.45) / 0.4));
      const ty = Math.max(0.05 * c.H, c.frontier) * 0.92 * (1 - wd) + c.H * 0.46 * wd;
      return { pos, target: new THREE.Vector3(0, ty, 0) };
    }
    case 'inside': {
      const cv = insideCurve(c);
      const s = clamp01(done * 0.9 + ease(done) * 0.1);
      const pos = cv.getPointAt(s);
      pos.y = Math.max(0.1, pos.y);
      const ahead = cv.getPointAt(clamp01(s + 0.08));
      const fy = Math.max(0.05 * c.H, c.frontier) * 0.86;
      ahead.y = THREE.MathUtils.lerp(ahead.y, fy, 0.55);
      const interiorTarget = ahead.lerp(new THREE.Vector3(0, fy, 0), 0.28);
      const wh = ease(clamp01((s - 0.68) / 0.22));
      const target = interiorTarget.lerp(new THREE.Vector3(0, c.H * 0.46, 0), wh);
      return { pos, target };
    }
    case 'custom': {
      const r = custom ? customPose(custom, c) : null;
      if (r) return r;
      break;
    }
    default: {
      const beats = BEATS[id];
      if (beats) {
        const b = beatParams(beats, done);
        return cyl(b.az, b.el, b.dm, b.w, c);
      }
    }
  }
  const b = beatParams(BEATS.auto!, done);
  return cyl(b.az, b.el, b.dm, b.w, c);
}
