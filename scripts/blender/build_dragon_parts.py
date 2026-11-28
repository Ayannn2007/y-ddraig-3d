import json
import math
import os
import sys

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
SPEC_PATH = os.path.join(SCRIPT_DIR, "socket_spec.json")
OUT_DIR = os.path.join(PROJECT_ROOT, "public", "models")


def tj(tx, ty, tz):
    """Convert Three.js (X left, Y up, Z forward) to Blender coords for export_yup=True."""
    return Vector((tx, -tz, ty))


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_object(name, bm):
    uv_layer = bm.loops.layers.uv.verify()
    bm.normal_update()
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if ax >= ay and ax >= az:
                u, v = co.y * 4.0, co.z * 4.0
            elif ay >= ax and ay >= az:
                u, v = co.x * 4.0, co.z * 4.0
            else:
                u, v = co.x * 4.0, co.y * 4.0
            loop[uv_layer].uv = (u, v)

    mesh = bpy.data.meshes.new(name + "_mesh")
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def add_lofted_tube(bm, points, radii, radial_segs=10, twist_fn=None, cap_start=True, end_apex=None):
    """Build a pure bmesh lofted/twisted tube along Blender points."""
    rings = []
    n = len(points)
    prev_n = None

    for i in range(n):
        p = points[i]
        if i == 0:
            tan = (points[1] - points[0]).normalized()
        elif i == n - 1:
            tan = (points[-1] - points[-2]).normalized()
        else:
            tan = (points[i + 1] - points[i - 1]).normalized()

        if tan.length < 1e-6:
            tan = Vector((0, 0, 1))

        if prev_n is None:
            ref = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((1, 0, 0))
            norm = ref.cross(tan).normalized()
        else:
            norm = (prev_n - tan * prev_n.dot(tan))
            if norm.length < 1e-6:
                ref = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((1, 0, 0))
                norm = ref.cross(tan).normalized()
            else:
                norm.normalize()
        prev_n = norm
        binorm = tan.cross(norm).normalized()

        t = i / max(1, n - 1)
        r_base = radii[i]
        ring = []
        for s in range(radial_segs):
            ang = (s / radial_segs) * math.tau
            r = r_base
            if twist_fn is not None:
                r *= twist_fn(ang, t)
            vpos = p + norm * (math.cos(ang) * r) + binorm * (math.sin(ang) * r)
            ring.append(bm.verts.new(vpos))
        rings.append(ring)

    for i in range(n - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    if cap_start and rings:
        c0 = bm.verts.new(points[0])
        r0 = rings[0]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new((c0, r0[sn], r0[s]))

    if end_apex is not None and rings:
        tip = bm.verts.new(end_apex)
        rl = rings[-1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new((rl[s], rl[sn], tip))


def add_beveled_plate(bm, center, size_xyz, rot_euler=(0, 0, 0), camber=0.008):
    """Build a sculpted chamfered armor plate centered at `center` (Blender space)."""
    hx, hy, hz = size_xyz[0] * 0.5, size_xyz[1] * 0.5, size_xyz[2] * 0.5
    rot = Euler(rot_euler, "XYZ").to_matrix()

    profile_layers = [
        (-hz, 0.72, 0.0),
        (-hz * 0.45, 1.0, camber * 0.6),
        (hz * 0.45, 0.94, camber),
        (hz, 0.68, camber * 0.4),
    ]
    rings = []
    for z_off, sc, arch in profile_layers:
        pts_local = [
            Vector((-hx * sc, -hy * sc, z_off)),
            Vector((0.0, -hy * 1.18 * sc, z_off - arch * 0.3)),
            Vector((hx * sc, -hy * sc, z_off)),
            Vector((hx * 0.86 * sc, hy * sc, z_off + arch * 0.5)),
            Vector((0.0, hy * 1.12 * sc, z_off + arch)),
            Vector((-hx * 0.86 * sc, hy * sc, z_off + arch * 0.5)),
        ]
        ring = [bm.verts.new(center + (rot @ p)) for p in pts_local]
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(len(r0)):
            sn = (s + 1) % len(r0)
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    bm.faces.new(reversed(rings[0]))
    bm.faces.new(rings[-1])


def apply_modifiers(obj, subdiv=1, disp_strength=0.003, tex_scale=0.08, bevel_width=0.002, tex_type="MUSGRAVE"):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    if bevel_width > 0:
        bev = obj.modifiers.new("Bevel", "BEVEL")
        bev.width = bevel_width
        bev.segments = 1
        bev.limit_method = "ANGLE"
        bev.angle_limit = math.radians(32)

    if subdiv > 0:
        sub = obj.modifiers.new("Subsurf", "SUBSURF")
        sub.levels = subdiv
        sub.render_levels = subdiv

    if disp_strength > 0:
        tex = bpy.data.textures.new(obj.name + "_dispTex", type=tex_type)
        tex.noise_scale = tex_scale
        disp = obj.modifiers.new("Displace", "DISPLACE")
        disp.texture = tex
        disp.strength = disp_strength
        disp.mid_level = 0.5

    wn = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
    wn.keep_sharp = True

    for mod in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)

    obj.select_set(False)


def tri_count(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    count = len(bm.faces)
    bm.free()
    return count


def export_glb(objs, out_path, use_draco=True):
    bpy.ops.object.select_all(action="DESELECT")
    total_tris = 0
    for obj in objs:
        obj.select_set(True)
        total_tris += tri_count(obj)
    bpy.context.view_layer.objects.active = objs[0]

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_draco_mesh_compression_enable=use_draco,
        export_draco_mesh_compression_level=6,
    )
    return total_tris


def build_skull_horns_crest(spec):
    clear_scene()
    bm = bmesh.new()
    horn_sock = spec["sockets"]["skull"]["hornSockets"]
    brow_sock = spec["sockets"]["skull"]["browCrestSockets"]

    # Primary gnarled swept-back horns + secondary brow horns
    for side in (-1.0, 1.0):
        hx, hy, hz = horn_sock["left"]
        hx *= side
        pts = []
        radii = []
        steps = 12
        for i in range(steps):
            t = i / (steps - 1)
            tx = hx + side * (0.045 * math.sin(t * math.pi * 0.85) + 0.025 * t)
            ty = hy + 0.19 * math.pow(t, 0.82) - 0.045 * t * t
            tz = hz - 0.44 * math.pow(t, 1.08)
            pts.append(tj(tx, ty, tz))
            radii.append(max(0.002, 0.041 * math.pow(1.0 - t, 0.72)))
        tip = tj(hx + side * 0.032, hy + 0.165, hz - 0.485)
        add_lofted_tube(
            bm, pts, radii, radial_segs=10,
            twist_fn=lambda a, t: 1.0 + 0.18 * (1.0 - 0.4 * t) * math.sin(a * 5.0 + t * 14.0),
            end_apex=tip,
        )

        # Secondary brow/cheek horn
        bx, by, bz = brow_sock["left"]
        bx *= side
        s_pts = [
            tj(bx, by, bz - 0.04),
            tj(bx + side * 0.025, by + 0.035, bz - 0.1),
            tj(bx + side * 0.042, by + 0.055, bz - 0.18),
            tj(bx + side * 0.035, by + 0.062, bz - 0.25),
        ]
        add_lofted_tube(
            bm, s_pts, [0.022, 0.017, 0.011, 0.005], radial_segs=8,
            twist_fn=lambda a, t: 1.0 + 0.14 * math.sin(a * 4.0 + t * 8.0),
            end_apex=tj(bx + side * 0.03, by + 0.065, bz - 0.295),
        )

        # Jagged armored brow crest flange
        add_beveled_plate(bm, tj(bx, by + 0.01, bz), (0.046, 0.11, 0.022), rot_euler=(0.18, -side * 0.34, -side * 0.22), camber=0.009)

    # Razor nasal ridge spikes
    for i in range(4):
        z = 0.08 + i * 0.068
        y = 0.095 - i * 0.011
        h = 0.034 - i * 0.004
        pts = [tj(0, y, z), tj(0, y + h * 0.5, z - 0.014), tj(0, y + h, z - 0.028)]
        add_lofted_tube(bm, pts, [0.013, 0.008, 0.003], radial_segs=6, end_apex=tj(0, y + h * 1.25, z - 0.038))

    obj = make_object("skull_horns_crest", bm)
    apply_modifiers(obj, subdiv=1, disp_strength=0.0035, tex_scale=0.045, bevel_width=0.0)
    tris = export_glb([obj], os.path.join(OUT_DIR, "skull_horns_crest.glb"))
    return tris


def build_jaw_attachments(spec):
    # Export separate upper_jaw_fangs.glb and lower_jaw_spikes.glb so jaw hinge opens cleanly
    clear_scene()
    bm_up = bmesh.new()
    upper_coords = [
        (0.019, 0.345, 0.046, 0.0082),
        (0.032, 0.305, 0.052, 0.0092),
        (0.043, 0.258, 0.036, 0.0068),
        (0.052, 0.21, 0.033, 0.0062),
        (0.06, 0.162, 0.03, 0.0056),
        (0.067, 0.115, 0.026, 0.005),
    ]
    for side in (-1.0, 1.0):
        for fx, fz, flen, frad in upper_coords:
            pts = [
                tj(side * fx, -0.004, fz),
                tj(side * fx * 0.96, -0.004 - flen * 0.45, fz - 0.005),
                tj(side * fx * 0.9, -0.004 - flen * 0.85, fz - 0.011),
            ]
            add_lofted_tube(
                bm_up, pts, [frad, frad * 0.62, frad * 0.25], radial_segs=6,
                twist_fn=lambda a, t: 1.0 + 0.12 * math.cos(a * 4.0),
                end_apex=tj(side * fx * 0.85, -0.004 - flen, fz - 0.015),
            )
    obj_up = make_object("upper_jaw_fangs", bm_up)
    apply_modifiers(obj_up, subdiv=1, disp_strength=0.001, tex_scale=0.03, bevel_width=0.0)
    tris_up = export_glb([obj_up], os.path.join(OUT_DIR, "upper_jaw_fangs.glb"))

    clear_scene()
    bm_lo = bmesh.new()
    lower_coords = [
        (0.017, 0.34, 0.042, 0.0074),
        (0.03, 0.3, 0.045, 0.008),
        (0.04, 0.252, 0.032, 0.006),
        (0.048, 0.205, 0.029, 0.0055),
        (0.056, 0.158, 0.026, 0.005),
        (0.063, 0.112, 0.024, 0.0045),
    ]
    for side in (-1.0, 1.0):
        for fx, fz, flen, frad in lower_coords:
            pts = [
                tj(side * fx, 0.008, fz),
                tj(side * fx * 0.96, 0.008 + flen * 0.45, fz - 0.004),
                tj(side * fx * 0.9, 0.008 + flen * 0.85, fz - 0.009),
            ]
            add_lofted_tube(
                bm_lo, pts, [frad, frad * 0.6, frad * 0.24], radial_segs=6,
                twist_fn=lambda a, t: 1.0 + 0.12 * math.cos(a * 4.0),
                end_apex=tj(side * fx * 0.86, 0.008 + flen, fz - 0.013),
            )
        # Jagged chin keel spikes
        for k, (kz, kh) in enumerate([(0.26, 0.068), (0.18, 0.055), (0.1, 0.044)]):
            cx = side * (0.024 + k * 0.012)
            pts = [tj(cx, -0.028, kz), tj(cx * 1.08, -0.028 - kh * 0.5, kz - 0.02), tj(cx * 1.15, -0.028 - kh, kz - 0.045)]
            add_lofted_tube(bm_lo, pts, [0.013, 0.008, 0.003], radial_segs=6, end_apex=tj(cx * 1.2, -0.028 - kh * 1.2, kz - 0.062))

    obj_lo = make_object("lower_jaw_spikes", bm_lo)
    apply_modifiers(obj_lo, subdiv=1, disp_strength=0.0012, tex_scale=0.03, bevel_width=0.0)
    tris_lo = export_glb([obj_lo], os.path.join(OUT_DIR, "lower_jaw_spikes.glb"))
    return tris_up + tris_lo


def build_spine_ridge_plates():
    clear_scene()
    bm = bmesh.new()
    # Modular dorsal saddle + swept razor spine blade centered at (0,0,0) for InstancedMesh
    add_beveled_plate(bm, tj(0.0, 0.004, 0.0), (0.048, 0.078, 0.016), rot_euler=(0.08, 0, 0), camber=0.008)
    pts = [
        tj(0.0, 0.005, 0.01),
        tj(0.0, 0.062, -0.022),
        tj(0.0, 0.112, -0.058),
    ]
    add_lofted_tube(
        bm, pts, [0.02, 0.013, 0.005], radial_segs=8,
        twist_fn=lambda a, t: 1.0 - 0.35 * abs(math.cos(a)),
        end_apex=tj(0.0, 0.145, -0.086),
    )
    obj = make_object("spine_ridge_plates", bm)
    apply_modifiers(obj, subdiv=1, disp_strength=0.0018, tex_scale=0.035, bevel_width=0.0)
    return export_glb([obj], os.path.join(OUT_DIR, "spine_ridge_plates.glb"))


def build_shoulder_pauldron():
    clear_scene()
    bm = bmesh.new()
    # Layered battle-scarred armored pauldron plates + twin outward shoulder spurs (left side +X, mirror for right)
    add_beveled_plate(bm, tj(0.0, 0.02, 0.0), (0.16, 0.24, 0.032), rot_euler=(0.14, 0.0, -0.35), camber=0.024)
    add_beveled_plate(bm, tj(0.035, -0.03, -0.015), (0.14, 0.2, 0.026), rot_euler=(0.1, 0.0, -0.58), camber=0.018)
    for idx, (ox, oy, oz, ln) in enumerate([(0.025, 0.05, 0.02, 0.13), (0.045, 0.035, -0.045, 0.11)]):
        pts = [tj(ox, oy, oz), tj(ox + 0.045, oy + ln * 0.55, oz - 0.03), tj(ox + 0.072, oy + ln, oz - 0.065)]
        add_lofted_tube(bm, pts, [0.022, 0.013, 0.004], radial_segs=8, end_apex=tj(ox + 0.085, oy + ln * 1.18, oz - 0.085))
    obj = make_object("shoulder_pauldron", bm)
    apply_modifiers(obj, subdiv=1, disp_strength=0.003, tex_scale=0.05, bevel_width=0.0)
    return export_glb([obj], os.path.join(OUT_DIR, "shoulder_pauldron.glb"))


def build_wing_wrist_spur():
    clear_scene()
    bm = bmesh.new()
    # Hooked wrist talon spur + armored gauntlet guard centered at wrist (0,0,0), left +X
    add_beveled_plate(bm, tj(0.0, 0.01, 0.018), (0.072, 0.065, 0.022), rot_euler=(0.2, 0, -0.15), camber=0.012)
    pts = [
        tj(0.015, 0.015, 0.022),
        tj(0.038, 0.058, 0.048),
        tj(0.045, 0.095, 0.032),
    ]
    add_lofted_tube(
        bm, pts, [0.018, 0.011, 0.004], radial_segs=8,
        twist_fn=lambda a, t: 1.0 + 0.14 * math.sin(a * 4.0 + t * 6.0),
        end_apex=tj(0.042, 0.118, 0.008),
    )
    obj = make_object("wing_wrist_spur", bm)
    apply_modifiers(obj, subdiv=1, disp_strength=0.002, tex_scale=0.04, bevel_width=0.0)
    return export_glb([obj], os.path.join(OUT_DIR, "wing_wrist_spur.glb"))


def build_tail_spade_fluke():
    clear_scene()
    bm = bmesh.new()
    # Jagged barbed tail spear/fluke centered at collar (0,0,0), extending -Z
    add_beveled_plate(bm, tj(0.0, 0.0, -0.14), (0.19, 0.22, 0.022), rot_euler=(0.0, 0.0, 0.0), camber=0.016)
    pts = [tj(0.0, 0.0, -0.02), tj(0.0, 0.008, -0.16), tj(0.0, 0.004, -0.29)]
    add_lofted_tube(bm, pts, [0.032, 0.022, 0.008], radial_segs=8, end_apex=tj(0.0, 0.0, -0.39))
    for side in (-1.0, 1.0):
        b_pts = [tj(side * 0.06, 0.0, -0.09), tj(side * 0.115, 0.006, -0.13), tj(side * 0.145, 0.004, -0.175)]
        add_lofted_tube(bm, b_pts, [0.017, 0.01, 0.003], radial_segs=6, end_apex=tj(side * 0.165, 0.0, -0.21))
    obj = make_object("tail_spade_fluke", bm)
    apply_modifiers(obj, subdiv=1, disp_strength=0.0025, tex_scale=0.045, bevel_width=0.0)
    return export_glb([obj], os.path.join(OUT_DIR, "tail_spade_fluke.glb"))


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(SPEC_PATH, "r", encoding="utf-8") as f:
        spec = json.load(f)

    counts = {}
    counts["skull_horns_crest.glb"] = build_skull_horns_crest(spec)
    counts["jaw_fangs_combined"] = build_jaw_attachments(spec)
    counts["spine_ridge_plates.glb"] = build_spine_ridge_plates()
    counts["shoulder_pauldron.glb"] = build_shoulder_pauldron()
    counts["wing_wrist_spur.glb"] = build_wing_wrist_spur()
    counts["tail_spade_fluke.glb"] = build_tail_spade_fluke()

    total = sum(counts.values())
    budget = spec["budget"]["maxTotalBlenderTriangles"]
    print("BLENDER_BUILD_COUNTS:", json.dumps(counts), "TOTAL:", total, "BUDGET:", budget)
    if total > budget:
        print(f"ERROR: Total Blender triangle count {total} exceeds budget {budget}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
