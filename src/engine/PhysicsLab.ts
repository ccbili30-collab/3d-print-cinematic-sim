import * as T from 'three';
import * as C from 'cannon-es';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { MaterialMode } from './PrintMaterial';
import { baked, cut, groupTouchingMeshes, islands, voxelizeToBoxes, weakestInGroup } from './PhysicsGeometry';

const strength = { silk: 22, jade: 34, pla: 48, resin: 70 };
type Piece = { body: C.Body; group: T.Group; initial: C.Vec3 };
const vec = (v: T.Vector3) => new C.Vec3(v.x, v.y, v.z);

function groupBounds(meshes: T.Mesh[]): T.Box3 {
  const b = new T.Box3();
  for (const m of meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    if (!m.geometry.boundingBox!.isEmpty()) b.union(m.geometry.boundingBox!);
  }
  return b;
}

export class PhysicsLab {
  private world = new C.World({ gravity: new C.Vec3(0, -9.8, 0), allowSleep: true });
  private pieces: Piece[] = [];
  private picks = new Map<T.Object3D, Piece>();
  private bed = new C.Body({ mass: 0, shape: new C.Plane() });
  private multipart = false;
  private tacks = new Map<Piece, C.LockConstraint>();
  private impacted = new Set<Piece>();
  get tackedCount() { return this.tacks.size; }
  private lower?: Piece;
  private upper?: Piece;
  private lock?: C.LockConstraint;
  private ring?: T.Mesh<T.RingGeometry, T.MeshBasicMaterial>;
  private cap = new T.MeshStandardMaterial({ color: 0xe8e0d2, roughness: 0.78, side: T.DoubleSide });
  private ray = new T.Raycaster();
  private plane = new T.Plane();
  private target = new T.Vector3();
  private grab?: { piece: Piece; local: C.Vec3; id: number };
  private sound?: AudioContext;
  private events = new AbortController();
  private impact = 0;
  snapped = false;
  get hasWeakPoint() {
    return !!this.upper;
  }
  get count() {
    return this.pieces.length - Number(!!this.lock);
  }

  constructor(
    private scene: T.Scene,
    private original: T.Group,
    private camera: T.Camera,
    private controls: OrbitControls,
    private canvas: HTMLCanvasElement,
    private mode: () => MaterialMode,
    private audible: () => boolean
  ) {
    this.world.broadphase = new C.SAPBroadphase(this.world);
    const mat = new C.Material('pla');
    this.world.defaultContactMaterial = new C.ContactMaterial(mat, mat, { friction: 0.45, restitution: 0.18 });

    const bed = this.bed;
    bed.material = mat;
    bed.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(bed);

    const sources: T.Mesh[] = [];
    original.updateWorldMatrix(true, true);
    original.traverseVisible((o) => {
      if (!(o instanceof T.Mesh) || /^infill/i.test(o.name)) return;
      const mats: T.Material[] = Array.isArray(o.material) ? o.material : [o.material];
      if (!mats.every((m) => /^infill/i.test(m.name))) sources.push(baked(o));
    });

    // Extract disconnected islands from every mesh, then merge meshes that physically touch/overlap
    const rawIslands: T.Mesh[] = [];
    for (const s of sources) {
      for (const isl of islands(s)) rawIslands.push(isl);
    }
    const groups = groupTouchingMeshes(rawIslands);

    this.multipart = groups.length > 1;

    // Pick the tallest/largest connected body for weak-point fracture analysis
    const score = (g: T.Mesh[]) => {
      const b = groupBounds(g);
      const sz = b.getSize(new T.Vector3());
      return sz.y * Math.cbrt(Math.max(1e-6, sz.x * sz.y * sz.z));
    };
    groups.sort((a, b) => score(b) - score(a));

    let targetGroup: T.Mesh[] | undefined;
    let neck: ReturnType<typeof weakestInGroup>;
    for (const g of groups) {
      neck = weakestInGroup(g);
      if (neck) {
        targetGroup = g;
        break;
      }
    }

    for (const g of groups) {
      if (g !== targetGroup) this.add(g, mat);
    }

    if (targetGroup && neck) {
      const lowerMeshes: T.Mesh[] = [];
      const upperMeshes: T.Mesh[] = [];
      for (const m of targetGroup) {
        const mb = m.geometry.boundingBox!;
        if (mb.max.y <= neck.y + 1e-4) {
          lowerMeshes.push(m);
        } else if (mb.min.y >= neck.y - 1e-4) {
          upperMeshes.push(m);
        } else {
          const [bot, top] = cut(m, neck.y, this.cap);
          m.geometry.dispose();
          for (const bm of bot) if (bm.geometry.attributes.position.count > 0) lowerMeshes.push(bm);
          for (const tm of top) if (tm.geometry.attributes.position.count > 0) upperMeshes.push(tm);
        }
      }

      if (lowerMeshes.length && upperMeshes.length) {
        this.lower = this.add(lowerMeshes, mat);
        this.upper = this.add(upperMeshes, mat);
        const extent = neck.extent;
        const center = extent.getCenter(new T.Vector2());
        const span = extent.getSize(new T.Vector2());
        this.ring = new T.Mesh(
          new T.RingGeometry(0.96, 1, 80),
          new T.MeshBasicMaterial({ color: 0xff4747, transparent: true, opacity: 0.55, side: T.DoubleSide, depthWrite: false })
        );
        this.ring.rotation.x = -Math.PI / 2;
        this.ring.scale.set(span.x * 0.62 + 0.02, span.y * 0.62 + 0.02, 1);
        this.ring.position.set(center.x, neck.y, center.y).sub(this.lower.group.position);
        this.lower.group.add(this.ring);
        bed.addEventListener('collide', (e: { body: C.Body; contact: C.ContactEquation }) => {
          if (e.body === this.upper?.body || e.body === this.lower?.body) {
            this.impact = Math.max(this.impact, Math.abs(e.contact.getImpactVelocityAlongNormal()));
          }
        });
      } else {
        this.add([...lowerMeshes, ...upperMeshes], mat);
      }
    }

    original.visible = false;
    this.reset();
    const options = { capture: true, signal: this.events.signal };
    canvas.addEventListener('pointerdown', this.down, options);
    canvas.addEventListener('pointermove', this.move, options);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      canvas.addEventListener(type, this.up, options);
    }
  }

  private add(meshes: T.Mesh[], mat: C.Material): Piece {
    const bounds = groupBounds(meshes);
    const center = bounds.getCenter(new T.Vector3());
    const sz = bounds.getSize(new T.Vector3());
    const boxes = voxelizeToBoxes(meshes, center, 14);
    const vol = boxes.reduce((acc, b) => acc + b.hx * b.hy * b.hz * 8, 0);

    const body = new C.Body({
      mass: Math.max(0.05, Math.min(25, vol * 1.4 || sz.x * sz.y * sz.z)),
      position: vec(center),
      material: mat,
      linearDamping: 0.14,
      angularDamping: 0.22,
    });
    for (const b of boxes) {
      // Shrink each voxel box by a tiny 1.5mm margin so touching halves never snag at rest
      body.addShape(
        new C.Box(new C.Vec3(Math.max(0.002, b.hx - 0.0015), Math.max(0.002, b.hy - 0.0015), Math.max(0.002, b.hz - 0.0015))),
        new C.Vec3(b.cx, b.cy, b.cz)
      );
    }

    const group = new T.Group();
    group.add(...meshes);
    group.position.copy(center);
    this.scene.add(group);
    this.world.addBody(body);

    const piece: Piece = { body, group, initial: body.position.clone() };
    for (const m of meshes) {
      m.position.sub(center);
      m.castShadow = m.receiveShadow = true;
      this.picks.set(m, piece);
    }
    body.addEventListener('collide', (e: { contact: C.ContactEquation }) => {
      if (Math.abs(e.contact.getImpactVelocityAlongNormal()) > Math.sqrt(14) * 0.75) this.impacted.add(piece);
    });
    this.pieces.push(piece);
    return piece;
  }

  reset() {
    this.release();
    for (const tack of this.tacks.values()) this.world.removeConstraint(tack);
    this.tacks.clear();
    this.impacted.clear();
    if (this.lock) this.world.removeConstraint(this.lock);
    for (const { body, group, initial } of this.pieces) {
      body.position.copy(initial);
      body.quaternion.set(0, 0, 0, 1);
      body.velocity.setZero();
      body.angularVelocity.setZero();
      body.force.setZero();
      body.torque.setZero();
      body.sleep();
      body.aabbNeedsUpdate = true;
      group.position.copy(initial);
      group.quaternion.identity();
      group.updateMatrixWorld(true);
    }
    if (this.lower && this.upper) {
      this.lock = new C.LockConstraint(this.lower.body, this.upper.body);
      this.lock.collideConnected = false;
      this.world.addConstraint(this.lock);
      this.lower.body.sleep();
      this.upper.body.sleep();
      if (this.ring) this.ring.visible = true;
    }
    if (this.multipart) {
      for (const piece of this.pieces) {
        if (piece === this.upper) continue;
        const tack = new C.LockConstraint(this.bed, piece.body);
        tack.collideConnected = true;
        this.world.addConstraint(tack);
        this.tacks.set(piece, tack);
        piece.body.sleep();
      }
    }
    this.snapped = false;
    this.impact = 0;
  }

  snap() {
    if (!this.lock || !this.upper || !this.lower) return;
    this.world.removeConstraint(this.lock);
    this.lock = undefined;
    this.snapped = true;
    if (this.ring) this.ring.visible = false;
    const body = this.upper.body;
    this.lower.body.wakeUp();
    body.wakeUp();
    // Lift slightly off the shared cut plane so voxel colliders never snag on separation, then tip cleanly
    body.position.y += 0.025;
    body.aabbNeedsUpdate = true;
    body.velocity.set(0.65, 0.9, 0.45);
    body.angularVelocity.set(1.4, 0.3, -2.8);
    this.clickSound(false);
  }

  private clickSound(light: boolean) {
    if (this.audible()) {
      this.unlockSound();
      if (!this.sound) return;
      const ctx = this.sound;
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * (light ? 0.025 : 0.065)), ctx.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (light ? 0.13 : 0.36) * Math.exp((-8 * i) / samples.length);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start();
    }
  }

  breakTack(piece: Piece | undefined = this.tacks.keys().next().value) {
    if (piece === this.upper && this.lock) piece = this.lower;
    if (!piece) return false;
    const tack = this.tacks.get(piece);
    if (!tack) return false;
    this.world.removeConstraint(tack);
    this.tacks.delete(piece);
    piece.body.wakeUp();
    this.clickSound(true);
    return true;
  }

  private unlockSound() {
    if (this.audible() && typeof AudioContext !== 'undefined') {
      this.sound ??= new AudioContext();
      if (this.sound.state === 'suspended') void this.sound.resume().catch(() => {});
    }
  }

  private pointer(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
  }

  private down = (e: PointerEvent) => {
    if (this.grab || e.button !== 0) return;
    this.pointer(e);
    const hit = this.ray.intersectObjects([...this.picks.keys()], false)[0];
    if (!hit) return;
    const piece = this.picks.get(hit.object)!;
    this.grab = { piece, id: e.pointerId, local: piece.body.pointToLocalFrame(vec(hit.point)) };
    this.plane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new T.Vector3()), hit.point);
    this.target.copy(hit.point);
    piece.body.wakeUp();
    if (this.lock && (piece === this.upper || piece === this.lower)) {
      this.upper!.body.wakeUp();
      this.lower!.body.wakeUp();
    }
    this.controls.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    e.stopImmediatePropagation();
    this.unlockSound();
  };

  private move = (e: PointerEvent) => {
    if (this.grab?.id !== e.pointerId) return;
    this.pointer(e);
    this.ray.ray.intersectPlane(this.plane, this.target);
  };

  private up = (e: PointerEvent) => {
    if (this.grab?.id === e.pointerId) this.release();
  };

  private release() {
    if (!this.grab) return;
    const id = this.grab.id;
    this.grab = undefined;
    this.controls.enabled = true;
    if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
  }

  update(dt: number, time: number) {
    const threshold = strength[this.mode()];
    if (this.grab) {
      const { piece, local } = this.grab;
      const body = piece.body;
      const anchor = body.pointToWorldFrame(local);
      const delta = vec(this.target).vsub(anchor);
      const force = delta.scale(80).vsub(body.getVelocityAtWorldPoint(anchor, new C.Vec3()).scale(12));
      const released = force.length() > 14 && this.breakTack(piece);
      if (!released && piece === this.upper && force.length() > threshold) this.snap();
      body.applyForce(force.scale(body.mass), anchor.vsub(body.position));
    }
    this.world.step(1 / 60, dt, 4);
    for (const piece of this.impacted) this.breakTack(piece);
    this.impacted.clear();
    if (this.impact > Math.sqrt(threshold) * 0.75) this.snap();
    this.impact = 0;
    for (const { body, group } of this.pieces) {
      group.position.copy(body.position);
      group.quaternion.copy(body.quaternion);
    }
    if (this.ring) this.ring.material.opacity = 0.46 + 0.18 * Math.sin(time * 4);
  }

  dispose() {
    this.release();
    this.events.abort();
    this.original.visible = true;
    for (const { group } of this.pieces) group.removeFromParent();
    for (const mesh of this.picks.keys()) (mesh as T.Mesh).geometry.dispose();
    this.ring?.geometry.dispose();
    this.ring?.material.dispose();
    this.cap.dispose();
    if (this.sound) void this.sound.close();
  }
}
