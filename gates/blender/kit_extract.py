"""Tách thư viện chi tiết (kit) từ một asset đã hoàn thành.

Chạy:
  blender -b <asset.blend> --python kit_extract.py -- <mapping.json> <out_dir>

- Lấy các mesh *_low, tách thành khối rời, gộp khối trùng hình (cùng số đỉnh/mặt/diện tích).
- Mỗi khối duy nhất thành 1 object, origin đặt ở đáy-giữa, đánh dấu Asset (dùng được trong Asset Browser).
- Ghi <out_dir>/<kit>.blend, <out_dir>/thumbs/<ten>.png, <out_dir>/<kit>.json.
"""
import bpy, bmesh, json, math, os, sys
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
M = json.load(open(argv[0], encoding="utf-8"))
out = argv[1]
os.makedirs(os.path.join(out, "thumbs"), exist_ok=True)
kit = M["kit"]

# 1. Tách khối rời, gộp trùng
groups = {}
for o in [o for o in bpy.data.objects if o.type == "MESH" and o.name.endswith("_low")]:
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
    uv = bm.loops.layers.uv.active
    done = set()
    for f0 in bm.faces:
        if f0.index in done:
            continue
        st, fs = [f0], []
        while st:
            f = st.pop()
            if f.index in done:
                continue
            done.add(f.index); fs.append(f)
            for e in f.edges:
                st += [g for g in e.link_faces if g.index not in done]
        vs = {v for f in fs for v in f.verts}
        sig = (len(vs), len(fs), round(sum(f.calc_area() for f in fs), 2))
        if sig in groups:
            groups[sig]["count"] += 1
            continue
        nb = bmesh.new(); nuv = nb.loops.layers.uv.new("UVMap"); m = {}
        for v in vs:
            m[v] = nb.verts.new(v.co)
        for f in fs:
            try:
                nf = nb.faces.new([m[v] for v in f.verts])
                if uv:
                    for a, b in zip(nf.loops, f.loops):
                        a[nuv].uv = b[uv].uv
            except ValueError:
                pass
        me = bpy.data.meshes.new("part"); nb.to_mesh(me); nb.free()
        groups[sig] = dict(mesh=me, count=1, src=o.name)
    bm.free()

items = list(groups.values())
parts_map = M["parts"]
if len(items) != len(parts_map):
    print(f"CẢNH BÁO: tìm thấy {len(items)} khối, mapping có {len(parts_map)}")

# 2. Scene sạch chứa thư viện
lib = bpy.data.scenes.new(f"kit_{kit}")
cats = {}
manifest = []
for i, g in enumerate(items):
    cat, name = parts_map.get(str(i), ["chua_phan_loai", f"part_{i:02d}"])
    me = g["mesh"]
    co = [v.co.copy() for v in me.vertices]
    mn = Vector([min(c[k] for c in co) for k in range(3)])
    mx = Vector([max(c[k] for c in co) for k in range(3)])
    pivot = Vector(((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, mn.z))
    for v in me.vertices:
        v.co -= pivot
    full = f"{kit}_{cat}_{name}"
    me.name = full
    ob = bpy.data.objects.new(full, me)
    if cat not in cats:
        c = bpy.data.collections.new(cat); lib.collection.children.link(c); cats[cat] = c
    cats[cat].objects.link(ob)
    ob["kmq_kit"] = kit; ob["kmq_category"] = cat
    ob["kmq_source"] = M["source"]; ob["kmq_uses"] = g["count"]
    ob.asset_mark()
    ob.asset_data.tags.new(cat); ob.asset_data.tags.new(kit)
    ob.asset_data.description = f"Từ {g['src']} ({M['source']}), dùng {g['count']} lần"
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    manifest.append(dict(name=full, category=cat, uses=g["count"], tris=tris,
                         dims=[round(d, 3) for d in (mx - mn)], source_object=g["src"],
                         thumb=f"thumbs/{full}.png"))

# 3. Ảnh thumbnail từng chi tiết
th = bpy.data.scenes.new("thumb")
th.render.engine = "BLENDER_WORKBENCH"
th.render.resolution_x = th.render.resolution_y = 256
th.render.film_transparent = True
th.display.shading.light = "STUDIO"; th.display.shading.show_cavity = True
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); cam.data.type = "ORTHO"
th.collection.objects.link(cam); th.camera = cam
for item in manifest:
    ob = bpy.data.objects[item["name"]]
    th.collection.objects.link(ob)
    d = max(item["dims"]) or 1
    h = item["dims"][2] / 2
    cam.data.ortho_scale = d * 1.4
    direc = Vector((1, -1.2, 0.8)).normalized()
    cam.location = Vector((0, 0, h)) + direc * d * 4
    cam.rotation_euler = (-direc).to_track_quat("-Z", "Y").to_euler()
    th.render.filepath = os.path.join(out, "thumbs", item["name"] + ".png")
    bpy.ops.render.render(write_still=True, scene=th.name)
    th.collection.objects.unlink(ob)

# 4. Ghi file: chỉ giữ scene thư viện
for s in list(bpy.data.scenes):
    if s != lib:
        bpy.data.scenes.remove(s)
blend_path = os.path.join(out, f"{kit}.blend")
bpy.data.libraries.write(blend_path, {lib}, fake_user=True, compress=True)
json.dump(dict(kit=kit, source=M["source"], blend=f"{kit}.blend", parts=manifest),
          open(os.path.join(out, f"{kit}.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print(f"KMQ_KIT {len(manifest)} chi tiết -> {blend_path}")
