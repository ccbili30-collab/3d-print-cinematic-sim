"""
Exports web-ready GLB models from Blender:
  - temple.glb   : 天坛祈年殿 (re-uses the geometry builders from the Cycles project, incl. real 3D gyroid infill)
  - nailong.glb  : 奶龙 (procedural chubby yellow dragon figurine)

  Blender -b --python export_models.py -- <out_dir>
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = ARGV[0] if ARGV else os.path.abspath("public/models")
os.makedirs(OUT, exist_ok=True)

sys.path.insert(0, "/Users/bytedance/.gemini/antigravity/scratch/temple-of-heaven-cycles")
import build_temple_3dprint as T  # noqa: E402  (runs factory reset, defines builders)

scene = bpy.context.scene


def mat(name, color, rough=0.45, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    return m


def export(objs, filename):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    path = os.path.join(OUT, filename)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True)
    print("[export]", path, os.path.getsize(path) // 1024, "KB")


# ------------------------------------------------------------------ temple
def build_temple():
    mats = {
        "pla_grey": mat("grey_brick", (0.20, 0.21, 0.23)),
        "pla_marble": mat("marble", (0.75, 0.74, 0.70)),
        "pla_red": mat("crimson_red", (0.32, 0.014, 0.012)),
        "pla_blue": mat("cobalt_blue", (0.012, 0.075, 0.55)),
        "pla_blue_dark": mat("cobalt_dark", (0.006, 0.045, 0.34)),
        "pla_cyan": mat("celadon", (0.08, 0.45, 0.50)),
        "pla_gold": mat("gold_silk", (0.90, 0.55, 0.08), 0.3, 0.4),
        "backdrop": mat("tmp", (0, 0, 0)),
    }
    objs, cutter = T.build_temple_of_heaven(mats)
    bpy.data.objects.remove(cutter, do_unlink=True)
    infill = {"Infill_GyroidRed": mat("infill_red", (0.32, 0.014, 0.012)), "Infill_GyroidBlue": mat("infill_blue", (0.012, 0.075, 0.55))}
    for o in objs:
        for md in list(o.modifiers):
            o.modifiers.remove(md)
        if o.name in infill:
            o.data.materials[0] = infill[o.name]
    export(objs, "temple.glb")
    for o in objs:
        bpy.data.objects.remove(o, do_unlink=True)


# ------------------------------------------------------------------ nailong
def sphere(bm, c, r, rot=(0, 0, 0), segs=56, rings=28):
    m = Matrix.Translation(c) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((r[0], r[1], r[2], 1.0))
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0, matrix=m)


def build_nailong():
    col = bpy.data.collections.new("Nailong")
    scene.collection.children.link(col)
    Y, C, W, K, P, R = (bmesh.new() for _ in range(6))  # yellow cream white black pink red

    # body & belly
    sphere(Y, (0, 0, 0.050), (0.058, 0.050, 0.052))
    sphere(C, (0, -0.027, 0.046), (0.040, 0.029, 0.040))
    # head (wide, slightly squashed, big like the meme)
    sphere(Y, (0, -0.004, 0.122), (0.066, 0.055, 0.051))
    # ears
    for s in (-1, 1):
        sphere(Y, (s * 0.047, 0.002, 0.161), (0.012, 0.010, 0.016), rot=(0, s * 0.5, 0))
    # eyes (black ovals + tiny highlights)
    for s in (-1, 1):
        sphere(K, (s * 0.027, -0.0525, 0.130), (0.0075, 0.0045, 0.0105), segs=32, rings=16)
        sphere(W, (s * 0.0255, -0.0562, 0.1345), (0.0026, 0.0018, 0.0026), segs=16, rings=8)
        sphere(P, (s * 0.041, -0.047, 0.113), (0.010, 0.0042, 0.0072), segs=24, rings=12)
    # smile: wide but shallow so it reads as a grin, not a beak
    sphere(R, (0, -0.0508, 0.1095), (0.030, 0.0050, 0.0105), segs=40, rings=20)
    sphere(P, (0, -0.0528, 0.1055), (0.0125, 0.0028, 0.0052), segs=24, rings=12)
    for s in (-1, 1):
        sphere(Y, (s * 0.0305, -0.0505, 0.1130), (0.0045, 0.0045, 0.0045), segs=16, rings=8)  # smile dimples
    # hair tuft
    sphere(C, (-0.006, -0.004, 0.175), (0.005, 0.004, 0.012), rot=(0, -0.35, 0), segs=24, rings=12)
    sphere(C, (0.000, -0.004, 0.178), (0.005, 0.004, 0.013), segs=24, rings=12)
    sphere(C, (0.006, -0.004, 0.175), (0.005, 0.004, 0.012), rot=(0, 0.35, 0), segs=24, rings=12)
    # arms & feet
    for s in (-1, 1):
        sphere(Y, (s * 0.061, -0.020, 0.058), (0.014, 0.016, 0.026), rot=(0, s * 0.45, 0), segs=40, rings=20)
        sphere(Y, (s * 0.029, -0.030, 0.010), (0.026, 0.036, 0.012), segs=40, rings=20)
    # tail
    sphere(Y, (0, 0.055, 0.030), (0.020, 0.030, 0.020), segs=40, rings=20)
    sphere(Y, (0, 0.080, 0.034), (0.014, 0.022, 0.014), segs=32, rings=16)
    sphere(Y, (0, 0.098, 0.041), (0.009, 0.014, 0.009), segs=24, rings=12)
    # back spikes
    for z, y, r in ((0.092, 0.044, 0.008), (0.070, 0.050, 0.007), (0.047, 0.058, 0.006)):
        sphere(C, (0, y, z), (r, r, r * 1.3), segs=24, rings=12)

    parts = [
        ("Nl_Yellow", Y, mat("nl_yellow", (0.95, 0.62, 0.035), 0.5)),
        ("Nl_Cream", C, mat("nl_cream", (0.95, 0.80, 0.50), 0.5)),
        ("Nl_Black", K, mat("nl_black", (0.012, 0.010, 0.010), 0.3)),
        ("Nl_White", W, mat("nl_white", (0.95, 0.95, 0.92), 0.3)),
        ("Nl_Pink", P, mat("nl_pink", (0.90, 0.32, 0.30), 0.5)),
        ("Nl_Red", R, mat("nl_mouth", (0.45, 0.04, 0.04), 0.45)),
    ]
    objs = []
    for name, bm, m in parts:
        o = T.new_mesh_obj(name, bm, m, col)
        for p in o.data.polygons:
            p.use_smooth = True
        objs.append(o)
    export(objs, "nailong.glb")


build_temple()
build_nailong()
