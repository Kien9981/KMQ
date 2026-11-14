"""Cổng kiểm "Lint mesh/UV" cho asset midpoly vẽ tay.

Chạy:
  blender -b <file.blend> --python mesh_lint.py -- <profile.json> [report.json]

Bản cuối = mesh đang hiện, tên không kết thúc _high/_low.
In ra dòng "KMQ_LINT{json}" và thoát mã 1 nếu có lỗi (error).
"""
import bpy, bmesh, json, math, re, sys

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if not argv:
    print("Thiếu đường dẫn profile"); sys.exit(2)
P = json.load(open(argv[0], encoding="utf-8"))
out_path = argv[1] if len(argv) > 1 else None

issues = []
def add(level, obj, code, msg):
    issues.append(dict(level=level, object=obj, code=code, message=msg))

tex = P.get("texture_size", 1024)
td_min, td_max = P["texel_density"]["min"], P["texel_density"]["max"]
allowed = set(P.get("allowed_materials", []))
forbidden = [re.compile(p) for p in P.get("forbidden_material_patterns", [])]
tol = P.get("uv_bounds_tolerance", 0.001)

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
finals = [o for o in meshes if o.visible_get() and not re.search(r"_(high|low)$", o.name)]
stats, total = [], 0

for o in finals:
    me = o.data
    bm = bmesh.new(); bm.from_mesh(me); bm.transform(o.matrix_world)
    tris = sum(len(f.verts) - 2 for f in bm.faces)
    ngons = sum(1 for f in bm.faces if len(f.verts) > 4)
    open_e = sum(1 for e in bm.edges if not e.is_manifold)
    total += tris
    td = None
    lay = bm.loops.layers.uv.active
    if lay is None:
        add("error", o.name, "no_uv", "Không có UV")
    else:
        a3 = au = 0.0; oob = 0
        for f in bm.faces:
            a3 += f.calc_area()
            uv = [l[lay].uv for l in f.loops]
            au += abs(sum(uv[i].x * uv[(i+1) % len(uv)].y - uv[(i+1) % len(uv)].x * uv[i].y for i in range(len(uv)))) / 2
            if any(u.x < -tol or u.x > 1+tol or u.y < -tol or u.y > 1+tol for u in uv):
                oob += 1
        td_mats = P["texel_density"].get("materials")
        check_td = not td_mats or any(m.name in td_mats for m in me.materials if m)
        if a3 > 0 and au > 0:
            td = math.sqrt(au / a3) * tex
            if not check_td:
                pass
            elif td < td_min:
                add("error", o.name, "td_low", f"Texel density {td:.0f} px/m < {td_min}")
            elif td > td_max:
                add("error", o.name, "td_high", f"Texel density {td:.0f} px/m > {td_max}")
        else:
            add("error", o.name, "uv_zero", "UV có diện tích 0")
        if oob:
            add("error", o.name, "uv_out_of_bounds", f"{oob} mặt có UV ra ngoài ô 0–1")
    if tris > P["max_object_tris"]:
        add("error", o.name, "object_tris", f"{tris} tam giác > {P['max_object_tris']}")
    if ngons:
        add(P.get("ngon", "warn"), o.name, "ngon", f"{ngons} n-gon")
    if open_e and not P.get("allow_open_edges", True):
        add("error", o.name, "open_edges", f"{open_e} cạnh hở")
    s = o.matrix_world.to_scale()
    if any(abs(abs(c) - 1) > 1e-3 for c in s):
        add("warn", o.name, "unapplied_scale", f"Scale chưa apply {tuple(round(c,3) for c in s)}")
    if any(c < 0 for c in s):
        add("error", o.name, "negative_scale", "Scale âm (normal sẽ lật)")
    mats = [m.name for m in me.materials if m]
    if not mats:
        add("error", o.name, "no_material", "Không có material")
    for m in mats:
        if any(p.search(m) for p in forbidden) and m not in allowed:
            add("error", o.name, "temp_material", f"Material tạm '{m}'")
        elif allowed and m not in allowed:
            add("warn", o.name, "unknown_material", f"Material '{m}' chưa có trong danh sách duyệt")
    stats.append(dict(object=o.name, tris=tris, ngons=ngons, open_edges=open_e,
                      texel_density=round(td, 1) if td else None, materials=mats))
    bm.free()

if total > P["max_total_tris"]:
    add("error", None, "total_tris", f"Tổng {total} tam giác > {P['max_total_tris']}")
if not finals:
    add("error", None, "no_final", "Không có mesh bản cuối nào đang hiện")

if P.get("require_high_low_pairs"):
    names = {o.name for o in meshes}
    for n in names:
        m = re.match(r"(.+)_(high|low)$", n)
        if m:
            other = f"{m.group(1)}_{'low' if m.group(2) == 'high' else 'high'}"
            if other not in names:
                add("warn", n, "pair_missing", f"Thiếu cặp '{other}' để bake")

errors = sum(1 for i in issues if i["level"] == "error")
report = dict(gate="mesh_lint", profile=P["name"], file=bpy.data.filepath,
              passed=errors == 0, errors=errors,
              warnings=sum(1 for i in issues if i["level"] == "warn"),
              total_tris=total, objects=stats, issues=issues)
if out_path:
    json.dump(report, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("KMQ_LINT" + json.dumps(report, ensure_ascii=False))
sys.exit(0 if errors == 0 else 1)
