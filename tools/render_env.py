"""
Bakes a dark studio HDRI (warm key softbox, cool rim strip, warm desk bounce) with Cycles.
  Blender -b --python render_env.py -- <out.hdr>
"""
import math
import os
import sys

import bpy
from mathutils import Vector

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGV[0] if ARGV else "public/env/studio.hdr")
os.makedirs(os.path.dirname(OUT), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = 48
sc.cycles.use_denoising = False
sc.render.resolution_x, sc.render.resolution_y = 1024, 512
sc.render.image_settings.file_format = "HDR"
sc.render.image_settings.color_depth = "32"
sc.render.filepath = OUT

w = bpy.data.worlds.new("w")
sc.world = w
w.use_nodes = True
w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.006, 0.006, 0.008, 1)
w.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0


def diffuse(color):
    m = bpy.data.materials.new("d")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = 0.8
    return m


def emitter(name, size, loc, color, strength):
    bpy.ops.mesh.primitive_plane_add(size=1)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size[0], size[1], 1)
    o.location = loc
    d = Vector((0, 0, 0.25)) - Vector(loc)
    o.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*color, 1)
    em.inputs["Strength"].default_value = strength
    nt.links.new(em.outputs[0], out.inputs[0])
    o.data.materials.append(m)


# desk
bpy.ops.mesh.primitive_plane_add(size=30)
floor = bpy.context.active_object
floor.data.materials.append(diffuse((0.10, 0.065, 0.04)))

# warm key softbox: upper-front-left (+X is three.js +X, -Y is three.js +Z)
emitter("key", (2.2, 1.6), (2.4, -3.1, 2.7), (1.0, 0.80, 0.58), 14)
# cool rim strip: back right
emitter("rim", (0.7, 2.6), (-3.2, 3.0, 2.2), (0.68, 0.80, 1.0), 9)
# large dim top fill
emitter("top", (6, 6), (0, 0.5, 6.5), (0.9, 0.92, 1.0), 0.35)
# small warm practical lamp, back-left (bokeh-ish source in reflections)
emitter("lamp", (0.5, 0.5), (3.6, 4.2, 1.2), (1.0, 0.62, 0.28), 30)

cam_data = bpy.data.cameras.new("c")
cam_data.type = "PANO"
try:
    cam_data.panorama_type = "EQUIRECTANGULAR"
except Exception:
    cam_data.cycles.panorama_type = "EQUIRECTANGULAR"
cam = bpy.data.objects.new("c", cam_data)
sc.collection.objects.link(cam)
cam.location = (0, 0, 0.25)
cam.rotation_euler = (math.radians(90), 0, 0)
sc.camera = cam

bpy.ops.render.render(write_still=True)
print("[env]", OUT, os.path.getsize(OUT) // 1024, "KB")
