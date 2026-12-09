import * as T from 'three';

// Work on private, world-space triangle soups so transforms and UV seams on the
// printable original survive both component extraction and fracture.
export function baked(mesh: T.Mesh) {
  const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  g.applyMatrix4(mesh.matrixWorld);
  g.computeBoundingBox();
  return new T.Mesh(g, mesh.material);
}

const key = (x: number, y: number, z: number) =>
  [Math.round(x * 1e6), Math.round(y * 1e6), Math.round(z * 1e6)].join(',');

function faceMaterials(g: T.BufferGeometry) {
  const ids = new Uint32Array(g.attributes.position.count / 3);
  for (const group of g.groups) ids.fill(group.materialIndex ?? 0, group.start / 3, (group.start + group.count) / 3);
  return ids;
}

class Triangles {
  private values: Record<string, number[]> = {};
  private geometry = new T.BufferGeometry();
  private count = 0;
  constructor(private source: T.BufferGeometry) {
    for (const name of Object.keys(source.attributes)) this.values[name] = [];
  }
  vertex(a: number, b = a, t = 0) {
    for (const [name, values] of Object.entries(this.values)) {
      const attr = this.source.attributes[name];
      for (let k = 0; k < attr.itemSize; k++) {
        const v = attr.getComponent(a, k);
        values.push(v + (attr.getComponent(b, k) - v) * t);
      }
    }
    this.count++;
  }
  face(material: number) {
    const groups = this.geometry.groups;
    const last = groups[groups.length - 1];
    if (last?.materialIndex === material) last.count += 3;
    else this.geometry.addGroup(this.count - 3, 3, material);
  }
  finish(material: T.Mesh['material']) {
    for (const [name, values] of Object.entries(this.values)) {
      this.geometry.setAttribute(name, new T.Float32BufferAttribute(values, this.source.attributes[name].itemSize));
    }
    this.geometry.computeBoundingBox();
    return new T.Mesh(this.geometry, material);
  }
}

export function islands(mesh: T.Mesh): T.Mesh[] {
  const g = mesh.geometry, p = g.attributes.position;
  const parent = Int32Array.from({ length: p.count / 3 }, (_, i) => i);
  const owners = new Map<string, number>();
  function root(i: number) {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  for (let i = 0; i < p.count; i++) {
    const k = key(p.getX(i), p.getY(i), p.getZ(i));
    const f = Math.floor(i / 3), neighbor = owners.get(k);
    if (neighbor === undefined) owners.set(k, f);
    else parent[root(f)] = root(neighbor);
  }
  const sets = new Map<number, number[]>();
  for (let f = 0; f < parent.length; f++) {
    const id = root(f);
    if (!sets.has(id)) sets.set(id, []);
    sets.get(id)!.push(f);
  }
  if (sets.size < 2) return [mesh];
  const sorted = [...sets.values()].sort((a, b) => b.length - a.length);
  const ids = faceMaterials(g);
  const builders = sorted.slice(0, 24).map(() => new Triangles(g));
  // Retain all overflow triangles with the final island.
  sorted.forEach((faces, index) => {
    const out = builders[Math.min(index, 23)];
    for (const f of faces) {
      for (let j = 0; j < 3; j++) out.vertex(f * 3 + j);
      out.face(ids[f]);
    }
  });
  g.dispose();
  return builders.map(out => out.finish(mesh.material));
}

// Estimate occupied area along parallel scanlines. Gaps between pillars must
// not contribute to their load-bearing section.
export function weakestInGroup(meshes: T.Mesh[]) {
  const box = new T.Box3();
  for (const mesh of meshes) box.union(mesh.geometry.boundingBox!);
  const height = box.max.y - box.min.y;
  if (height < 0.12) return;
  const levels = Array.from({ length: 49 }, (_, i) => {
    const y = box.min.y + height * (i + 0.501) / 49;
    const extent = new T.Box2();
    const segments: T.Vector2[][][] = [];
    for (const mesh of meshes) {
      const p = mesh.geometry.attributes.position;
      const lines: T.Vector2[][] = [];
      for (let i = 0; i < p.count; i += 3) {
        const line: T.Vector2[] = [];
        for (let j = 0; j < 3; j++) {
          const a = i + j, b = i + (j + 1) % 3;
          if ((p.getY(a) > y) === (p.getY(b) > y)) continue;
          const t = (y - p.getY(a)) / (p.getY(b) - p.getY(a));
          const point = new T.Vector2(T.MathUtils.lerp(p.getX(a), p.getX(b), t),
            T.MathUtils.lerp(p.getZ(a), p.getZ(b), t));
          extent.expandByPoint(point);
          line.push(point);
        }
        if (line.length === 2) lines.push(line);
      }
      if (lines.length) segments.push(lines);
    }
    let area = 0;
    const dz = extent.getSize(new T.Vector2()).y / 32;
    for (let row = 0; row < 32 && dz > 0; row++) {
      const z = extent.min.y + (row + 0.5) * dz;
      const intervals: number[][] = [];
      for (const lines of segments) {
        const xs = [];
        for (const [a,b] of lines) {
          if ((a.y > z) !== (b.y > z)) xs.push(a.x + (b.x-a.x)*(z-a.y)/(b.y-a.y));
        }
        xs.sort((a,b) => a-b);
        for (let k = 1; k < xs.length; k += 2) intervals.push([xs[k-1], xs[k]]);
      }
      intervals.sort((a,b) => a[0]-b[0]);
      let end = -Infinity;
      for (const [left,right] of intervals) {
        area += Math.max(0, right - Math.max(end,left)) * dz;
        end = Math.max(end,right);
      }
    }
    return { y, extent, area };
  });
  let best: typeof levels[number] | undefined;
  for (const [i, level] of levels.entries()) {
    const fraction = (level.y - box.min.y) / height;
    if (fraction < 0.16 || fraction > 0.8 || level.area <= 1e-6) continue;
    const below = Math.max(...levels.slice(0,i).map(s => s.area));
    const above = Math.max(...levels.slice(i+4).map(s => s.area));
    if (below > 0 && (level.area < 0.42 * Math.min(below, above) || above > 1.6 * level.area)
      && (!best || level.area < best.area)) best = level;
  }
  return best;
}

export function weakest(mesh: T.Mesh) {
  return weakestInGroup([mesh]);
}

type Vertex = [number, number, number];
export function cut(mesh: T.Mesh, y: number, capMaterial: T.Material) {
  const g = mesh.geometry, p = g.attributes.position;
  const halves = [new Triangles(g), new Triangles(g)], ids = faceMaterials(g);
  const points = new Map<string, T.Vector2>(), edges = new Map<string, Set<string>>();
  function segment(v: Vertex[]) {
    const ends = v.map(([a,b,t]) => {
      const x = T.MathUtils.lerp(p.getX(a), p.getX(b), t), z = T.MathUtils.lerp(p.getZ(a), p.getZ(b), t);
      const id = key(x, y, z);
      points.set(id, new T.Vector2(x,z));
      if (!edges.has(id)) edges.set(id, new Set());
      return id;
    });
    if (ends[0] !== ends[1]) {
      edges.get(ends[0])!.add(ends[1]); edges.get(ends[1])!.add(ends[0]);
    }
  }
  for (let i = 0; i < p.count; i += 3) {
    const polygons: Vertex[][] = [[], []], crossings: Vertex[] = [];
    for (let j = 0; j < 3; j++) {
      const a = i + j, b = i + (j + 1) % 3;
      const side = Number(p.getY(a) > y);
      polygons[side].push([a,a,0]);
      if (side !== Number(p.getY(b) > y)) {
        const v: Vertex = [a,b,(y - p.getY(a)) / (p.getY(b) - p.getY(a))];
        polygons[0].push(v); polygons[1].push(v); crossings.push(v);
      }
    }
    if (crossings.length === 2) segment(crossings);
    polygons.forEach((poly, side) => {
      for (let j = 1; j + 1 < poly.length; j++) {
        for (const v of [poly[0], poly[j], poly[j+1]]) halves[side].vertex(...v);
        halves[side].face(ids[i / 3]);
      }
    });
  }
  const loops: T.Vector2[][] = [];
  // Trace open contours from their endpoints before processing closed loops.
  for (const [start, neighbors] of [...edges].sort((a,b) => a[1].size-b[1].size)) {
    while (neighbors.size) {
      const loop = [points.get(start)!];
      let at = start;
      do {
        const next = edges.get(at)!.values().next().value;
        if (next === undefined) break;
        edges.get(at)!.delete(next); edges.get(next)!.delete(at);
        at = next;
        if (at !== start) loop.push(points.get(at)!);
      } while (at !== start);
      if (loop.length >= 3) loops.push(loop);
    }
  }
  const parts = halves.map(out => out.finish(mesh.material));
  const caps: number[][] = [[], []];
  // Fill each exterior outline once to render a solid printed fracture face.
  function inside(p: T.Vector2, loop: T.Vector2[]) {
    let hit = false;
    for (let i = 0,j = loop.length-1; i < loop.length; j=i++) {
      const a=loop[i], b=loop[j];
      if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) hit=!hit;
    }
    return hit;
  }
  loops.sort((a,b) => Math.abs(T.ShapeUtils.area(b))-Math.abs(T.ShapeUtils.area(a)));
  loops.forEach((outer,i) => {
    if (loops.slice(0,i).some(parent => inside(outer[0],parent))) return;
    const faces = T.ShapeUtils.triangulateShape(outer, []), vertices = outer;
    for (const face of faces) {
      for (const side of [0,1]) {
        for (const id of side ? face : [...face].reverse()) {
          const v = vertices[id]; caps[side].push(v.x,y,v.y);
        }
      }
    }
  });
  return parts.map((part,i) => {
    const cap = new T.BufferGeometry();
    cap.setAttribute('position',new T.Float32BufferAttribute(caps[i],3)); cap.computeVertexNormals();
    return [part,new T.Mesh(cap,capMaterial)];
  });
}

export interface VoxelBox {
  hx: number;
  hy: number;
  hz: number;
  cx: number;
  cy: number;
  cz: number;
}

/**
 * Groups meshes that physically touch/intersect in world space into single rigid bodies,
 * while keeping truly separated parts (e.g. print-in-place toys, gears, multi-part kits) independent.
 */
export function groupTouchingMeshes(meshes: T.Mesh[], eps = 0.045): T.Mesh[][] {
  if (meshes.length <= 1) return meshes.length ? [meshes] : [];
  const boxes = meshes.map((m) => m.geometry.boundingBox!.clone());
  const samples = meshes.map((m) => {
    const p = m.geometry.attributes.position;
    const step = Math.max(1, Math.floor(p.count / 900));
    const pts: number[] = [];
    for (let i = 0; i < p.count; i += step) {
      pts.push(p.getX(i), p.getY(i), p.getZ(i));
    }
    return pts;
  });

  const parent = Int32Array.from({ length: meshes.length }, (_, i) => i);
  const find = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Spatial grid per mesh for fast O(1) vertex proximity checks
  const cell = eps * 2.5;
  const inv = 1 / cell;
  const grids = samples.map((pts) => {
    const s = new Set<string>();
    for (let i = 0; i < pts.length; i += 3) {
      const gx = Math.round(pts[i] * inv);
      const gy = Math.round(pts[i + 1] * inv);
      const gz = Math.round(pts[i + 2] * inv);
      s.add(`${gx},${gy},${gz}`);
    }
    return s;
  });

  for (let i = 0; i < meshes.length; i++) {
    // A measurable clearance between bounding boxes is a separate printed part.
    const bi = boxes[i].clone().expandByScalar(1e-6);
    for (let j = i + 1; j < meshes.length; j++) {
      if (find(i) === find(j)) continue;
      if (!bi.intersectsBox(boxes[j])) continue;
      // Check if any sampled vertices of i fall inside or adjacent to j's voxel grid (or vice versa)
      const gi = grids[i], gj = grids[j];
      let touch = false;
      for (const k of gi) {
        if (gj.has(k)) { touch = true; break; }
        const [x, y, z] = k.split(',').map(Number);
        for (let dx = -1; dx <= 1 && !touch; dx++) {
          for (let dy = -1; dy <= 1 && !touch; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              if (gj.has(`${x + dx},${y + dy},${z + dz}`)) { touch = true; break; }
            }
          }
        }
        if (touch) break;
      }
      if (touch) unite(i, j);
    }
  }

  const map = new Map<number, T.Mesh[]>();
  for (let i = 0; i < meshes.length; i++) {
    const r = find(i);
    if (!map.has(r)) map.set(r, []);
    map.get(r)!.push(meshes[i]);
  }
  return [...map.values()];
}

/**
 * Voxelizes a mesh group into a greedy-merged list of tight-fitting local Boxes,
 * preserving hollow cavities, arches, courtyards, gear teeth, and overhangs so
 * dynamic-to-dynamic collisions never clip or explode.
 */
export function voxelizeToBoxes(meshes: T.Mesh[], center: T.Vector3, maxDim = 14): VoxelBox[] {
  const b = new T.Box3();
  for (const m of meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    if (!m.geometry.boundingBox!.isEmpty()) b.union(m.geometry.boundingBox!);
  }
  const sz = b.getSize(new T.Vector3());
  const maxAxis = Math.max(sz.x, sz.y, sz.z, 0.05);
  const step = maxAxis / maxDim;
  const nx = Math.max(1, Math.min(maxDim, Math.ceil(sz.x / step)));
  const ny = Math.max(1, Math.min(maxDim, Math.ceil(sz.y / step)));
  const nz = Math.max(1, Math.min(maxDim, Math.ceil(sz.z / step)));
  const dx = sz.x / nx, dy = sz.y / ny, dz = sz.z / nz;

  const grid = new Uint8Array(nx * ny * nz);
  const idx = (x: number, y: number, z: number) => (y * nz + z) * nx + x;
  const markTri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => {
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - b.min.x) / dx));
    const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - b.min.x) / dx));
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - b.min.y) / dy));
    const maxY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - b.min.y) / dy));
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - b.min.z) / dz));
    const maxZ = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - b.min.z) / dz));
    // Sub-sample triangle surface so thin diagonal walls stay watertight in the voxel grid
    if (maxX === minX && maxY === minY && maxZ === minZ) {
      grid[idx(minX, minY, minZ)] = 1;
      return;
    }
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ) + 1;
    const n = Math.min(8, span * 2);
    for (let u = 0; u <= n; u++) {
      const fu = u / n;
      for (let v = 0; v <= n - u; v++) {
        const fv = v / n;
        const fw = 1 - fu - fv;
        const px = ax * fw + bx * fu + cx * fv;
        const py = ay * fw + by * fu + cy * fv;
        const pz = az * fw + bz * fu + cz * fv;
        const gx = Math.min(nx - 1, Math.max(0, Math.floor((px - b.min.x) / dx)));
        const gy = Math.min(ny - 1, Math.max(0, Math.floor((py - b.min.y) / dy)));
        const gz = Math.min(nz - 1, Math.max(0, Math.floor((pz - b.min.z) / dz)));
        grid[idx(gx, gy, gz)] = 1;
      }
    }
  };

  for (const m of meshes) {
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i += 3) {
      markTri(
        p.getX(i), p.getY(i), p.getZ(i),
        p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1),
        p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)
      );
    }
  }

  // Greedy 3D box merging
  const visited = new Uint8Array(nx * ny * nz);
  const out: VoxelBox[] = [];
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const id = idx(x, y, z);
        if (!grid[id] || visited[id]) continue;
        let wx = 1;
        while (x + wx < nx && grid[idx(x + wx, y, z)] && !visited[idx(x + wx, y, z)]) wx++;
        let wz = 1;
        outerZ: while (z + wz < nz) {
          for (let ix = x; ix < x + wx; ix++) {
            const k = idx(ix, y, z + wz);
            if (!grid[k] || visited[k]) break outerZ;
          }
          wz++;
        }
        let wy = 1;
        outerY: while (y + wy < ny) {
          for (let iz = z; iz < z + wz; iz++) {
            for (let ix = x; ix < x + wx; ix++) {
              const k = idx(ix, y + wy, iz);
              if (!grid[k] || visited[k]) break outerY;
            }
          }
          wy++;
        }
        for (let iy = y; iy < y + wy; iy++)
          for (let iz = z; iz < z + wz; iz++)
            for (let ix = x; ix < x + wx; ix++)
              visited[idx(ix, iy, iz)] = 1;

        out.push({
          hx: Math.max(0.004, wx * dx * 0.5),
          hy: Math.max(0.004, wy * dy * 0.5),
          hz: Math.max(0.004, wz * dz * 0.5),
          cx: b.min.x + (x + wx * 0.5) * dx - center.x,
          cy: b.min.y + (y + wy * 0.5) * dy - center.y,
          cz: b.min.z + (z + wz * 0.5) * dz - center.z,
        });
      }
    }
  }
  if (!out.length) {
    out.push({
      hx: Math.max(0.01, sz.x * 0.5),
      hy: Math.max(0.01, sz.y * 0.5),
      hz: Math.max(0.01, sz.z * 0.5),
      cx: b.min.x + sz.x * 0.5 - center.x,
      cy: b.min.y + sz.y * 0.5 - center.y,
      cz: b.min.z + sz.z * 0.5 - center.z,
    });
  }
  return out;
}
