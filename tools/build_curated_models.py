"""
Builds and curates 4 high-detail multi-color 3D-printable GLB models for the showcase:
  1. dragon.glb        : 翡翠祥龙 (Stanford Dragon on ornate museum plinth w/ real 3D Gyroid infill)
  2. cyber-helmet.glb  : 赛博头盔 (DamagedHelmet quantized into 6-color Bambu AMS PLA/Silk + mecha stand)
  3. toy-car.glb       : 复古玩具车 (ToyCar quantized from albedo texture into multi-color PLA/Silk)
  4. tourbillon.glb    : 机械陀飞轮 (Procedural horological planetary tourbillon w/ real 3D Gyroid infill)

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --python tools/build_curated_models.py -- public/models /tmp/khronos_dl
"""
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.abspath(ARGV[0]) if len(ARGV) >= 1 else os.path.abspath("public/models")
SRC_DIR = os.path.abspath(ARGV[1]) if len(ARGV) >= 2 else "/tmp/khronos_dl"
os.makedirs(OUT_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, rough=0.45, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
    return m


def link_bmesh(name, bm, mat, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    if smooth:
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    return obj


def export_glb(objs, filename):
    # Purge unused images/textures so no big PNGs get packed into GLB
    for img in list(bpy.data.images):
        bpy.data.images.remove(img, do_unlink=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
    )
    size_kb = os.path.getsize(path) / 1024.0
    print(f"[export] {filename}: {size_kb:.1f} KB ({len(objs)} objs)")


def find_linked_image(mat, input_name):
    if not mat or not mat.use_nodes:
        return None
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return None
    inp = bsdf.inputs.get(input_name)
    if not inp or not inp.is_linked:
        return None
    # BFS back through shader nodes to find TEX_IMAGE
    stack = [inp.links[0].from_node]
    visited = set()
    while stack:
        node = stack.pop()
        if node in visited:
            continue
        visited.add(node)
        if node.type == "TEX_IMAGE" and node.image:
            return node.image
        for i in node.inputs:
            if i.is_linked:
                stack.append(i.links[0].from_node)
    return None


def sample_image_per_poly(mesh, img):
    """Returns (N_polys, 3) float32 array of RGB values sampled at each polygon's average UV."""
    w, h = img.size[0], img.size[1]
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape((h, w, 4))[:, :, :3]

    uv_layer = mesh.uv_layers.active
    n_polys = len(mesh.polygons)
    if not uv_layer:
        return np.full((n_polys, 3), 0.7, dtype=np.float32)

    n_loops = len(mesh.loops)
    uvs = np.empty(n_loops * 2, dtype=np.float32)
    uv_layer.data.foreach_get("uv", uvs)
    uvs = uvs.reshape((n_loops, 2))

    loop_starts = np.empty(n_polys, dtype=np.int32)
    loop_totals = np.empty(n_polys, dtype=np.int32)
    mesh.polygons.foreach_get("loop_start", loop_starts)
    mesh.polygons.foreach_get("loop_total", loop_totals)

    # Fast vectorized average UV for triangles (most glTF meshes are triangulated)
    if np.all(loop_totals == 3):
        u = (uvs[loop_starts, 0] + uvs[loop_starts + 1, 0] + uvs[loop_starts + 2, 0]) / 3.0
        v = (uvs[loop_starts, 1] + uvs[loop_starts + 1, 1] + uvs[loop_starts + 2, 1]) / 3.0
    else:
        u = np.empty(n_polys, dtype=np.float32)
        v = np.empty(n_polys, dtype=np.float32)
        for i in range(n_polys):
            s = loop_starts[i]
            e = s + loop_totals[i]
            u[i] = uvs[s:e, 0].mean()
            v[i] = uvs[s:e, 1].mean()

    ix = np.clip((np.mod(u, 1.0) * (w - 1)).astype(np.int32), 0, w - 1)
    iy = np.clip((np.mod(v, 1.0) * (h - 1)).astype(np.int32), 0, h - 1)
    return px[iy, ix]


def build_gyroid_infill_mesh(name, radius, z0, z1, freq=18.0, thickness=0.012, res_xy=34, res_z=10, mat=None):
    """
    Generates a real 3D physical Gyroid infill lattice clipped to a cylinder of given radius and [z0, z1].
    Uses clean quad ribbons along the gyroid zero-isosurface slices so it's lightweight and looks
    extraordinary in both normal layer-by-layer printing and X-Ray / cutaway views!
    """
    bm = bmesh.new()
    # Build intersecting sinusoidal gyroid walls (2 orthogonal families that shift phase with Z,
    # faithfully matching real FDM Gyroid infill toolpaths!)
    n_lines = 9
    step = (2.0 * radius) / (n_lines + 1)
    zs = np.linspace(z0, z1, res_z)
    ts = np.linspace(-radius, radius, res_xy)
    amp = step * 0.36
    k = math.pi / step

    for axis in (0, 1):
        for li in range(-n_lines // 2, n_lines // 2 + 1):
            base = li * step
            grid = []
            for zi, z in enumerate(zs):
                phase = (z - z0) * freq * 0.65 + (math.pi * 0.5 if axis == 1 else 0.0)
                row = []
                for t in ts:
                    w = base + amp * math.sin(t * k + phase)
                    x, y = (t, w) if axis == 0 else (w, t)
                    if x * x + y * y <= (radius * 0.96) ** 2:
                        row.append(bm.verts.new((x, y, z)))
                    else:
                        row.append(None)
                grid.append(row)
            for zi in range(len(zs) - 1):
                for ti in range(len(ts) - 1):
                    v00 = grid[zi][ti]
                    v01 = grid[zi][ti + 1]
                    v11 = grid[zi + 1][ti + 1]
                    v10 = grid[zi + 1][ti]
                    if v00 and v01 and v11 and v10:
                        try:
                            bm.faces.new((v00, v01, v11, v10))
                        except ValueError:
                            pass

    return link_bmesh(name, bm, mat, smooth=False)


def assign_by_connected_components(mesh, poly_mat_idx, merge_dist=0.0):
    """
    Smooths material assignment by connected mesh components so every panel/part gets
    one crisp, uniform filament color with zero jagged triangle speckles.
    When merge_dist <= 0, uses exact topological vertex connectivity (keeps distinct UV/material islands separate).
    """
    bm = bmesh.new()
    bm.from_mesh(mesh)
    n_faces = len(bm.faces)
    face_adj = [set() for _ in range(n_faces)]
    if merge_dist <= 0.0:
        for e in bm.edges:
            if len(e.link_faces) == 2:
                f0, f1 = e.link_faces[0].index, e.link_faces[1].index
                face_adj[f0].add(f1)
                face_adj[f1].add(f0)
    else:
        inv = 1.0 / merge_dist
        vert_buckets = {}
        for f in bm.faces:
            for v in f.verts:
                key = (int(round(v.co.x * inv)), int(round(v.co.y * inv)), int(round(v.co.z * inv)))
                lst = vert_buckets.get(key)
                if lst is None:
                    vert_buckets[key] = [f.index]
                else:
                    lst.append(f.index)
        for flist in vert_buckets.values():
            if 1 < len(flist) < 32:
                for i in range(len(flist)):
                    fi = flist[i]
                    for j in range(i + 1, len(flist)):
                        fj = flist[j]
                        face_adj[fi].add(fj)
                        face_adj[fj].add(fi)

    visited = np.zeros(n_faces, dtype=bool)
    out = poly_mat_idx.copy()
    comps = []
    for start in range(n_faces):
        if visited[start]:
            continue
        stack = [start]
        visited[start] = True
        comp = []
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nxt in face_adj[cur]:
                if not visited[nxt]:
                    visited[nxt] = True
                    stack.append(nxt)
        comps.append(comp)
        vals = poly_mat_idx[comp]
        counts = np.bincount(vals)
        majority = int(np.argmax(counts))
        out[comp] = majority
    bm.free()
    return out, comps


# ==============================================================================
# 1. DRAGON (翡翠祥龙 — Stanford Dragon + Ornate Plinth + Real Gyroid Infill)
# ==============================================================================
def build_dragon():
    print("\n--- Building dragon.glb ---")
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC_DIR, "DragonAttenuation.glb"))

    dragon = None
    for o in list(bpy.data.objects):
        if o.type == "MESH" and "Dragon" in o.name:
            dragon = o
        elif o.type == "MESH":
            bpy.data.objects.remove(o, do_unlink=True)

    assert dragon is not None, "Dragon mesh not found!"
    bpy.context.view_layer.objects.active = dragon
    dragon.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Rebuild cleanly via bmesh to clear any glTF custom split normals / dark tangent artifacts
    # and guarantee 100% outward-facing smooth normals
    bm_d = bmesh.new()
    bm_d.from_mesh(dragon.data)
    bmesh.ops.recalc_face_normals(bm_d, faces=bm_d.faces)
    xs = [v.co.x for v in bm_d.verts]
    ys = [v.co.y for v in bm_d.verts]
    zs = [v.co.z for v in bm_d.verts]
    cx, cy, minz = 0.5 * (min(xs) + max(xs)), 0.5 * (min(ys) + max(ys)), min(zs)
    plinth_h = 0.34
    for v in bm_d.verts:
        v.co.x -= cx
        v.co.y -= cy
        v.co.z = (v.co.z - minz) + plinth_h - 0.015
    bpy.data.objects.remove(dragon, do_unlink=True)

    # Vibrant Imperial Emerald-Jade Silk filament (name contains 'gold' -> silk sheen in PrintMaterial.ts!)
    mat_jade_silk = make_mat("imperial_jade_gold", (0.04, 0.64, 0.36), rough=0.28, metal=0.28)
    mat_obsidian = make_mat("obsidian_plinth", (0.06, 0.065, 0.075), rough=0.46, metal=0.0)
    mat_gold_trim = make_mat("gold_silk_trim", (0.90, 0.64, 0.14), rough=0.26, metal=0.45)
    mat_infill = make_mat("infill_jade", (0.04, 0.50, 0.28), rough=0.5, metal=0.0)

    dragon_clean = link_bmesh("Imperial_Dragon", bm_d, mat_jade_silk, smooth=True)

    # Build ornate stepped octagonal museum plinth
    bm_base = bmesh.new()
    bmesh.ops.create_cone(
        bm_base, cap_ends=True, cap_tris=False, segments=8,
        radius1=1.95, radius2=1.82, depth=0.14,
        matrix=Matrix.Translation((0, 0, 0.07)) @ Matrix.Rotation(math.pi / 8, 4, "Z")
    )
    bmesh.ops.create_cone(
        bm_base, cap_ends=True, cap_tris=False, segments=8,
        radius1=1.68, radius2=1.68, depth=0.10,
        matrix=Matrix.Translation((0, 0, 0.19)) @ Matrix.Rotation(math.pi / 8, 4, "Z")
    )
    bmesh.ops.create_cone(
        bm_base, cap_ends=True, cap_tris=False, segments=8,
        radius1=1.78, radius2=1.70, depth=0.10,
        matrix=Matrix.Translation((0, 0, 0.29)) @ Matrix.Rotation(math.pi / 8, 4, "Z")
    )
    plinth_obj = link_bmesh("Plinth_Obsidian", bm_base, mat_obsidian, smooth=False)

    # Gold silk trim rings around the plinth
    bm_gold = bmesh.new()
    for z, r1, r2, h in ((0.145, 1.84, 1.84, 0.025), (0.245, 1.79, 1.79, 0.025), (0.34, 1.71, 1.66, 0.02)):
        bmesh.ops.create_cone(
            bm_gold, cap_ends=True, cap_tris=False, segments=8,
            radius1=r1, radius2=r2, depth=h,
            matrix=Matrix.Translation((0, 0, z)) @ Matrix.Rotation(math.pi / 8, 4, "Z")
        )
    gold_obj = link_bmesh("Plinth_GoldTrim", bm_gold, mat_gold_trim, smooth=False)

    # Real 3D Gyroid infill core inside the plinth
    infill_obj = build_gyroid_infill_mesh(
        "Infill_DragonPlinth", radius=1.52, z0=0.02, z1=0.31, freq=12.0, res_xy=32, res_z=8, mat=mat_infill
    )

    export_glb([dragon_clean, plinth_obj, gold_obj, infill_obj], "dragon.glb")


# ==============================================================================
# 2. CYBER HELMET (赛博头盔 — DamagedHelmet quantized cleanly by panel + stand)
# ==============================================================================
def build_cyber_helmet():
    print("\n--- Building cyber-helmet.glb ---")
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC_DIR, "DamagedHelmet.glb"))

    helmet = next(o for o in bpy.data.objects if o.type == "MESH")
    bpy.context.view_layer.objects.active = helmet
    helmet.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    src_mat = helmet.data.materials[0]
    img_base = find_linked_image(src_mat, "Base Color")
    img_emis = find_linked_image(src_mat, "Emission Color")

    base_rgb = sample_image_per_poly(helmet.data, img_base) if img_base else np.full((len(helmet.data.polygons), 3), 0.5)
    emis_rgb = sample_image_per_poly(helmet.data, img_emis) if img_emis else np.zeros((len(helmet.data.polygons), 3))

    # Curated 6-filament Bambu AMS sci-fi palette
    mats = [
        make_mat("silver_armor_silk", (0.78, 0.81, 0.86), rough=0.30, metal=0.35),   # 0: light titanium armor
        make_mat("titan_gunmetal", (0.20, 0.23, 0.28), rough=0.34, metal=0.30),      # 1: mid gunmetal frame
        make_mat("visor_glass", (0.04, 0.05, 0.07), rough=0.22, metal=0.20),         # 2: smoked dark visor
        make_mat("amber_gold_silk", (0.92, 0.48, 0.06), rough=0.26, metal=0.45),     # 3: burnt gold/orange trim
        make_mat("neon_cyan_trim", (0.05, 0.88, 0.96), rough=0.24, metal=0.35),      # 4: glowing cyan HUD/vents
        make_mat("crimson_accent", (0.78, 0.09, 0.07), rough=0.42, metal=0.0),       # 5: battle crimson accent
    ]

    helmet.data.materials.clear()
    for m in mats:
        helmet.data.materials.append(m)

    r, g, b = base_rgb[:, 0], base_rgb[:, 1], base_rgb[:, 2]
    er, eg, eb = emis_rgb[:, 0], emis_rgb[:, 1], emis_rgb[:, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    emis_lum = 0.299 * er + 0.587 * eg + 0.114 * eb
    maxc = np.maximum(np.maximum(r, g), b)
    minc = np.minimum(np.minimum(r, g), b)
    sat = (maxc - minc) / (maxc + 1e-5)

    mat_idx = np.ones(len(helmet.data.polygons), dtype=np.int32)  # default gunmetal
    mat_idx[lum > 0.36] = 0
    mat_idx[lum < 0.16] = 2
    warm = (sat > 0.26) & (r > b * 1.4) & (r > 0.16)
    mat_idx[warm & (g >= r * 0.38)] = 3
    mat_idx[warm & (g < r * 0.38)] = 5
    mat_idx[(emis_lum > 0.22) & (eb + eg > er * 1.1)] = 4

    # Smooth by exact topological islands (keeps visor, armor shells, tubes, and vents cleanly separated!)
    mat_idx, comps = assign_by_connected_components(helmet.data, mat_idx, merge_dist=0.0)

    # Identify the iconic front face visor dome & cheek accents cleanly
    centers = np.array([p.center for p in helmet.data.polygons], dtype=np.float32)
    for comp in comps:
        c_pts = centers[comp]
        mean_y = float(c_pts[:, 1].mean())
        mean_z = float(c_pts[:, 2].mean())
        span_x = float(c_pts[:, 0].max() - c_pts[:, 0].min())
        # The curved front visor plate sits at front (-Y) and mid-height Z
        if len(comp) > 120 and mean_y < -0.35 and -0.25 < mean_z < 0.50 and span_x > 0.65:
            mat_idx[comp] = 2  # sleek obsidian visor_glass!

    helmet.data.polygons.foreach_set("material_index", mat_idx)
    helmet.data.polygons.foreach_set("use_smooth", [True] * len(helmet.data.polygons))

    # Ground helmet onto a sleek hexagonal mecha display stand
    bb = [Vector(c) for c in helmet.bound_box]
    cx = 0.5 * (min(v.x for v in bb) + max(v.x for v in bb))
    cy = 0.5 * (min(v.y for v in bb) + max(v.y for v in bb))
    minz = min(v.z for v in bb)
    stand_h = 0.36
    for v in helmet.data.vertices:
        v.co.x -= cx
        v.co.y -= cy
        v.co.z = (v.co.z - minz) + stand_h - 0.08
    helmet.data.update()

    # Build hexagonal mecha display stand
    bm_stand = bmesh.new()
    bmesh.ops.create_cone(
        bm_stand, cap_ends=True, cap_tris=False, segments=6,
        radius1=0.88, radius2=0.76, depth=0.14,
        matrix=Matrix.Translation((0, 0, 0.07))
    )
    bmesh.ops.create_cone(
        bm_stand, cap_ends=True, cap_tris=False, segments=6,
        radius1=0.46, radius2=0.42, depth=0.26,
        matrix=Matrix.Translation((0, 0, 0.25))
    )
    stand_obj = link_bmesh("MechaStand_Base", bm_stand, mats[1], smooth=False)

    bm_ring = bmesh.new()
    bmesh.ops.create_cone(
        bm_ring, cap_ends=True, cap_tris=False, segments=6,
        radius1=0.78, radius2=0.78, depth=0.026,
        matrix=Matrix.Translation((0, 0, 0.145))
    )
    ring_obj = link_bmesh("MechaStand_Trim", bm_ring, mats[3], smooth=False)

    export_glb([helmet, stand_obj, ring_obj], "cyber-helmet.glb")


# ==============================================================================
# 3. TOY CAR (复古玩具车 — Khronos ToyCar cleanly panel-colored in Bambu PLA/Silk)
# ==============================================================================
def build_toy_car():
    print("\n--- Building toy-car.glb ---")
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC_DIR, "ToyCar.glb"))

    car = None
    glass = None
    for o in list(bpy.data.objects):
        if o.type == "MESH" and o.name == "ToyCar":
            car = o
        elif o.type == "MESH" and o.name == "Glass":
            glass = o
        elif o.type == "MESH":
            bpy.data.objects.remove(o, do_unlink=True)

    assert car is not None, "ToyCar mesh not found!"
    for o in [x for x in (car, glass) if x]:
        bpy.context.view_layer.objects.active = o
        o.select_set(True)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        o.select_set(False)

    src_mat = car.data.materials[0]
    img_base = find_linked_image(src_mat, "Base Color")
    rgb = sample_image_per_poly(car.data, img_base) if img_base else np.full((len(car.data.polygons), 3), 0.5)

    # First classify each polygon roughly: dark vs light chrome vs red interior vs warm accent
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    maxc = np.maximum(np.maximum(r, g), b)
    minc = np.minimum(np.minimum(r, g), b)
    sat = (maxc - minc) / (maxc + 1e-5)

    # 0: Vintage Racing Cherry Red (main car body!)
    # 1: Warm Cream / Tan (interior seats / classic two-tone)
    # 2: Charcoal Rubber (tires / undercarriage)
    # 3: Chrome Silver Silk (bumpers, trim, hubcaps, headlights)
    # 4: Amber Gold Silk (tail lights / headlight bezels / emblems)
    raw_idx = np.full(len(car.data.polygons), 3, dtype=np.int32)  # default chrome
    raw_idx[lum < 0.22] = 2  # dark
    raw_idx[(sat > 0.35) & (r > b * 1.6)] = 1  # red/warm interior seats

    # Smooth cleanly by exact topological islands (keeps body shell, chrome bumpers, side trim, tires, seats distinct!)
    mat_idx, comps = assign_by_connected_components(car.data, raw_idx, merge_dist=0.0)

    # Promote the large outer body shell component(s) to vibrant Vintage Racing Cherry Red!
    # Keep bumpers/trim/hubcaps chrome silver, tires charcoal, and interior seats warm cream.
    centers = np.array([p.center for p in car.data.polygons], dtype=np.float32)
    z_min = float(centers[:, 2].min())
    z_max = float(centers[:, 2].max())
    z_mid = z_min + (z_max - z_min) * 0.40
    for comp in comps:
        c_pts = centers[comp]
        span_y = float(c_pts[:, 1].max() - c_pts[:, 1].min())
        span_x = float(c_pts[:, 0].max() - c_pts[:, 0].min())
        mean_z = float(c_pts[:, 2].mean())
        # Main body panels (hood, fenders, doors, roof, tailfins) are dark-albedo shells above wheel level
        if mat_idx[comp[0]] == 2 and mean_z > z_mid * 0.78 and (span_y > 0.008 or len(comp) > 250):
            mat_idx[comp] = 0  # Vintage Cherry Red body!
        # Also catch any large upper body roof/hood panel that got silver by flame highlight
        elif mat_idx[comp[0]] == 3 and span_y > 0.022 and span_x > 0.012 and mean_z > z_mid:
            mat_idx[comp] = 0

    mats = [
        make_mat("racing_crimson", (0.76, 0.045, 0.04), rough=0.32, metal=0.10),   # 0: cherry red body
        make_mat("birch_cream", (0.88, 0.74, 0.50), rough=0.46, metal=0.0),        # 1: classic tan/cream interior
        make_mat("tire_charcoal", (0.055, 0.058, 0.068), rough=0.52, metal=0.0),   # 2: charcoal rubber tires
        make_mat("chrome_silver", (0.82, 0.85, 0.89), rough=0.24, metal=0.48),     # 3: chrome silver silk trim
        make_mat("amber_gold", (0.90, 0.54, 0.10), rough=0.28, metal=0.38),        # 4: gold emblem accent
    ]
    car.data.materials.clear()
    for m in mats:
        car.data.materials.append(m)
    car.data.polygons.foreach_set("material_index", mat_idx)
    car.data.polygons.foreach_set("use_smooth", [True] * len(car.data.polygons))

    objs = [car]
    if glass is not None:
        mat_glass = make_mat("window_glass", (0.09, 0.18, 0.24), rough=0.22, metal=0.15)
        glass.data.materials.clear()
        glass.data.materials.append(mat_glass)
        glass.data.polygons.foreach_set("use_smooth", [True] * len(glass.data.polygons))
        objs.append(glass)

    # Scale from tiny ~0.038m up to ~2.1m, center X/Y, ground Z=0
    scale = 55.0
    all_verts = [v.co for o in objs for v in o.data.vertices]
    cx = 0.5 * (min(v.x for v in all_verts) + max(v.x for v in all_verts))
    cy = 0.5 * (min(v.y for v in all_verts) + max(v.y for v in all_verts))
    minz = min(v.z for v in all_verts)
    for o in objs:
        for v in o.data.vertices:
            v.co.x = (v.co.x - cx) * scale
            v.co.y = (v.co.y - cy) * scale
            v.co.z = (v.co.z - minz) * scale
        o.data.update()

    export_glb(objs, "toy-car.glb")


# ==============================================================================
# 4. MECHANICAL TOURBILLON (机械陀飞轮 — Procedural Horological Clockwork Engine)
# ==============================================================================
def add_gear(bm, center, r_pitch, teeth, thickness, bore_r=0.0, spokes=0, rim_w=0.08, tooth_h=None, phase=0.0):
    """Builds a clean solid involute-style spur gear (with optional spoked cutout) into bmesh."""
    cx, cy, cz = center
    if tooth_h is None:
        tooth_h = (2.0 * math.pi * r_pitch / teeth) * 0.34
    r_root = r_pitch - tooth_h * 0.55
    r_tip = r_pitch + tooth_h * 0.45

    # Outer gear profile: 4 points per tooth
    pts_outer = []
    for i in range(teeth):
        a0 = phase + (i / teeth) * 2.0 * math.pi
        da = (2.0 * math.pi) / teeth
        for frac, rad in ((0.0, r_root), (0.22, r_root), (0.34, r_tip), (0.66, r_tip), (0.78, r_root)):
            ang = a0 + frac * da
            pts_outer.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))

    n = len(pts_outer)
    z_bot = cz - thickness * 0.5
    z_top = cz + thickness * 0.5

    # If solid disc (no bore)
    if bore_r <= 1e-4:
        v_bot = [bm.verts.new((x, y, z_bot)) for x, y in pts_outer]
        v_top = [bm.verts.new((x, y, z_top)) for x, y in pts_outer]
        bm.faces.new(v_bot[::-1])
        bm.faces.new(v_top)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((v_bot[i], v_bot[j], v_top[j], v_top[i]))
        return

    # Ring gear with inner rim
    r_inner = max(bore_r, r_root - rim_w) if spokes > 0 else bore_r
    pts_inner = []
    for i in range(n):
        ang = phase + (i / n) * 2.0 * math.pi
        pts_inner.append((cx + r_inner * math.cos(ang), cy + r_inner * math.sin(ang)))

    ob = [bm.verts.new((x, y, z_bot)) for x, y in pts_outer]
    ot = [bm.verts.new((x, y, z_top)) for x, y in pts_outer]
    ib = [bm.verts.new((x, y, z_bot)) for x, y in pts_inner]
    it = [bm.verts.new((x, y, z_top)) for x, y in pts_inner]

    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((ob[i], ob[j], ot[j], ot[i]))
        bm.faces.new((ib[j], ib[i], it[i], it[j]))
        bm.faces.new((ib[i], ob[i], ob[j], ib[j]))
        bm.faces.new((ot[i], it[i], it[j], ot[j]))

    # Add central hub & spokes if spoked
    if spokes > 0 and r_inner > bore_r + 0.02:
        hub_r = bore_r + 0.055
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=32,
            radius1=hub_r, radius2=hub_r, depth=thickness * 1.15,
            matrix=Matrix.Translation((cx, cy, cz))
        )
        spoke_len = r_inner - hub_r + 0.03
        spoke_w = max(0.035, r_pitch * 0.11)
        for s in range(spokes):
            ang = phase + (s / spokes) * 2.0 * math.pi
            mid_r = 0.5 * (hub_r + r_inner)
            mx = cx + mid_r * math.cos(ang)
            my = cy + mid_r * math.sin(ang)
            mat_m = (
                Matrix.Translation((mx, my, cz))
                @ Matrix.Rotation(ang, 4, "Z")
                @ Matrix.Diagonal((spoke_len, spoke_w, thickness * 0.78, 1.0))
            )
            bmesh.ops.create_cube(bm, size=1.0, matrix=mat_m)


def add_ring(bm, center, r_in, r_out, thickness, segs=64):
    cx, cy, cz = center
    zb, zt = cz - thickness * 0.5, cz + thickness * 0.5
    ob, ot, ib, it = [], [], [], []
    for i in range(segs):
        a = (i / segs) * 2.0 * math.pi
        ca, sa = math.cos(a), math.sin(a)
        ob.append(bm.verts.new((cx + r_out * ca, cy + r_out * sa, zb)))
        ot.append(bm.verts.new((cx + r_out * ca, cy + r_out * sa, zt)))
        ib.append(bm.verts.new((cx + r_in * ca, cy + r_in * sa, zb)))
        it.append(bm.verts.new((cx + r_in * ca, cy + r_in * sa, zt)))
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((ob[i], ob[j], ot[j], ot[i]))
        bm.faces.new((ib[j], ib[i], it[i], it[j]))
        bm.faces.new((ib[i], ob[i], ob[j], ib[j]))
        bm.faces.new((ot[i], it[i], it[j], ot[j]))


def add_cylinder(bm, center, r1, r2, h, segs=36, rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot).to_matrix().to_4x4()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=h, matrix=m)


def add_spiral_hairspring(bm, center, r_start, r_end, turns, wire_w, wire_h, steps=180):
    cx, cy, cz = center
    rings = []
    for i in range(steps + 1):
        t = i / steps
        ang = t * turns * 2.0 * math.pi
        rad = r_start + (r_end - r_start) * t
        ca, sa = math.cos(ang), math.sin(ang)
        v0 = bm.verts.new((cx + (rad - wire_w * 0.5) * ca, cy + (rad - wire_w * 0.5) * sa, cz - wire_h * 0.5))
        v1 = bm.verts.new((cx + (rad + wire_w * 0.5) * ca, cy + (rad + wire_w * 0.5) * sa, cz - wire_h * 0.5))
        v2 = bm.verts.new((cx + (rad + wire_w * 0.5) * ca, cy + (rad + wire_w * 0.5) * sa, cz + wire_h * 0.5))
        v3 = bm.verts.new((cx + (rad - wire_w * 0.5) * ca, cy + (rad - wire_w * 0.5) * sa, cz + wire_h * 0.5))
        rings.append((v0, v1, v2, v3))
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            bm.faces.new((a[k], a[kn], b[kn], b[k]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])


def add_arched_bridge(bm, r_outer, z_base, z_peak, width, thick, angle_z, steps=24):
    """Sweeping horological arch bridge spanning across the mechanism."""
    rings = []
    for i in range(steps + 1):
        u = -1.0 + 2.0 * (i / steps)  # -1..1
        x = u * r_outer
        # Smooth bell-curve arch
        arch = math.cos(u * math.pi * 0.5) ** 1.4
        z = z_base + (z_peak - z_base) * arch
        # Taper width slightly towards the center
        w = width * (0.72 + 0.28 * (1.0 - arch))
        rot = Matrix.Rotation(angle_z, 4, "Z")
        pts = [
            rot @ Vector((x, -w * 0.5, z - thick * 0.5)),
            rot @ Vector((x,  w * 0.5, z - thick * 0.5)),
            rot @ Vector((x,  w * 0.5, z + thick * 0.5)),
            rot @ Vector((x, -w * 0.5, z + thick * 0.5)),
        ]
        rings.append([bm.verts.new(p) for p in pts])
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            bm.faces.new((a[k], a[kn], b[kn], b[k]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])


def build_tourbillon():
    print("\n--- Building tourbillon.glb ---")
    reset_scene()

    m_obsidian = make_mat("obsidian_base", (0.065, 0.070, 0.082), rough=0.45, metal=0.0)
    m_titan = make_mat("titan_metal", (0.19, 0.21, 0.26), rough=0.32, metal=0.38)
    m_gold = make_mat("brass_gold_silk", (0.88, 0.64, 0.14), rough=0.26, metal=0.48)
    m_rose = make_mat("rose_gold_silk", (0.82, 0.38, 0.20), rough=0.28, metal=0.42)
    m_steel = make_mat("machined_steel", (0.78, 0.82, 0.87), rough=0.25, metal=0.45)
    m_cobalt = make_mat("cobalt_steel", (0.05, 0.24, 0.76), rough=0.26, metal=0.40)
    m_ruby = make_mat("ruby_jewel", (0.82, 0.03, 0.12), rough=0.20, metal=0.10)
    m_infill = make_mat("infill_titan", (0.24, 0.27, 0.34), rough=0.50, metal=0.0)

    bm_obs = bmesh.new()
    bm_tit = bmesh.new()
    bm_gld = bmesh.new()
    bm_ros = bmesh.new()
    bm_stl = bmesh.new()
    bm_cob = bmesh.new()
    bm_rub = bmesh.new()

    # --- TIER 1: Heavy horological chamfered plinth (Z: 0.0 -> 0.42) ---
    add_cylinder(bm_obs, (0, 0, 0.09), 1.56, 1.48, 0.18, segs=12)
    add_ring(bm_tit, (0, 0, 0.27), 1.24, 1.44, 0.22, segs=48)  # hollow wall revealing gyroid inside!
    add_ring(bm_gld, (0, 0, 0.185), 1.43, 1.49, 0.03, segs=48)
    add_ring(bm_gld, (0, 0, 0.39), 1.20, 1.46, 0.04, segs=48)

    # 12 perimeter watchmaker screws around the bezel
    for i in range(12):
        a = (i / 12) * 2.0 * math.pi
        add_cylinder(bm_stl, (1.34 * math.cos(a), 1.34 * math.sin(a), 0.415), 0.055, 0.055, 0.03, segs=16)
        add_cylinder(bm_cob, (1.34 * math.cos(a), 1.34 * math.sin(a), 0.432), 0.032, 0.032, 0.012, segs=12)

    # --- TIER 2: Planetary Gear Train (Z: 0.42 -> 0.82) ---
    # Outer stationary toothed bezel gear
    add_gear(bm_gld, (0, 0, 0.56), r_pitch=1.22, teeth=48, thickness=0.14, bore_r=1.06, spokes=0)
    # Central Sun Gear (rose gold, spoked)
    add_gear(bm_ros, (0, 0, 0.56), r_pitch=0.38, teeth=16, thickness=0.18, bore_r=0.09, spokes=5, rim_w=0.07)
    # 4 Meshing Planetary Gears (machined steel, spoked) + ruby jewel bearings
    orbit_r = 0.72
    for i in range(4):
        a = (i / 4) * 2.0 * math.pi + math.pi * 0.25
        px, py = orbit_r * math.cos(a), orbit_r * math.sin(a)
        add_gear(bm_stl, (px, py, 0.56), r_pitch=0.31, teeth=14, thickness=0.15, bore_r=0.07, spokes=4, rim_w=0.06, phase=0.22)
        # Axle pillar + ruby cap
        add_cylinder(bm_tit, (px, py, 0.56), 0.07, 0.07, 0.34, segs=20)
        add_cylinder(bm_gld, (px, py, 0.73), 0.10, 0.085, 0.035, segs=24)
        add_cylinder(bm_rub, (px, py, 0.755), 0.058, 0.050, 0.030, segs=20)

    # Secondary upper escapement gear train (offset height for dramatic silhouette)
    add_gear(bm_gld, (0, 0, 0.86), r_pitch=0.58, teeth=26, thickness=0.11, bore_r=0.12, spokes=6, rim_w=0.075)
    for i in range(3):
        a = (i / 3) * 2.0 * math.pi
        px, py = 0.82 * math.cos(a), 0.82 * math.sin(a)
        add_gear(bm_ros, (px, py, 0.88), r_pitch=0.22, teeth=12, thickness=0.10, bore_r=0.05, spokes=3, rim_w=0.05)
        add_cylinder(bm_stl, (px, py, 0.70), 0.048, 0.048, 0.48, segs=16)

    # --- TIER 3: 4 Turned Horological Pillars + Arched Skeleton Bridges (Z: 0.40 -> 1.55) ---
    for i in range(4):
        a = (i / 4) * 2.0 * math.pi
        px, py = 1.26 * math.cos(a), 1.26 * math.sin(a)
        add_cylinder(bm_tit, (px, py, 0.82), 0.085, 0.072, 0.82, segs=20)
        add_cylinder(bm_gld, (px, py, 0.46), 0.11, 0.10, 0.08, segs=20)
        add_cylinder(bm_gld, (px, py, 1.21), 0.10, 0.11, 0.08, segs=20)
        add_cylinder(bm_cob, (px, py, 1.265), 0.055, 0.055, 0.03, segs=16)

    # Upper skeletonized gallery ring
    add_ring(bm_tit, (0, 0, 1.22), 1.08, 1.34, 0.08, segs=48)
    add_ring(bm_gld, (0, 0, 1.265), 1.14, 1.28, 0.025, segs=48)

    # Two crossing sweeping arched bridges holding the upper tourbillon pivot
    add_arched_bridge(bm_tit, r_outer=1.22, z_base=1.24, z_peak=1.86, width=0.18, thick=0.065, angle_z=0.0)
    add_arched_bridge(bm_stl, r_outer=1.22, z_base=1.24, z_peak=1.86, width=0.14, thick=0.055, angle_z=math.pi * 0.5)

    # --- TIER 4: Floating Tourbillon Cage, Balance Wheel & Blued Hairspring (Z: 1.10 -> 1.98) ---
    # Central main shaft
    add_cylinder(bm_stl, (0, 0, 1.12), 0.08, 0.065, 1.48, segs=24)

    # Lower & upper filigree tourbillon cage rings
    add_ring(bm_gld, (0, 0, 1.16), 0.58, 0.68, 0.05, segs=48)
    add_ring(bm_gld, (0, 0, 1.56), 0.58, 0.68, 0.05, segs=48)
    for i in range(3):
        a = (i / 3) * 2.0 * math.pi + 0.5
        px, py = 0.63 * math.cos(a), 0.63 * math.sin(a)
        add_cylinder(bm_stl, (px, py, 1.36), 0.032, 0.032, 0.42, segs=16)
        add_cylinder(bm_rub, (px, py, 1.595), 0.042, 0.038, 0.025, segs=16)

    # Oscillating Balance Wheel with perimeter gold timing screws
    add_ring(bm_ros, (0, 0, 1.38), 0.72, 0.84, 0.065, segs=64)
    for s in range(3):
        ang = (s / 3) * 2.0 * math.pi
        mx, my = 0.40 * math.cos(ang), 0.40 * math.sin(ang)
        m = Matrix.Translation((mx, my, 1.38)) @ Matrix.Rotation(ang, 4, "Z") @ Matrix.Diagonal((0.68, 0.055, 0.045, 1.0))
        bmesh.ops.create_cube(bm_ros, size=1.0, matrix=m)
    for i in range(12):
        a = (i / 12) * 2.0 * math.pi
        add_cylinder(bm_gld, (0.87 * math.cos(a), 0.87 * math.sin(a), 1.38), 0.026, 0.026, 0.05, segs=12, rot=(0, math.pi * 0.5, a))

    # Concentric Blued-Steel Hairspring Spiral
    add_spiral_hairspring(bm_cob, (0, 0, 1.50), r_start=0.11, r_end=0.46, turns=4.5, wire_w=0.022, wire_h=0.036, steps=200)

    # Crown jewel capstone at the peak of the arched bridges
    add_cylinder(bm_gld, (0, 0, 1.88), 0.22, 0.18, 0.08, segs=32)
    add_cylinder(bm_stl, (0, 0, 1.93), 0.15, 0.13, 0.04, segs=28)
    add_cylinder(bm_rub, (0, 0, 1.965), 0.10, 0.07, 0.055, segs=24)

    objs = [
        link_bmesh("Tourbillon_Obsidian", bm_obs, m_obsidian, smooth=False),
        link_bmesh("Tourbillon_Titan", bm_tit, m_titan, smooth=False),
        link_bmesh("Tourbillon_Gold", bm_gld, m_gold, smooth=False),
        link_bmesh("Tourbillon_RoseGold", bm_ros, m_rose, smooth=False),
        link_bmesh("Tourbillon_Steel", bm_stl, m_steel, smooth=False),
        link_bmesh("Tourbillon_Cobalt", bm_cob, m_cobalt, smooth=True),
        link_bmesh("Tourbillon_Ruby", bm_rub, m_ruby, smooth=True),
    ]

    # Real 3D Gyroid infill core inside the lower plinth cavity!
    infill_obj = build_gyroid_infill_mesh(
        "Infill_TourbillonCore", radius=1.20, z0=0.18, z1=0.39, freq=14.0, res_xy=30, res_z=8, mat=m_infill
    )
    objs.append(infill_obj)

    export_glb(objs, "tourbillon.glb")


if __name__ == "__main__":
    build_dragon()
    build_cyber_helmet()
    build_toy_car()
    build_tourbillon()
    print("\nAll 4 curated models built successfully!")
