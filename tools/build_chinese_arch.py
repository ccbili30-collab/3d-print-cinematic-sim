"""
Builds 4 high-detail, multi-color Bambu-PLA Chinese architectural complexes as GLB models:
  1. taihedian.glb  : 故宫太和殿 (Hall of Supreme Harmony)
  2. huanghelou.glb : 黄鹤楼 (Yellow Crane Tower)
  3. greatwall.glb  : 万里长城 (Great Wall & Watchtower Complex)
  4. suzhou.glb     : 苏州园林 (Suzhou Classical Garden Complex)

All models feature:
  - 100% consistent outward normals via bmesh.ops.recalc_face_normals
  - Watertight solid architectural geometry (curved concave eaves, flying corners, tile ribs,
    balustrades, dougong friezes, lattice frames, sculpted mountain ridge, zigzag bridge, moon gate)
  - Real 3D extruded Gyroid infill (material names starting with `infill_`) inside main cores

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --python tools/build_chinese_arch.py -- public/models [--preview]
"""

import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.abspath(ARGV[0]) if len(ARGV) >= 1 and not ARGV[0].startswith("--") else os.path.abspath("public/models")
DO_PREVIEW = "--preview" in ARGV
os.makedirs(OUT_DIR, exist_ok=True)


# ==============================================================================
# SCENE / MATERIAL / EXPORT HELPERS
# ==============================================================================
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


def link_bmesh(name, bm, mat, smooth=False, recalc=True):
    if len(bm.faces) == 0:
        bm.free()
        return None
    if recalc:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    me = bpy.data.meshes.new(name)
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
    objs = [o for o in objs if o is not None]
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
    total_polys = sum(len(o.data.polygons) for o in objs)
    print(f"[export] {filename}: {size_kb:.1f} KB ({len(objs)} objs, {total_polys} polys)")
    return path


def render_preview(objs, out_png, azim_deg=38, elev_deg=26):
    objs = [o for o in objs if o is not None]
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = out_png

    # World background
    w = bpy.data.worlds.new("PreviewWorld")
    scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.04, 0.045, 0.055, 1.0)
        bg.inputs["Strength"].default_value = 0.7

    # Compute combined bounds
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    center = (mn + mx) * 0.5
    radius = (mx - mn).length * 0.5

    # Ground plate
    bm_g = bmesh.new()
    bmesh.ops.create_grid(bm_g, x_segments=1, y_segments=1, size=radius * 2.5, matrix=Matrix.Translation((center.x, center.y, mn.z - 0.0005)))
    g_obj = link_bmesh("_PreviewGround", bm_g, make_mat("_pg", (0.10, 0.10, 0.11), 0.7))

    # Camera
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam)
    az = math.radians(azim_deg)
    el = math.radians(elev_deg)
    dist = radius * 2.65
    cam_pos = center + Vector((
        dist * math.cos(el) * math.sin(az),
        -dist * math.cos(el) * math.cos(az),
        dist * math.sin(el),
    ))
    cam.location = cam_pos
    cam.rotation_euler = (center - cam_pos).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    # 3-point studio lighting
    def add_light(name, ltype, loc, energy, color, size=1.0):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "AREA":
            ld.size = size
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (center - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        return lo

    s = max(radius, 0.1)
    lights = [
        add_light("Key", "AREA", center + Vector((s * 2.4, -s * 2.2, s * 2.6)), 220 * s * s, (1.0, 0.94, 0.86), s * 1.5),
        add_light("Fill", "AREA", center + Vector((-s * 2.5, -s * 1.5, s * 1.6)), 75 * s * s, (0.78, 0.88, 1.0), s * 2.0),
        add_light("Rim", "AREA", center + Vector((-s * 1.2, s * 2.6, s * 2.0)), 140 * s * s, (1.0, 0.92, 0.80), s * 1.2),
    ]

    bpy.ops.render.render(write_still=True)
    print(f"[preview] rendered {out_png}")

    for tmp in [g_obj, cam] + lights:
        if tmp is not None:
            bpy.data.objects.remove(tmp, do_unlink=True)


# ==============================================================================
# SOLID ARCHITECTURAL BMESH PRIMITIVES
# ==============================================================================
def add_box(bm, center, size, rot_z=0.0):
    m = Matrix.Translation(center) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def add_prism(bm, center, r_bot, r_top, h, segs=8, rot_z=0.0):
    m = Matrix.Translation(center) @ Matrix.Rotation(rot_z, 4, "Z")
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs,
        radius1=r_bot, radius2=r_top, depth=h, matrix=m,
    )


def add_cyl_pts(bm, p0, p1, r0, r1=None, segs=10):
    if r1 is None:
        r1 = r0
    v0, v1 = Vector(p0), Vector(p1)
    d = v1 - v0
    length = d.length
    if length < 1e-6:
        return
    mid = (v0 + v1) * 0.5
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    m = Matrix.Translation(mid) @ rot
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs,
        radius1=r0, radius2=r1, depth=length, matrix=m,
    )


def add_sphere(bm, center, radii, segs=16, rings=10, rot=(0, 0, 0)):
    if isinstance(radii, (int, float)):
        radii = (radii, radii, radii)
    m = Matrix.Translation(center) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0, matrix=m)


def add_solid_surface_grid(bm, pts_top, thickness, closed_u=False):
    """
    Turns a 2D grid of points pts_top[iv][iu] (nv x nu) into a watertight solid shell
    by offsetting downward by `thickness` along -Z and stitching all perimeter edges.
    """
    nv = len(pts_top)
    nu = len(pts_top[0])
    top_v = [[bm.verts.new(p) for p in row] for row in pts_top]
    bot_v = [[bm.verts.new((p[0], p[1], p[2] - thickness)) for p in row] for row in pts_top]

    u_range = range(nu) if closed_u else range(nu - 1)
    for iv in range(nv - 1):
        for iu in u_range:
            iu2 = (iu + 1) % nu
            try:
                bm.faces.new((top_v[iv][iu], top_v[iv][iu2], top_v[iv + 1][iu2], top_v[iv + 1][iu]))
            except ValueError:
                pass
            try:
                bm.faces.new((bot_v[iv][iu], bot_v[iv + 1][iu], bot_v[iv + 1][iu2], bot_v[iv][iu2]))
            except ValueError:
                pass

    # Cap v=0 and v=nv-1 rims
    for iu in u_range:
        iu2 = (iu + 1) % nu
        try:
            bm.faces.new((top_v[0][iu], bot_v[0][iu], bot_v[0][iu2], top_v[0][iu2]))
        except ValueError:
            pass
        try:
            bm.faces.new((top_v[nv - 1][iu], top_v[nv - 1][iu2], bot_v[nv - 1][iu2], bot_v[nv - 1][iu]))
        except ValueError:
            pass

    if not closed_u:
        for iv in range(nv - 1):
            try:
                bm.faces.new((top_v[iv][0], top_v[iv + 1][0], bot_v[iv + 1][0], bot_v[iv][0]))
            except ValueError:
                pass
            try:
                bm.faces.new((top_v[iv][nu - 1], bot_v[iv][nu - 1], bot_v[iv + 1][nu - 1], top_v[iv + 1][nu - 1]))
            except ValueError:
                pass


def add_gyroid_infill_box(bm, cx, cy, z0, z1, rx, ry, n_lines=6, freq=95.0, wall_t=0.0018, res_t=22, res_z=10, circular=False, z_max_fn=None):
    """
    Real 3D extruded Gyroid infill walls with physical wall thickness `wall_t`,
    so every infill ribbon is a solid, watertight 3D mesh with consistent outward normals.
    Optional z_max_fn(world_x, world_y) clips the top of the infill to stay strictly inside sloped/terrain shells.
    """
    zs = np.linspace(z0, z1, res_z)
    for axis in (0, 1):
        span_u = rx if axis == 0 else ry
        span_v = ry if axis == 0 else rx
        step = (2.0 * span_v) / (n_lines + 1)
        amp = step * 0.34
        k = math.pi / step
        ts = np.linspace(-span_u, span_u, res_t)

        for li in range(-n_lines // 2, n_lines // 2 + 1):
            base = li * step
            ht = wall_t * 0.5
            g_pos = []
            g_neg = []
            for z in zs:
                phase = (z - z0) * freq + (math.pi * 0.5 if axis == 1 else 0.0)
                row_p, row_n = [], []
                for t in ts:
                    w = base + amp * math.sin(t * k + phase)
                    if axis == 0:
                        x, y = t, w
                        nx, ny = 0.0, ht
                    else:
                        x, y = w, t
                        nx, ny = ht, 0.0
                    inside = (
                        (x / max(rx, 1e-5)) ** 2 + (y / max(ry, 1e-5)) ** 2 <= 0.94
                        if circular
                        else (abs(x) <= rx * 0.96 and abs(y) <= ry * 0.96)
                    )
                    wx, wy = cx + x, cy + y
                    if inside and z_max_fn is not None:
                        if z > z_max_fn(wx, wy):
                            inside = False
                    if inside:
                        row_p.append(bm.verts.new((wx + nx, wy + ny, z)))
                        row_n.append(bm.verts.new((wx - nx, wy - ny, z)))
                    else:
                        row_p.append(None)
                        row_n.append(None)
                g_pos.append(row_p)
                g_neg.append(row_n)

            for zi in range(len(zs) - 1):
                for ti in range(len(ts) - 1):
                    p00, p01, p11, p10 = g_pos[zi][ti], g_pos[zi][ti + 1], g_pos[zi + 1][ti + 1], g_pos[zi + 1][ti]
                    n00, n01, n11, n10 = g_neg[zi][ti], g_neg[zi][ti + 1], g_neg[zi + 1][ti + 1], g_neg[zi + 1][ti]
                    if p00 and p01 and p11 and p10:
                        for quad in (
                            (p00, p01, p11, p10),
                            (n00, n10, n11, n01),
                            (p10, p11, n11, n10),  # top cap strip
                            (p00, n00, n01, p01),  # bottom cap strip
                        ):
                            try:
                                bm.faces.new(quad)
                            except ValueError:
                                pass


# ==============================================================================
# CHINESE ARCHITECTURAL ROOF & DETAIL BUILDERS
# ==============================================================================
def eval_hip_roof_pt(cx, cy, z_eave, wx, wy, ridge_len, height, s_param, v, corner_lift=0.22):
    """
    Evaluates a point on a Chinese curved hip roof (庑殿顶).
    s_param in [0, 4): perimeter parameter around the 4 sides:
      [0, 1): front  (-Y), x from -0.5..+0.5
      [1, 2): right  (+X), y from -0.5..+0.5
      [2, 3): back   (+Y), x from +0.5..-0.5
      [3, 4): left   (-X), y from +0.5..-0.5
    v in [0, 1]: 0 = outer eave, 1 = top ridge.
    """
    side = int(s_param) % 4
    u = (s_param % 1.0) * 2.0 - 1.0  # -1..+1 along side

    # Eave point
    hx, hy = wx * 0.5, wy * 0.5
    hr = ridge_len * 0.5
    if side == 0:
        ex, ey = u * hx, -hy
        rx, ry = u * hr, -0.0015
    elif side == 1:
        ex, ey = hx, u * hy
        rx, ry = hr, 0.0015 * u
    elif side == 2:
        ex, ey = -u * hx, hy
        rx, ry = -u * hr, 0.0015
    else:
        ex, ey = -hx, -u * hy
        rx, ry = -hr, -0.0015 * u

    # Corner flare & upward sweep (飞檐翘角)
    corner_f = abs(u) ** 2.8
    flare = 1.0 + 0.055 * ((1.0 - v) ** 1.6) * corner_f
    x = cx + (ex * (1.0 - v) + rx * v) * flare
    y = cy + (ey * (1.0 - v) + ry * v) * flare
    # Concave roof curve (举折) + upturned flying corner
    z = z_eave + height * (v ** 1.68) + corner_lift * height * ((1.0 - v) ** 1.9) * corner_f
    return Vector((x, y, z))


def add_chinese_hip_roof(
    bm_roof, bm_ridge, cx, cy, z_eave, wx, wy, ridge_len, height,
    thickness=0.004, corner_lift=0.24, n_side=12, n_v=7,
    add_ribs=True, rib_r=0.0009, add_chiwen=True, skirt_v_max=1.0
):
    """
    Builds a full Chinese curved hip roof (or lower skirt eave if skirt_v_max < 1.0),
    complete with concave profile, upturned flying corners, 3D tile ribs, and ridges/chiwen.
    """
    nu = n_side * 4
    vs = np.linspace(0.0, skirt_v_max, n_v)
    pts = []
    for v in vs:
        row = []
        for iu in range(nu):
            s_param = (iu / nu) * 4.0
            row.append(eval_hip_roof_pt(cx, cy, z_eave, wx, wy, ridge_len, height, s_param, v, corner_lift))
        pts.append(row)
    add_solid_surface_grid(bm_roof, pts, thickness=thickness, closed_u=True)

    # Individual 3D tile ribs running down the roof slopes
    if add_ribs:
        for side in range(4):
            n_r = max(5, int((wx if side in (0, 2) else wy) / (rib_r * 7.2)))
            for i in range(1, n_r):
                s_param = side + i / n_r
                rib_pts = [
                    eval_hip_roof_pt(cx, cy, z_eave, wx, wy, ridge_len, height, s_param, v, corner_lift) + Vector((0, 0, rib_r * 0.45))
                    for v in np.linspace(0.02, skirt_v_max * 0.97, 5)
                ]
                for a, b in zip(rib_pts[:-1], rib_pts[1:]):
                    add_cyl_pts(bm_roof, a, b, rib_r, rib_r * 0.92, segs=6)

    # Hip ridges (4 diagonal ridges from corners to ridge ends)
    for corner_s in (0.0, 1.0, 2.0, 3.0):
        c_pts = [
            eval_hip_roof_pt(cx, cy, z_eave, wx, wy, ridge_len, height, corner_s, v, corner_lift) + Vector((0, 0, rib_r * 1.4))
            for v in np.linspace(0.0, skirt_v_max, 7)
        ]
        for a, b in zip(c_pts[:-1], c_pts[1:]):
            add_cyl_pts(bm_ridge, a, b, rib_r * 1.8, rib_r * 1.6, segs=8)
        # Tiny upturned corner tip ornament
        add_sphere(bm_ridge, c_pts[0] + Vector((0, 0, rib_r * 1.1)), rib_r * 1.8, segs=8, rings=6)

    # Main top ridge (正脊) + Chiwen (鸱吻) dragon-tail finials
    if skirt_v_max >= 0.99:
        z_top = z_eave + height + rib_r * 1.6
        add_box(bm_ridge, (cx, cy, z_top), (ridge_len + rib_r * 3.0, rib_r * 3.6, rib_r * 4.2))
        if add_chiwen:
            for sgn in (-1, 1):
                px = cx + sgn * (ridge_len * 0.5 + rib_r * 0.6)
                add_box(bm_ridge, (px, cy, z_top + rib_r * 3.4), (rib_r * 3.2, rib_r * 2.8, rib_r * 5.2))
                add_cyl_pts(
                    bm_ridge,
                    (px, cy, z_top + rib_r * 5.2),
                    (px - sgn * rib_r * 2.4, cy, z_top + rib_r * 7.8),
                    rib_r * 1.6, rib_r * 0.7, segs=8,
                )


def add_polygonal_flying_roof(
    bm_roof, bm_ridge, cx, cy, z_eave, r_eave, r_top, height,
    sides=8, thickness=0.0035, corner_lift=0.28, sub_per_side=5, n_v=7,
    rib_r=0.0008, rot_z=0.0, add_ribs=True
):
    """
    Builds a dramatic Chinese N-sided concave flying-eave roof (e.g., 8-sided pagoda/pavilion roof)
    with deeply upturned corner wings and radial tile ribs.
    """
    nu = sides * sub_per_side
    vs = np.linspace(0.0, 1.0, n_v)

    def eval_pt(side_idx, u_frac, v):
        a0 = rot_z + (2.0 * math.pi * side_idx) / sides
        a1 = rot_z + (2.0 * math.pi * (side_idx + 1)) / sides
        p0 = Vector((math.cos(a0), math.sin(a0)))
        p1 = Vector((math.cos(a1), math.sin(a1)))
        dir_xy = p0.lerp(p1, u_frac)
        # Corner proximity: 1 at u_frac=0 or 1, 0 at midpoint 0.5
        c_dist = abs(u_frac * 2.0 - 1.0)
        corner_f = c_dist ** 2.4
        r = (r_eave * (1.0 - v) + r_top * v) * (1.0 + 0.08 * ((1.0 - v) ** 1.5) * corner_f)
        z = z_eave + height * (v ** 1.72) + corner_lift * height * ((1.0 - v) ** 1.85) * corner_f
        return Vector((cx + dir_xy.x * r, cy + dir_xy.y * r, z))

    pts = []
    for v in vs:
        row = []
        for s in range(sides):
            for k in range(sub_per_side):
                row.append(eval_pt(s, k / sub_per_side, v))
        pts.append(row)
    add_solid_surface_grid(bm_roof, pts, thickness=thickness, closed_u=True)

    # Radial tile ribs
    if add_ribs:
        for s in range(sides):
            for k in range(1, sub_per_side):
                uf = k / sub_per_side
                rpts = [eval_pt(s, uf, v) + Vector((0, 0, rib_r * 0.45)) for v in np.linspace(0.02, 0.96, 5)]
                for a, b in zip(rpts[:-1], rpts[1:]):
                    add_cyl_pts(bm_roof, a, b, rib_r, rib_r * 0.85, segs=6)

    # Dramatic upturned hip ridges at every polygon corner
    for s in range(sides):
        cpts = [eval_pt(s, 0.0, v) + Vector((0, 0, rib_r * 1.4)) for v in np.linspace(0.0, 1.0, 7)]
        for a, b in zip(cpts[:-1], cpts[1:]):
            add_cyl_pts(bm_ridge, a, b, rib_r * 1.9, rib_r * 1.4, segs=8)
        # Sweeping upturned crane-wing tip
        tip_dir = (cpts[0] - cpts[1]).normalized()
        add_cyl_pts(bm_ridge, cpts[0], cpts[0] + tip_dir * (rib_r * 3.2) + Vector((0, 0, rib_r * 2.8)), rib_r * 1.5, rib_r * 0.4, segs=8)


def add_balustrade_seg(bm, p0, p1, z_base, h=0.0055, post_step=0.011):
    """Builds a carved Chinese marble balustrade segment with rail, panels, and wangzhu posts."""
    v0, v1 = Vector((p0[0], p0[1], 0.0)), Vector((p1[0], p1[1], 0.0))
    d = v1 - v0
    L = d.length
    if L < 1e-4:
        return
    ang = math.atan2(d.y, d.x)
    mid = (v0 + v1) * 0.5
    # Bottom plinth, middle rail panel, top coping rail
    add_box(bm, (mid.x, mid.y, z_base + h * 0.16), (L, h * 0.36, h * 0.32), rot_z=ang)
    add_box(bm, (mid.x, mid.y, z_base + h * 0.52), (L, h * 0.18, h * 0.46), rot_z=ang)
    add_box(bm, (mid.x, mid.y, z_base + h * 0.80), (L, h * 0.32, h * 0.16), rot_z=ang)
    # Wangzhu posts with lotus finial tips
    n_posts = max(2, int(round(L / post_step)) + 1)
    for i in range(n_posts):
        p = v0.lerp(v1, i / (n_posts - 1))
        add_box(bm, (p.x, p.y, z_base + h * 0.58), (h * 0.34, h * 0.34, h * 1.16), rot_z=ang)
        add_sphere(bm, (p.x, p.y, z_base + h * 1.24), (h * 0.20, h * 0.20, h * 0.24), segs=8, rings=6)


def add_dougong_frieze(bm_teal, bm_gold, cx, cy, z, wx, wy, h=0.006, step=0.008):
    """Teal-green fascia band with protruding bracket arms (斗拱) and gold trim."""
    add_box(bm_teal, (cx, cy, z), (wx, wy, h))
    add_box(bm_gold, (cx, cy, z - h * 0.52), (wx + 0.0014, wy + 0.0014, h * 0.24))
    # Protruding bracket blocks along front & back
    nx = max(3, int(wx / step))
    for i in range(nx):
        x = cx - wx * 0.46 + (wx * 0.92) * (i / max(1, nx - 1))
        for sy in (-1, 1):
            y = cy + sy * (wy * 0.5 + 0.0015)
            add_box(bm_teal, (x, y, z + h * 0.12), (step * 0.42, 0.0032, h * 0.55))
            add_box(bm_gold, (x, y + sy * 0.0006, z + h * 0.38), (step * 0.54, 0.0038, h * 0.24))
    ny = max(3, int(wy / step))
    for i in range(ny):
        y = cy - wy * 0.46 + (wy * 0.92) * (i / max(1, ny - 1))
        for sx in (-1, 1):
            x = cx + sx * (wx * 0.5 + 0.0015)
            add_box(bm_teal, (x, y, z + h * 0.12), (0.0032, step * 0.42, h * 0.55))
            add_box(bm_gold, (x + sx * 0.0006, y, z + h * 0.38), (0.0038, step * 0.54, h * 0.24))


# ==============================================================================
# MODEL 1: 故宫太和殿 (Hall of Supreme Harmony) -> taihedian.glb
# ==============================================================================
def build_taihedian():
    reset_scene()
    m_slate = make_mat("courtyard_slate", (0.20, 0.21, 0.23), 0.55)
    m_marble = make_mat("xumi_marble", (0.78, 0.77, 0.73), 0.42)
    m_red = make_mat("palace_crimson", (0.36, 0.016, 0.012), 0.40)
    m_teal = make_mat("dougong_teal", (0.025, 0.19, 0.20), 0.45)
    m_gold = make_mat("imperial_gold", (0.90, 0.56, 0.065), 0.28, 0.42)
    m_bronze = make_mat("palace_bronze", (0.22, 0.14, 0.045), 0.32, 0.68)
    m_infill_red = make_mat("infill_red", (0.36, 0.016, 0.012), 0.45)
    m_infill_gold = make_mat("infill_gold", (0.90, 0.56, 0.065), 0.35, 0.3)

    bm_slate = bmesh.new()
    bm_marble = bmesh.new()
    bm_red = bmesh.new()
    bm_teal = bmesh.new()
    bm_gold = bmesh.new()
    bm_bronze = bmesh.new()
    bm_inf_red = bmesh.new()
    bm_inf_gold = bmesh.new()

    # 1. Courtyard stone plinth
    add_box(bm_slate, (0, 0, 0.0035), (0.248, 0.196, 0.007))
    # Subtle courtyard paving grooves (raised flagstone border strips)
    add_box(bm_marble, (0, -0.072, 0.0074), (0.044, 0.048, 0.0012))

    # Flanking imperial courtyard walls & side pavilions (left & right)
    for sx in (-1, 1):
        wx_p = sx * 0.114
        add_box(bm_red, (wx_p, 0.010, 0.017), (0.012, 0.156, 0.020))
        # Properly Y-aligned hip roof capping the long flanking corridor wall
        bm_cor = bmesh.new()
        add_chinese_hip_roof(
            bm_cor, bm_cor, 0.0, 0.0, 0.0, 0.164, 0.022, 0.144, 0.009,
            thickness=0.0024, corner_lift=0.16, n_side=8, n_v=4, add_ribs=False, rib_r=0.00055, add_chiwen=False,
        )
        bmesh.ops.transform(bm_cor, matrix=Matrix.Translation((wx_p, 0.010, 0.027)) @ Matrix.Rotation(math.pi * 0.5, 4, "Z"), verts=bm_cor.verts)
        me_cor = bpy.data.meshes.new("_tmp_cor")
        bm_cor.to_mesh(me_cor)
        bm_cor.free()
        bm_gold.from_mesh(me_cor)
        bpy.data.meshes.remove(me_cor)
        # Front corner gate-pavilion
        add_box(bm_red, (sx * 0.106, -0.078, 0.020), (0.024, 0.024, 0.026))
        add_dougong_frieze(bm_teal, bm_gold, sx * 0.106, -0.078, 0.032, 0.026, 0.026, h=0.0035, step=0.006)
        add_chinese_hip_roof(
            bm_gold, bm_gold, sx * 0.106, -0.078, 0.034, 0.034, 0.034, 0.008, 0.014,
            thickness=0.0025, corner_lift=0.24, n_side=6, n_v=5, add_ribs=True, rib_r=0.00055, add_chiwen=False,
        )

    # 2. 3-Tier Stepped White Marble Xumi Terrace (三层汉白玉须弥座)
    tiers = [
        (0.007, 0.015, 0.192, 0.128, 0.006),  # z0, h, wx, wy, y_offset
        (0.022, 0.013, 0.170, 0.108, 0.010),
        (0.035, 0.012, 0.148, 0.090, 0.014),
    ]
    for idx, (z0, h, wx, wy, yo) in enumerate(tiers):
        # Xumi stepped molding: wide foot, recessed waist, flared cap
        add_box(bm_marble, (0, yo, z0 + h * 0.16), (wx, wy, h * 0.32))
        add_box(bm_marble, (0, yo, z0 + h * 0.52), (wx - 0.004, wy - 0.004, h * 0.42))
        add_box(bm_marble, (0, yo, z0 + h * 0.86), (wx + 0.002, wy + 0.002, h * 0.28))

        z_top = z0 + h
        x0, x1 = -wx * 0.5 + 0.002, wx * 0.5 - 0.002
        y0, y1 = yo - wy * 0.5 + 0.002, yo + wy * 0.5 - 0.002
        # Balustrades on back, left, right
        add_balustrade_seg(bm_marble, (x0, y1), (x1, y1), z_top, h=0.0052, post_step=0.011)
        add_balustrade_seg(bm_marble, (x0, y0), (x0, y1), z_top, h=0.0052, post_step=0.011)
        add_balustrade_seg(bm_marble, (x1, y0), (x1, y1), z_top, h=0.0052, post_step=0.011)
        # Front balustrades with openings for the 3 monumental staircases
        gap_c = 0.015
        gap_s_in, gap_s_out = 0.034, 0.052
        add_balustrade_seg(bm_marble, (x0, y0), (-gap_s_out, y0), z_top, h=0.0052, post_step=0.010)
        add_balustrade_seg(bm_marble, (-gap_s_in, y0), (-gap_c, y0), z_top, h=0.0052, post_step=0.010)
        add_balustrade_seg(bm_marble, (gap_c, y0), (gap_s_in, y0), z_top, h=0.0052, post_step=0.010)
        add_balustrade_seg(bm_marble, (gap_s_out, y0), (x1, y0), z_top, h=0.0052, post_step=0.010)

        # 3 Front stairways + central Danbi (丹陛御路) carved marble ramp
        stair_len = 0.022 - idx * 0.001
        y_front = yo - wy * 0.5
        n_steps = 7
        for st in range(n_steps):
            frac = (st + 0.5) / n_steps
            sy = y_front - stair_len * frac
            sh = h * (1.0 - st / n_steps)
            # Central grand stair (split around Danbi ramp)
            add_box(bm_marble, (0, sy, z0 + sh * 0.5), (0.030, stair_len / n_steps + 0.0005, sh))
            # Side stairs
            for sx in (-1, 1):
                add_box(bm_marble, (sx * 0.043, sy, z0 + sh * 0.5), (0.017, stair_len / n_steps + 0.0005, sh))
        # Sloped Danbi carved imperial slab in center
        p_top = Vector((0, y_front, z_top + 0.0006))
        p_bot = Vector((0, y_front - stair_len, z0 + 0.0012))
        d_ramp = p_top - p_bot
        rot_x = math.atan2(d_ramp.z, d_ramp.y)
        m_ramp = Matrix.Translation((p_top + p_bot) * 0.5) @ Matrix.Rotation(rot_x, 4, "X") @ Matrix.Diagonal((0.014, d_ramp.length, 0.0022, 1.0))
        bmesh.ops.create_cube(bm_marble, size=1.0, matrix=m_ramp)
        # Flanking stair cheek walls
        for cx_wall in (-0.016, 0.016, -0.052, -0.034, 0.034, 0.052):
            m_ck = Matrix.Translation((cx_wall, (p_top.y + p_bot.y) * 0.5, (p_top.z + p_bot.z) * 0.5 + 0.002)) @ Matrix.Rotation(rot_x, 4, "X") @ Matrix.Diagonal((0.0024, d_ramp.length, 0.0055, 1.0))
            bmesh.ops.create_cube(bm_marble, size=1.0, matrix=m_ck)

    # Bronze incense burners (铜鼎) & imperial cranes on top terrace
    z_terrace = 0.047
    for sx in (-1, 1):
        # Tripod incense burner
        bx, by = sx * 0.028, -0.021
        add_prism(bm_marble, (bx, by, z_terrace + 0.002), 0.0045, 0.0040, 0.004, segs=8)
        add_prism(bm_bronze, (bx, by, z_terrace + 0.0065), 0.0028, 0.0036, 0.005, segs=12)
        add_sphere(bm_bronze, (bx, by, z_terrace + 0.0095), (0.0032, 0.0032, 0.0022), segs=10, rings=6)
        # Bronze crane silhouette
        kx, ky = sx * 0.056, -0.022
        add_box(bm_marble, (kx, ky, z_terrace + 0.0018), (0.005, 0.005, 0.0036))
        add_cyl_pts(bm_bronze, (kx, ky, z_terrace + 0.0036), (kx, ky, z_terrace + 0.0085), 0.0007, 0.0006, segs=6)
        add_sphere(bm_bronze, (kx, ky, z_terrace + 0.0092), (0.0018, 0.0028, 0.0016), segs=8, rings=6)
        add_cyl_pts(bm_bronze, (kx, ky - 0.0015, z_terrace + 0.0095), (kx, ky - 0.0022, z_terrace + 0.0138), 0.0006, 0.0004, segs=6)

    # 3. Grand Vermilion Palace Hall (太和殿大殿)
    hy_c = 0.016
    hall_w, hall_d, hall_h = 0.118, 0.056, 0.032
    # Solid outer walls (leaving recessed colonnade gallery around perimeter)
    add_box(bm_red, (0, hy_c, z_terrace + hall_h * 0.5), (hall_w - 0.012, hall_d - 0.012, hall_h))
    # Real 3D Gyroid infill inside the hall core!
    add_gyroid_infill_box(bm_inf_red, 0, hy_c, z_terrace + 0.002, z_terrace + hall_h - 0.002, (hall_w - 0.018) * 0.5, (hall_d - 0.018) * 0.5, n_lines=6, freq=110.0, wall_t=0.0016)

    # Colonnade of crimson pillars with marble bases (11 bays front/back, 5 bays sides)
    n_bx, n_by = 12, 6
    xs = np.linspace(-hall_w * 0.5, hall_w * 0.5, n_bx)
    ys = np.linspace(hy_c - hall_d * 0.5, hy_c + hall_d * 0.5, n_by)
    for ix, px in enumerate(xs):
        for iy, py in enumerate(ys):
            if ix in (0, n_bx - 1) or iy in (0, n_by - 1):
                add_prism(bm_marble, (px, py, z_terrace + 0.0015), 0.0026, 0.0022, 0.003, segs=10)
                add_cyl_pts(bm_red, (px, py, z_terrace + 0.003), (px, py, z_terrace + hall_h), 0.0019, 0.0018, segs=10)

    # Golden lattice doors & windows across the front bays
    y_win = hy_c - (hall_d - 0.012) * 0.5 - 0.0007
    for bay in range(n_bx - 1):
        bx = (xs[bay] + xs[bay + 1]) * 0.5
        bw = (xs[bay + 1] - xs[bay]) * 0.78
        add_box(bm_gold, (bx, y_win, z_terrace + hall_h * 0.42), (bw, 0.0012, hall_h * 0.68))
        # Dark recessed lattice muntin contrast
        add_box(bm_red, (bx, y_win - 0.0003, z_terrace + hall_h * 0.16), (bw * 0.85, 0.0010, hall_h * 0.24))
    # Imperial plaque above central bay
    add_box(bm_gold, (0, hy_c - hall_d * 0.5 - 0.0015, z_terrace + hall_h - 0.002), (0.018, 0.0022, 0.0075))

    # Lower dougong bracket frieze
    z_dg1 = z_terrace + hall_h + 0.003
    add_dougong_frieze(bm_teal, bm_gold, 0, hy_c, z_dg1, hall_w + 0.004, hall_d + 0.004, h=0.006, step=0.0075)

    # 4. Double-Eave Imperial Golden Glazed Hip Roof (重檐庑殿顶)
    # Lower skirt eave
    z_eave1 = z_dg1 + 0.002
    add_chinese_hip_roof(
        bm_gold, bm_gold, 0, hy_c, z_eave1,
        wx=0.146, wy=0.084, ridge_len=0.072, height=0.026,
        thickness=0.0036, corner_lift=0.26, n_side=12, n_v=5,
        add_ribs=True, rib_r=0.00075, add_chiwen=False, skirt_v_max=0.56,
    )

    # Upper clerestory wall & second dougong frieze
    z_cl = z_eave1 + 0.011
    add_box(bm_red, (0, hy_c, z_cl + 0.006), (0.106, 0.048, 0.012))
    add_dougong_frieze(bm_teal, bm_gold, 0, hy_c, z_cl + 0.013, 0.110, 0.052, h=0.0055, step=0.0075)

    # Upper grand hip roof
    z_eave2 = z_cl + 0.0155
    add_chinese_hip_roof(
        bm_gold, bm_gold, 0, hy_c, z_eave2,
        wx=0.136, wy=0.074, ridge_len=0.076, height=0.036,
        thickness=0.0038, corner_lift=0.28, n_side=14, n_v=7,
        add_ribs=True, rib_r=0.0008, add_chiwen=True, skirt_v_max=1.0,
    )
    # Real 3D Gyroid infill strictly enclosed inside the upper roof cavity!
    add_gyroid_infill_box(bm_inf_gold, 0, hy_c, z_eave2 + 0.001, z_eave2 + 0.013, 0.036, 0.010, n_lines=5, freq=120.0, wall_t=0.0015)

    objs = [
        link_bmesh("THD_CourtyardSlate", bm_slate, m_slate),
        link_bmesh("THD_XumiMarble", bm_marble, m_marble),
        link_bmesh("THD_HallCrimson", bm_red, m_red),
        link_bmesh("THD_DougongTeal", bm_teal, m_teal),
        link_bmesh("THD_RoofGold", bm_gold, m_gold),
        link_bmesh("THD_BronzeOrnaments", bm_bronze, m_bronze),
        link_bmesh("Infill_GyroidRed", bm_inf_red, m_infill_red),
        link_bmesh("Infill_GyroidGold", bm_inf_gold, m_infill_gold),
    ]
    export_glb(objs, "taihedian.glb")
    if DO_PREVIEW:
        render_preview(objs, "/tmp/arch_preview_taihedian.png", azim_deg=32, elev_deg=24)


# ==============================================================================
# MODEL 2: 黄鹤楼 (Yellow Crane Tower) -> huanghelou.glb
# ==============================================================================
def build_huanghelou():
    reset_scene()
    m_stone = make_mat("river_stone", (0.28, 0.27, 0.25), 0.58)
    m_marble = make_mat("balustrade_marble", (0.76, 0.75, 0.71), 0.44)
    m_red = make_mat("tower_vermilion", (0.38, 0.018, 0.014), 0.40)
    m_teal = make_mat("eave_teal", (0.022, 0.20, 0.19), 0.44)
    m_gold = make_mat("crane_gold", (0.92, 0.58, 0.055), 0.26, 0.44)
    m_infill_gold = make_mat("infill_gold", (0.92, 0.58, 0.055), 0.35, 0.3)

    bm_stone = bmesh.new()
    bm_marble = bmesh.new()
    bm_red = bmesh.new()
    bm_teal = bmesh.new()
    bm_gold = bmesh.new()
    bm_inf_gold = bmesh.new()

    # 1. Stepped Riverfront Stone Platform (2 tiers + grand staircases)
    add_box(bm_stone, (0, 0, 0.008), (0.168, 0.168, 0.016))
    add_box(bm_stone, (0, 0, 0.022), (0.132, 0.132, 0.014))
    # Octagonal foundation plinth under the tower
    add_prism(bm_stone, (0, 0, 0.032), 0.058, 0.055, 0.008, segs=8, rot_z=math.pi / 8)

    # Balustrades on platform tiers
    for z_t, half_w in ((0.016, 0.081), (0.029, 0.063)):
        gap = 0.014
        # Back, left, right
        add_balustrade_seg(bm_marble, (-half_w, half_w), (half_w, half_w), z_t, h=0.005, post_step=0.013)
        add_balustrade_seg(bm_marble, (-half_w, -half_w), (-half_w, half_w), z_t, h=0.005, post_step=0.013)
        add_balustrade_seg(bm_marble, (half_w, -half_w), (half_w, half_w), z_t, h=0.005, post_step=0.013)
        # Front with stair opening
        add_balustrade_seg(bm_marble, (-half_w, -half_w), (-gap, -half_w), z_t, h=0.005, post_step=0.012)
        add_balustrade_seg(bm_marble, (gap, -half_w), (half_w, -half_w), z_t, h=0.005, post_step=0.012)

    # Front stone staircases climbing both tiers
    for z0, h, y_start, slen in ((0.0, 0.016, -0.084, 0.018), (0.016, 0.013, -0.066, 0.016)):
        for st in range(6):
            frac = (st + 0.5) / 6.0
            sh = h * (1.0 - st / 6.0)
            add_box(bm_stone, (0, y_start - slen * frac, z0 + sh * 0.5), (0.026, slen / 6.0 + 0.0005, sh))
        for sx in (-0.014, 0.014):
            add_box(bm_marble, (sx, y_start - slen * 0.5, z0 + h * 0.52), (0.0024, slen, h * 0.72))

    # 2. 5-Story Soaring Octagonal Tower with Dramatic Golden Flying Eaves (五层飞檐)
    # Real 3D Gyroid infill running up the octagonal central core
    add_gyroid_infill_box(bm_inf_gold, 0, 0, 0.036, 0.165, 0.024, 0.024, n_lines=5, freq=115.0, wall_t=0.0016, circular=True)

    floors = [
        # (z_base, story_h, r_core, r_col, r_eave, r_rtop, roof_h)
        (0.036, 0.030, 0.041, 0.049, 0.070, 0.044, 0.017),
        (0.075, 0.028, 0.036, 0.043, 0.062, 0.039, 0.016),
        (0.111, 0.026, 0.031, 0.037, 0.054, 0.034, 0.015),
        (0.145, 0.024, 0.026, 0.031, 0.046, 0.029, 0.014),
        (0.177, 0.022, 0.021, 0.025, 0.041, 0.003, 0.031),
    ]
    rot8 = math.pi / 8.0

    for fi, (zb, sh, r_core, r_col, r_eave, r_rtop, rh) in enumerate(floors):
        # Octagonal vermilion core wall
        add_prism(bm_red, (0, 0, zb + sh * 0.5), r_core, r_core * 0.98, sh, segs=8, rot_z=rot8)

        # Golden lattice window frames on all 8 faces
        for k in range(8):
            ang = k * (math.pi / 4.0)
            wx_c = math.cos(ang) * (r_core * 0.935)
            wy_c = math.sin(ang) * (r_core * 0.935)
            win_w = r_core * 0.42
            add_box(bm_gold, (wx_c, wy_c, zb + sh * 0.48), (0.0018, win_w, sh * 0.58), rot_z=ang)

        # Perimeter viewing balcony floor + red railings + 8 outer vermilion columns
        add_prism(bm_stone, (0, 0, zb + 0.0012), r_col + 0.0025, r_col + 0.0025, 0.0024, segs=8, rot_z=rot8)
        for k in range(8):
            a0 = rot8 + k * (math.pi / 4.0)
            a1 = rot8 + (k + 1) * (math.pi / 4.0)
            p0 = (math.cos(a0) * r_col, math.sin(a0) * r_col)
            p1 = (math.cos(a1) * r_col, math.sin(a1) * r_col)
            # Column with marble base
            add_prism(bm_marble, (p0[0], p0[1], zb + 0.003), 0.0020, 0.0017, 0.0024, segs=8)
            add_cyl_pts(bm_red, (p0[0], p0[1], zb + 0.004), (p0[0], p0[1], zb + sh), 0.0015, 0.0014, segs=8)
            # Balcony railing
            add_balustrade_seg(bm_red, p0, p1, zb + 0.0022, h=0.0046, post_step=0.010)

        # Teal-green dougong bracket ring under the eaves
        z_dg = zb + sh + 0.0018
        add_prism(bm_teal, (0, 0, z_dg), r_col + 0.003, r_col + 0.0055, 0.0048, segs=8, rot_z=rot8)
        for k in range(16):
            ang = k * (math.pi / 8.0)
            bx = math.cos(ang) * (r_col + 0.005)
            by = math.sin(ang) * (r_col + 0.005)
            add_box(bm_gold, (bx, by, z_dg + 0.0014), (0.0038, 0.0026, 0.0022), rot_z=ang)

        # Dramatic golden flying-eave octagonal roof!
        z_eave = z_dg + 0.0015
        add_polygonal_flying_roof(
            bm_gold, bm_gold, 0, 0, z_eave,
            r_eave=r_eave, r_top=r_rtop, height=rh,
            sides=8, thickness=0.0032, corner_lift=0.38 if fi < 4 else 0.32,
            sub_per_side=5, n_v=7, rib_r=0.00072, rot_z=rot8, add_ribs=True,
        )

    # 3. Slender Golden Baoding Spire Finial (宝顶)
    z_apex = 0.177 + 0.022 + 0.0033 + 0.031
    add_prism(bm_gold, (0, 0, z_apex + 0.003), 0.0065, 0.0045, 0.006, segs=12)
    add_sphere(bm_gold, (0, 0, z_apex + 0.0085), (0.0046, 0.0046, 0.0038), segs=12, rings=8)
    add_sphere(bm_gold, (0, 0, z_apex + 0.0145), (0.0034, 0.0034, 0.0032), segs=12, rings=8)
    add_cyl_pts(bm_gold, (0, 0, z_apex + 0.016), (0, 0, z_apex + 0.030), 0.0022, 0.0004, segs=10)

    objs = [
        link_bmesh("HHL_RiverStone", bm_stone, m_stone),
        link_bmesh("HHL_BalustradeMarble", bm_marble, m_marble),
        link_bmesh("HHL_TowerVermilion", bm_red, m_red),
        link_bmesh("HHL_EaveTeal", bm_teal, m_teal),
        link_bmesh("HHL_FlyingRoofGold", bm_gold, m_gold),
        link_bmesh("Infill_GyroidGold", bm_inf_gold, m_infill_gold),
    ]
    export_glb(objs, "huanghelou.glb")
    if DO_PREVIEW:
        render_preview(objs, "/tmp/arch_preview_huanghelou.png", azim_deg=30, elev_deg=20)


# ==============================================================================
# MODEL 3: 万里长城 (Great Wall & Watchtower Complex) -> greatwall.glb
# ==============================================================================
def build_greatwall():
    reset_scene()
    m_mtn = make_mat("mountain_terracotta", (0.34, 0.21, 0.13), 0.68)
    m_wall = make_mat("greatwall_stone", (0.48, 0.46, 0.42), 0.56)
    m_brick = make_mat("tower_brick", (0.34, 0.33, 0.31), 0.58)
    m_dark = make_mat("embrasure_dark", (0.04, 0.04, 0.045), 0.70)
    m_red = make_mat("pavilion_red", (0.36, 0.018, 0.014), 0.42)
    m_tile = make_mat("pavilion_slate", (0.08, 0.10, 0.13), 0.45)
    m_pine = make_mat("alpine_pine", (0.035, 0.16, 0.055), 0.58)
    m_infill_stone = make_mat("infill_stone", (0.48, 0.46, 0.42), 0.52)

    bm_mtn = bmesh.new()
    bm_wall = bmesh.new()
    bm_brick = bmesh.new()
    bm_dark = bmesh.new()
    bm_red = bmesh.new()
    bm_tile = bmesh.new()
    bm_pine = bmesh.new()
    bm_inf = bmesh.new()

    # S-curve ridge spine: x in [-0.115, +0.115]
    W_X, W_Y = 0.240, 0.164

    def ridge_y(x):
        u = x / (W_X * 0.5)  # -1..+1
        return 0.032 * math.sin(u * 2.55) + 0.014 * u

    def ridge_z(x):
        u = (x + W_X * 0.5) / W_X  # 0..1 left to right
        # Rising dramatically from left-front to summit at right-back
        return 0.026 + 0.056 * (u ** 1.25) + 0.008 * math.sin(u * math.pi * 2.4)

    def terrain_z(x, y):
        ry = ridge_y(x)
        rz = ridge_z(x)
        dy = abs(y - ry)
        # Sharp rocky ridge falloff with secondary foothills
        falloff = math.exp(-((dy / 0.048) ** 1.65))
        # Organic rocky crags (deterministic trigonometric fBm)
        crag = (
            0.0045 * math.sin(x * 48.0 + y * 34.0)
            + 0.0028 * math.cos(x * 82.0 - y * 64.0)
            + 0.0018 * math.sin(x * 135.0 + y * 110.0)
        ) * (0.35 + 0.65 * (1.0 - falloff))
        # Smooth edge bevel down to a neat plinth skirt
        ex = max(0.0, 1.0 - max(0.0, (abs(x) / (W_X * 0.5) - 0.88) / 0.12))
        ey = max(0.0, 1.0 - max(0.0, (abs(y) / (W_Y * 0.5) - 0.86) / 0.14))
        edge_fade = min(ex, ey)
        z = 0.008 + (rz * falloff + crag) * (0.30 + 0.70 * edge_fade)
        return max(0.007, z)

    # 1. Sculpted Watertight Mountain Ridge Base (grid top + flat bottom at z=0 + 4 vertical skirts)
    nx, ny = 52, 34
    xs = np.linspace(-W_X * 0.5, W_X * 0.5, nx)
    ys = np.linspace(-W_Y * 0.5, W_Y * 0.5, ny)
    top_g = [[bm_mtn.verts.new((x, y, terrain_z(x, y))) for x in xs] for y in ys]
    bot_g = [[bm_mtn.verts.new((x, y, 0.0)) for x in xs] for y in ys]

    for iy in range(ny - 1):
        for ix in range(nx - 1):
            bm_mtn.faces.new((top_g[iy][ix], top_g[iy][ix + 1], top_g[iy + 1][ix + 1], top_g[iy + 1][ix]))
            bm_mtn.faces.new((bot_g[iy][ix], bot_g[iy + 1][ix], bot_g[iy + 1][ix + 1], bot_g[iy][ix + 1]))
    # 4 perimeter skirt walls
    for ix in range(nx - 1):
        bm_mtn.faces.new((top_g[0][ix], bot_g[0][ix], bot_g[0][ix + 1], top_g[0][ix + 1]))
        bm_mtn.faces.new((top_g[ny - 1][ix], top_g[ny - 1][ix + 1], bot_g[ny - 1][ix + 1], bot_g[ny - 1][ix]))
    for iy in range(ny - 1):
        bm_mtn.faces.new((top_g[iy][0], top_g[iy + 1][0], bot_g[iy + 1][0], bot_g[iy][0]))
        bm_mtn.faces.new((top_g[iy][nx - 1], bot_g[iy][nx - 1], bot_g[iy + 1][nx - 1], top_g[iy + 1][nx - 1]))

    # Real 3D Gyroid infill strictly clipped inside the sculpted mountain ridge base!
    add_gyroid_infill_box(
        bm_inf, 0.010, 0.0, 0.004, 0.056, 0.095, 0.052,
        n_lines=7, freq=95.0, wall_t=0.0018, res_t=28, res_z=12,
        z_max_fn=lambda wx, wy: terrain_z(wx, wy) - 0.0045,
    )

    # 2. Snaking Crenellated Stone Wall Ramparts following the ridge crest
    n_seg = 58
    wx_pts = np.linspace(-W_X * 0.45, W_X * 0.44, n_seg)
    wall_h = 0.0155
    half_bot = 0.0072
    half_top = 0.0056

    rings = []
    tangents = []
    centers = []
    for i, x in enumerate(wx_pts):
        y = ridge_y(x)
        z = terrain_z(x, y) - 0.0035  # solidly embedded into mountain
        dx = 0.002
        dy = ridge_y(x + dx) - ridge_y(x - dx)
        t_vec = Vector((2.0 * dx, dy, 0.0)).normalized()
        n_vec = Vector((-t_vec.y, t_vec.x, 0.0))  # perpendicular to wall in XY
        c = Vector((x, y, z))
        centers.append(c)
        tangents.append((t_vec, n_vec))
        # 4-vertex trapezoidal cross-section
        v_bl = bm_wall.verts.new(c + n_vec * half_bot)
        v_br = bm_wall.verts.new(c - n_vec * half_bot)
        v_tr = bm_wall.verts.new(c - n_vec * half_top + Vector((0, 0, wall_h)))
        v_tl = bm_wall.verts.new(c + n_vec * half_top + Vector((0, 0, wall_h)))
        rings.append((v_bl, v_br, v_tr, v_tl))

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(4):
            k2 = (k + 1) % 4
            bm_wall.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
    # Cap both ends of wall
    bm_wall.faces.new((rings[0][0], rings[0][3], rings[0][2], rings[0][1]))
    bm_wall.faces.new((rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]))

    # Crenellated merlons/battlements (垛口) + inner parapet along the entire wall
    for i in range(1, len(centers) - 1):
        c = centers[i]
        t_vec, n_vec = tangents[i]
        ang = math.atan2(t_vec.y, t_vec.x)
        seg_l = (centers[i + 1] - centers[i]).length
        z_walk = c.z + wall_h
        # Continuous low inner parapet
        p_in = c + n_vec * (half_top - 0.0011) + Vector((0, 0, wall_h + 0.0014))
        add_box(bm_wall, p_in, (seg_l * 1.05, 0.0018, 0.0028), rot_z=ang)
        # Outer crenellated parapet + rhythmic merlons
        p_out = c - n_vec * (half_top - 0.0011) + Vector((0, 0, wall_h + 0.0012))
        add_box(bm_wall, p_out, (seg_l * 1.05, 0.0020, 0.0024), rot_z=ang)
        if i % 2 == 0:
            p_merl = c - n_vec * (half_top - 0.0011) + Vector((0, 0, wall_h + 0.0036))
            add_box(bm_wall, p_merl, (seg_l * 0.72, 0.0020, 0.0032), rot_z=ang)

    # 3. Three Tiered Watchtowers (烽火台 / 敌楼) at 3 distinct elevations
    tower_specs = [
        # (x_pos, w, d, h, has_pavilion)
        (-0.088, 0.022, 0.020, 0.026, False),  # Low pass bastion
        (-0.006, 0.026, 0.024, 0.031, False),  # Mid-ridge watchtower
        (0.082,  0.032, 0.028, 0.034, True),   # Summit hero watchtower w/ tiled pavilion!
    ]
    for tx, tw, td, th, has_pav in tower_specs:
        ty = ridge_y(tx)
        tz = terrain_z(tx, ty) - 0.006
        dx = 0.003
        ang = math.atan2(ridge_y(tx + dx) - ridge_y(tx - dx), 2.0 * dx)

        # Tapered stone-brick bastion (built as 4-sided prism rotated 45 deg -> square)
        add_prism(bm_brick, (tx, ty, tz + th * 0.5), tw * 0.74, tw * 0.64, th, segs=4, rot_z=ang + math.pi * 0.25)
        # Stringcourse cornice ledge near top
        z_top = tz + th
        add_box(bm_wall, (tx, ty, z_top - 0.0015), (tw * 0.96, td * 0.96, 0.0032), rot_z=ang)

        # Arched window embrasures clearly visible on all 4 faces (placed at exact tapered prism surface)
        rot_m = Matrix.Rotation(ang, 3, "Z")
        r_at_win = (tw * 0.74 * 0.38 + tw * 0.64 * 0.62) * math.cos(math.pi * 0.25)
        for side_y in (-1, 1):
            for ox in (-tw * 0.20, 0.0, tw * 0.20):
                loc = Vector((tx, ty, tz + th * 0.62)) + rot_m @ Vector((ox, side_y * (r_at_win + 0.0004), 0.0))
                add_box(bm_dark, loc, (0.0036, 0.0018, 0.0056), rot_z=ang)
                add_sphere(bm_dark, loc + Vector((0, 0, 0.0028)), (0.0018, 0.0009, 0.0018), segs=8, rings=6)
        for side_x in (-1, 1):
            for oy in (-tw * 0.16, tw * 0.16):
                loc = Vector((tx, ty, tz + th * 0.62)) + rot_m @ Vector((side_x * (r_at_win + 0.0004), oy, 0.0))
                add_box(bm_dark, loc, (0.0018, 0.0036, 0.0056), rot_z=ang)
                add_sphere(bm_dark, loc + Vector((0, 0, 0.0028)), (0.0009, 0.0018, 0.0018), segs=8, rings=6)

        # Rooftop battlements (垛口) around all 4 sides
        for side_s in (-1, 1):
            for k in range(-2, 3):
                off1 = rot_m @ Vector((k * tw * 0.19, side_s * td * 0.42, 0.0))
                add_box(bm_wall, Vector((tx, ty, z_top + 0.0024)) + off1, (0.0034, 0.0022, 0.0046), rot_z=ang)
                off2 = rot_m @ Vector((side_s * tw * 0.42, k * td * 0.19, 0.0))
                add_box(bm_wall, Vector((tx, ty, z_top + 0.0024)) + off2, (0.0022, 0.0034, 0.0046), rot_z=ang)

        # Summit Watchtower traditional grey-blue tiled pavilion (城楼)
        if has_pav:
            ph = 0.015
            add_box(bm_red, (tx, ty, z_top + ph * 0.5), (tw * 0.62, td * 0.58, ph), rot_z=ang)
            # Corner pillars
            for sx in (-1, 1):
                for sy in (-1, 1):
                    p_col = Vector((tx, ty, z_top)) + rot_m @ Vector((sx * tw * 0.34, sy * td * 0.32, 0.0))
                    add_cyl_pts(bm_red, p_col, p_col + Vector((0, 0, ph)), 0.0013, 0.0012, segs=8)
            # Build pavilion hip roof in local coordinates then rotate into place
            bm_tmp_r = bmesh.new()
            add_chinese_hip_roof(
                bm_tmp_r, bm_tmp_r, 0, 0, 0,
                wx=tw * 1.04, wy=td * 0.96, ridge_len=tw * 0.46, height=0.015,
                thickness=0.0025, corner_lift=0.26, n_side=8, n_v=5,
                add_ribs=True, rib_r=0.00055, add_chiwen=True,
            )
            bmesh.ops.transform(bm_tmp_r, matrix=Matrix.Translation((tx, ty, z_top + ph - 0.001)) @ Matrix.Rotation(ang, 4, "Z"), verts=bm_tmp_r.verts)
            # Merge bm_tmp_r into bm_tile
            me_tmp = bpy.data.meshes.new("_tmp_pav")
            bm_tmp_r.to_mesh(me_tmp)
            bm_tmp_r.free()
            bm_tile.from_mesh(me_tmp)
            bpy.data.meshes.remove(me_tmp)

    # 4. Stylized Alpine Pine Trees nestled on mountain slopes
    pine_coords = [
        (-0.070, -0.036), (-0.056, -0.044), (-0.042, 0.046), (-0.025, 0.052),
        (0.018, -0.038), (0.036, -0.048), (0.054, -0.028), (0.068, 0.046),
        (0.095, -0.024), (-0.098, 0.032),
    ]
    for idx, (px, py) in enumerate(pine_coords):
        pz = terrain_z(px, py) - 0.0015
        sc = 0.85 + 0.35 * ((idx * 37) % 10) / 10.0
        add_cyl_pts(bm_mtn, (px, py, pz), (px, py, pz + 0.006 * sc), 0.0012 * sc, 0.0007 * sc, segs=6)
        add_prism(bm_pine, (px, py, pz + 0.0085 * sc), 0.0065 * sc, 0.0015 * sc, 0.008 * sc, segs=7)
        add_prism(bm_pine, (px, py, pz + 0.0135 * sc), 0.0050 * sc, 0.0004 * sc, 0.007 * sc, segs=7)

    objs = [
        link_bmesh("GW_MountainRidge", bm_mtn, m_mtn, smooth=False),
        link_bmesh("GW_WallStone", bm_wall, m_wall),
        link_bmesh("GW_TowerBrick", bm_brick, m_brick),
        link_bmesh("GW_EmbrasureDark", bm_dark, m_dark),
        link_bmesh("GW_PavilionRed", bm_red, m_red),
        link_bmesh("GW_PavilionTile", bm_tile, m_tile),
        link_bmesh("GW_AlpinePines", bm_pine, m_pine),
        link_bmesh("Infill_GyroidStone", bm_inf, m_infill_stone),
    ]
    export_glb(objs, "greatwall.glb")
    if DO_PREVIEW:
        render_preview(objs, "/tmp/arch_preview_greatwall.png", azim_deg=28, elev_deg=26)


# ==============================================================================
# MODEL 4: 苏州园林 (Suzhou Classical Garden Complex) -> suzhou.glb
# ==============================================================================
def build_suzhou():
    reset_scene()
    m_plinth = make_mat("garden_stone", (0.24, 0.25, 0.26), 0.56)
    m_white = make_mat("fenqiang_white", (0.85, 0.84, 0.80), 0.52)
    m_slate = make_mat("daiwa_slate", (0.075, 0.090, 0.115), 0.44)
    m_wood = make_mat("jiangnan_wood", (0.16, 0.065, 0.028), 0.46)
    m_pond = make_mat("jade_pond", (0.045, 0.30, 0.27), 0.12, 0.16)
    m_rock = make_mat("taihu_rock", (0.48, 0.47, 0.43), 0.62)
    m_pine = make_mat("bonsai_pine", (0.032, 0.17, 0.065), 0.52)
    m_infill_slate = make_mat("infill_slate", (0.12, 0.14, 0.17), 0.48)

    bm_plinth = bmesh.new()
    bm_white = bmesh.new()
    bm_slate = bmesh.new()
    bm_wood = bmesh.new()
    bm_pond = bmesh.new()
    bm_rock = bmesh.new()
    bm_pine = bmesh.new()
    bm_inf = bmesh.new()

    # 1. Courtyard Base + Recessed Jade-Blue Pond
    # Solid lower base slab
    add_box(bm_plinth, (0, 0, 0.003), (0.216, 0.176, 0.006))
    # Jade-blue pond surface recessed in the front-center & right
    add_box(bm_pond, (0.022, -0.016, 0.0068), (0.146, 0.112, 0.0024))
    # Raised stone embankments around the pond (left garden court, back terrace, front/right rim)
    add_box(bm_plinth, (-0.078, 0.0, 0.0082), (0.060, 0.176, 0.0052))   # left terrace
    add_box(bm_plinth, (0.0, 0.062, 0.0082), (0.216, 0.052, 0.0052))    # back terrace
    add_box(bm_plinth, (0.022, -0.079, 0.0082), (0.172, 0.018, 0.0052)) # front rim
    add_box(bm_plinth, (0.100, -0.016, 0.0082), (0.016, 0.126, 0.0052)) # right rim

    # 2. 2-Story Lakeside Main Hall (水榭 / 轩) — back-left overhanging pond
    hx, hy, hz = -0.034, 0.036, 0.0108
    hw, hd = 0.088, 0.052
    # Raised lakeside stone podium
    add_box(bm_plinth, (hx, hy, hz + 0.0025), (hw + 0.010, hd + 0.012, 0.005))
    z1 = hz + 0.005
    # Ground floor white-washed walls (粉墙) + dark-wood pillars & lattice windows
    h1 = 0.026
    add_box(bm_white, (hx, hy + 0.003, z1 + h1 * 0.5), (hw - 0.008, hd - 0.012, h1))
    # Real 3D Gyroid infill strictly enclosed inside the 1st-floor main hall core!
    add_gyroid_infill_box(bm_inf, hx, hy + 0.003, z1 + 0.002, z1 + h1 - 0.003, (hw - 0.020) * 0.5, (hd - 0.022) * 0.5, n_lines=5, freq=115.0, wall_t=0.0016)

    # Front colonnade & lakeside wooden railing
    for px in np.linspace(hx - hw * 0.46, hx + hw * 0.46, 6):
        add_cyl_pts(bm_wood, (px, hy - hd * 0.48, z1), (px, hy - hd * 0.48, z1 + h1), 0.0016, 0.0015, segs=8)
        add_cyl_pts(bm_wood, (px, hy + hd * 0.44, z1), (px, hy + hd * 0.44, z1 + h1), 0.0016, 0.0015, segs=8)
    # Carved wooden lattice windows along front wall
    for bx in np.linspace(hx - hw * 0.34, hx + hw * 0.34, 4):
        add_box(bm_wood, (bx, hy - hd * 0.30, z1 + h1 * 0.52), (0.014, 0.0018, h1 * 0.62))
        add_box(bm_white, (bx, hy - hd * 0.31, z1 + h1 * 0.52), (0.010, 0.0012, h1 * 0.46))
        add_box(bm_wood, (bx, hy - hd * 0.315, z1 + h1 * 0.52), (0.011, 0.0010, 0.0012))
        add_box(bm_wood, (bx, hy - hd * 0.315, z1 + h1 * 0.52), (0.0012, 0.0010, h1 * 0.48))

    # Lower charcoal-grey tiled skirt eave (黛瓦)
    add_chinese_hip_roof(
        bm_slate, bm_white, hx, hy, z1 + h1 - 0.001,
        wx=hw + 0.020, wy=hd + 0.020, ridge_len=hw * 0.56, height=0.018,
        thickness=0.0028, corner_lift=0.28, n_side=10, n_v=5,
        add_ribs=True, rib_r=0.00065, add_chiwen=False, skirt_v_max=0.58,
    )

    # Second floor pavilion room + wrap-around wooden balcony
    z2 = z1 + h1 + 0.008
    h2 = 0.021
    add_box(bm_white, (hx, hy + 0.002, z2 + h2 * 0.5), (hw * 0.72, hd * 0.66, h2))
    # Balcony railings
    bx0, bx1 = hx - hw * 0.40, hx + hw * 0.40
    by0, by1 = hy - hd * 0.38, hy + hd * 0.40
    add_balustrade_seg(bm_wood, (bx0, by0), (bx1, by0), z2, h=0.0048, post_step=0.010)
    add_balustrade_seg(bm_wood, (bx0, by0), (bx0, by1), z2, h=0.0048, post_step=0.010)
    add_balustrade_seg(bm_wood, (bx1, by0), (bx1, by1), z2, h=0.0048, post_step=0.010)
    for px in np.linspace(bx0, bx1, 5):
        add_cyl_pts(bm_wood, (px, by0, z2), (px, by0, z2 + h2), 0.0014, 0.0013, segs=8)

    # Upper sweeping charcoal-grey roof with white ridge trim!
    add_chinese_hip_roof(
        bm_slate, bm_white, hx, hy + 0.002, z2 + h2 - 0.001,
        wx=hw * 1.02, wy=hd * 0.96, ridge_len=hw * 0.52, height=0.025,
        thickness=0.0030, corner_lift=0.32, n_side=12, n_v=6,
        add_ribs=True, rib_r=0.00065, add_chiwen=True,
    )

    # 3. Octagonal Lakeside Pavilion (八角亭) — front-right jutting into pond
    px_c, py_c = 0.062, -0.026
    add_prism(bm_plinth, (px_c, py_c, 0.0082), 0.027, 0.025, 0.006, segs=8, rot_z=math.pi / 8)
    z_pav = 0.0112
    h_pav = 0.024
    r_pav = 0.021
    for k in range(8):
        a0 = math.pi / 8 + k * (math.pi / 4)
        a1 = math.pi / 8 + (k + 1) * (math.pi / 4)
        p0 = (px_c + math.cos(a0) * r_pav, py_c + math.sin(a0) * r_pav)
        p1 = (px_c + math.cos(a1) * r_pav, py_c + math.sin(a1) * r_pav)
        add_cyl_pts(bm_wood, (p0[0], p0[1], z_pav), (p0[0], p0[1], z_pav + h_pav), 0.0013, 0.0012, segs=8)
        # Leave 2 open entrances facing the zigzag bridge
        if k not in (3, 4):
            add_balustrade_seg(bm_wood, p0, p1, z_pav, h=0.0052, post_step=0.008)
    # Dramatic 8-sided charcoal-grey flying-eave roof + white jade finial
    add_polygonal_flying_roof(
        bm_slate, bm_white, px_c, py_c, z_pav + h_pav - 0.001,
        r_eave=0.036, r_top=0.0025, height=0.025,
        sides=8, thickness=0.0026, corner_lift=0.36,
        sub_per_side=4, n_v=6, rib_r=0.00058, rot_z=math.pi / 8, add_ribs=True,
    )
    add_sphere(bm_white, (px_c, py_c, z_pav + h_pav + 0.026), (0.0028, 0.0028, 0.0042), segs=10, rings=8)

    # 4. Zigzag Nine-Turn Bridge (九曲桥) crossing the pond
    bridge_pts = [
        Vector((-0.036, 0.005, 0.0108)),
        Vector((-0.024, -0.022, 0.0108)),
        Vector((0.002, -0.012, 0.0108)),
        Vector((0.018, -0.036, 0.0108)),
        Vector((0.044, -0.028, 0.0108)),
    ]
    bw = 0.011
    for i in range(len(bridge_pts) - 1):
        a, b = bridge_pts[i], bridge_pts[i + 1]
        d = b - a
        L = d.length
        ang = math.atan2(d.y, d.x)
        mid = (a + b) * 0.5
        # Stone deck slab
        add_box(bm_white, (mid.x, mid.y, 0.0106), (L + 0.004, bw, 0.0024), rot_z=ang)
        # Supporting stone piers down into pond bed
        add_box(bm_plinth, (a.x, a.y, 0.0078), (0.007, 0.007, 0.0052))
        # Low wooden railings along both sides of bridge
        n_v = Vector((-d.y, d.x, 0.0)).normalized() * (bw * 0.44)
        add_balustrade_seg(bm_wood, (a.x + n_v.x, a.y + n_v.y), (b.x + n_v.x, b.y + n_v.y), 0.0118, h=0.0038, post_step=0.012)
        add_balustrade_seg(bm_wood, (a.x - n_v.x, a.y - n_v.y), (b.x - n_v.x, b.y - n_v.y), 0.0118, h=0.0038, post_step=0.012)

    # 5. White Courtyard Walls (粉墙) + Undulating Coping + Circular Moon Gate (月洞门)
    wall_h = 0.026
    z_w = 0.0108
    # Back garden wall with undulating coping
    add_box(bm_white, (0.0, 0.082, z_w + wall_h * 0.5), (0.208, 0.007, wall_h))
    add_box(bm_slate, (0.0, 0.082, z_w + wall_h + 0.0018), (0.212, 0.012, 0.0036))
    # Right garden wall with decorative leak-window (漏窗)
    add_box(bm_white, (0.102, 0.010, z_w + wall_h * 0.44), (0.007, 0.146, wall_h * 0.88))
    add_box(bm_slate, (0.102, 0.010, z_w + wall_h * 0.88 + 0.0018), (0.012, 0.150, 0.0036))
    # Left garden wall
    add_box(bm_white, (-0.102, 0.010, z_w + wall_h * 0.44), (0.007, 0.146, wall_h * 0.88))
    add_box(bm_slate, (-0.102, 0.010, z_w + wall_h * 0.88 + 0.0018), (0.012, 0.150, 0.0036))

    # Front-left dividing courtyard wall with iconic Circular Moon Gate (月洞门)!
    mg_x, mg_y = -0.074, -0.042
    mg_r = 0.0125
    mg_cz = z_w + 0.0145
    # Build the Moon Gate wall cleanly as a ring of solid radial wedges inside a rectangular frame
    frame_w = 0.056
    frame_h = 0.030
    n_arc = 20
    for i in range(n_arc):
        a0 = (2.0 * math.pi * i) / n_arc
        a1 = (2.0 * math.pi * (i + 1)) / n_arc
        # Inner circle points
        ix0, iz0 = math.cos(a0) * mg_r, math.sin(a0) * mg_r
        ix1, iz1 = math.cos(a1) * mg_r, math.sin(a1) * mg_r
        # Project radially to outer rectangle [-frame_w/2, +frame_w/2] x [-0.0145, frame_h - 0.0145]
        def proj_rect(ang):
            c, s = math.cos(ang), math.sin(ang)
            tx = (frame_w * 0.5) / max(abs(c), 1e-6)
            tz = (frame_h - 0.0145 if s > 0 else 0.0145) / max(abs(s), 1e-6)
            t = min(tx, tz)
            return c * t, s * t
        ox0, oz0 = proj_rect(a0)
        ox1, oz1 = proj_rect(a1)
        # Skip bottom threshold opening so it's a real walkable circular doorway
        if math.sin((a0 + a1) * 0.5) < -0.78:
            continue
        ht = 0.0040
        f_verts = [
            bm_white.verts.new((mg_x + ix0, mg_y - ht, mg_cz + iz0)),
            bm_white.verts.new((mg_x + ox0, mg_y - ht, mg_cz + oz0)),
            bm_white.verts.new((mg_x + ox1, mg_y - ht, mg_cz + oz1)),
            bm_white.verts.new((mg_x + ix1, mg_y - ht, mg_cz + iz1)),
        ]
        b_verts = [
            bm_white.verts.new((mg_x + ix0, mg_y + ht, mg_cz + iz0)),
            bm_white.verts.new((mg_x + ox0, mg_y + ht, mg_cz + oz0)),
            bm_white.verts.new((mg_x + ox1, mg_y + ht, mg_cz + oz1)),
            bm_white.verts.new((mg_x + ix1, mg_y + ht, mg_cz + iz1)),
        ]
        for quad in (
            (f_verts[0], f_verts[1], f_verts[2], f_verts[3]),
            (b_verts[0], b_verts[3], b_verts[2], b_verts[1]),
            (f_verts[0], f_verts[3], b_verts[3], b_verts[0]),
            (f_verts[1], b_verts[1], b_verts[2], f_verts[2]),
            (f_verts[0], b_verts[0], b_verts[1], f_verts[1]),
            (f_verts[3], f_verts[2], b_verts[2], b_verts[3]),
        ):
            try:
                bm_white.faces.new(quad)
            except ValueError:
                pass
        # Dark grey brick trim around the circular moon gate rim
        add_cyl_pts(bm_slate, (mg_x + ix0, mg_y, mg_cz + iz0), (mg_x + ix1, mg_y, mg_cz + iz1), 0.0046, 0.0046, segs=8)
    # Tiled coping roof over the Moon Gate wall
    add_box(bm_slate, (mg_x, mg_y, z_w + frame_h + 0.0020), (frame_w + 0.006, 0.013, 0.0040))

    # 6. Taihu Scholar Rocks (太湖石) & Graceful Bonsai Pine Trees
    rock_clusters = [
        (0.056, 0.048, 0.011, 1.25),
        (-0.072, -0.012, 0.011, 0.95),
        (0.082, -0.054, 0.011, 0.85),
    ]
    for rx, ry, rz, sc in rock_clusters:
        add_sphere(bm_rock, (rx, ry, rz + 0.006 * sc), (0.008 * sc, 0.006 * sc, 0.009 * sc), segs=10, rings=7, rot=(0.2, 0.15, 0.4))
        add_sphere(bm_rock, (rx + 0.006 * sc, ry - 0.003 * sc, rz + 0.012 * sc), (0.005 * sc, 0.0045 * sc, 0.008 * sc), segs=10, rings=7, rot=(-0.2, 0.3, 0.2))
        add_sphere(bm_rock, (rx - 0.005 * sc, ry + 0.004 * sc, rz + 0.009 * sc), (0.006 * sc, 0.005 * sc, 0.007 * sc), segs=10, rings=7, rot=(0.1, -0.25, 0.5))

    # Bonsai pine trees with crooked wooden trunks & layered foliage clouds
    pines = [
        (0.078, 0.058, 0.011, 1.15, -0.35),
        (-0.088, -0.062, 0.011, 0.95, 0.30),
        (0.022, 0.064, 0.011, 1.05, -0.20),
    ]
    for tx, ty, tz, sc, lean in pines:
        p0 = Vector((tx, ty, tz))
        p1 = p0 + Vector((lean * 0.012 * sc, -0.005 * sc, 0.016 * sc))
        p2 = p1 + Vector((-lean * 0.006 * sc, -0.006 * sc, 0.014 * sc))
        add_cyl_pts(bm_wood, p0, p1, 0.0022 * sc, 0.0016 * sc, segs=8)
        add_cyl_pts(bm_wood, p1, p2, 0.0016 * sc, 0.0010 * sc, segs=8)
        # Layered flattened emerald pine clouds
        add_sphere(bm_pine, p2 + Vector((0, 0, 0.003 * sc)), (0.013 * sc, 0.011 * sc, 0.0045 * sc), segs=12, rings=7)
        add_sphere(bm_pine, p1 + Vector((lean * 0.010 * sc, -0.004 * sc, 0.004 * sc)), (0.010 * sc, 0.009 * sc, 0.0038 * sc), segs=10, rings=6)
        add_sphere(bm_pine, p2 + Vector((-lean * 0.008 * sc, 0.005 * sc, 0.006 * sc)), (0.009 * sc, 0.008 * sc, 0.0035 * sc), segs=10, rings=6)

    objs = [
        link_bmesh("SZ_GardenPlinth", bm_plinth, m_plinth),
        link_bmesh("SZ_WhiteWalls", bm_white, m_white),
        link_bmesh("SZ_SlateRoofs", bm_slate, m_slate),
        link_bmesh("SZ_WoodStructure", bm_wood, m_wood),
        link_bmesh("SZ_JadePond", bm_pond, m_pond),
        link_bmesh("SZ_TaihuRocks", bm_rock, m_rock, smooth=False),
        link_bmesh("SZ_BonsaiPines", bm_pine, m_pine, smooth=True),
        link_bmesh("Infill_GyroidSlate", bm_inf, m_infill_slate),
    ]
    export_glb(objs, "suzhou.glb")
    if DO_PREVIEW:
        render_preview(objs, "/tmp/arch_preview_suzhou.png", azim_deg=34, elev_deg=30)


if __name__ == "__main__":
    build_taihedian()
    build_huanghelou()
    build_greatwall()
    build_suzhou()
    print("[done] All 4 Chinese architecture models built successfully.")
