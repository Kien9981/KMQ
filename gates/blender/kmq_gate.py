"""Chạy một hàm cổng kiểm Python trong Blender nền và báo kết quả cho KMQ.

Dùng (trong ô "Lệnh" của hộp cổng kiểm):
  {blender} -b {file} --python {kmq}/blender/kmq_gate.py -- <script.py> <hàm> ['{"tham_so": 1}']

- <script.py>: file có hàm cổng (vd library/xelan_stp_spec/xelan_gate.py). Đường dẫn tương đối tính từ gốc project.
- <hàm>: tên hàm trả về dict. Qua khi dict có passed/ok/pass = True, hoặc gate/status = "PASS".
- Tham số: JSON (tuỳ chọn), truyền vào hàm dạng keyword. Chuỗi "{scene}" được thay bằng tên scene đang mở, "{obj:ten}" bằng object tên đó.
In ra một dòng KMQ_GATE{json} và thoát mã 0 (qua) / 1 (trượt) / 2 (lỗi chạy).
"""
import json, os, sys, traceback

import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def report(passed, summary, detail=None, code=None):
    print("KMQ_GATE" + json.dumps(dict(passed=passed, summary=summary, detail=detail), ensure_ascii=False, default=str))
    sys.stdout.flush()
    os._exit(code if code is not None else (0 if passed else 1))


if len(argv) < 2:
    report(False, "Thiếu tham số: <script.py> <hàm> [json]", code=2)

script, func = argv[0], argv[1]
try:
    kwargs = json.loads(argv[2]) if len(argv) > 2 and argv[2].strip() else {}
except Exception as e:
    report(False, f"Tham số JSON hỏng: {e}", code=2)

scene = bpy.context.scene.name if bpy.context.scene else ""
def _arg(v):
    if v == "{scene}":
        return scene
    if isinstance(v, str) and v.startswith("{obj:") and v.endswith("}"):
        # Hàm cần object: "{obj:gun}" lấy object tên gun (hoặc tên bắt đầu bằng gun).
        n = v[5:-1]
        o = bpy.data.objects.get(n) or next((o for o in bpy.context.scene.objects if o.name.startswith(n) and o.type == "MESH"), None)
        if o is None:
            report(False, f"Không thấy object {n}", code=2)
        return o
    return v


kwargs = {k: _arg(v) for k, v in kwargs.items()}
kwargs.setdefault("verbose", True)

path = script if os.path.isabs(script) else os.path.join(os.getcwd(), script)
ns = {"__file__": path, "__name__": "kmq_gate_script"}
try:
    sys.path.insert(0, os.path.dirname(path))
    exec(compile(open(path, encoding="utf-8").read(), path, "exec"), ns)
    fn = ns[func]
    try:
        res = fn(**kwargs)
    except TypeError:
        # Hàm không nhận verbose.
        kwargs.pop("verbose", None)
        res = fn(**kwargs)
except Exception:
    report(False, f"Lỗi khi chạy {func}: " + traceback.format_exc().strip().splitlines()[-1], traceback.format_exc()[-1500:], code=2)


def verdict(r):
    if isinstance(r, bool):
        return r
    if isinstance(r, dict):
        for k in ("passed", "ok", "pass"):
            if isinstance(r.get(k), bool):
                return r[k]
        for k in ("gate", "status", "result"):
            v = r.get(k)
            if isinstance(v, str) and v.upper() in ("PASS", "FAIL", "OK"):
                return v.upper() in ("PASS", "OK")
    return None


ok = verdict(res)
if ok is None:
    report(False, f"{func} không trả passed/ok/gate=PASS nên không biết qua hay trượt", res, code=2)

brief = {}
if isinstance(res, dict):
    brief = {k: v for k, v in res.items() if isinstance(v, (int, float, str, bool)) and k not in ("gate", "status")}
fails = []
if isinstance(res, dict) and isinstance(res.get("rows"), list):
    fails = [f"{r.get('check')}: {r.get('got')} (chuẩn {r.get('want')})" for r in res["rows"] if isinstance(r, dict) and r.get("status") == "FAIL" and r.get("level", "must") == "must"]
summary = f"{func}: {'PASS' if ok else 'FAIL'}"
if brief:
    summary += " · " + ", ".join(f"{k}={v}" for k, v in list(brief.items())[:6])
if fails:
    summary += " · trượt: " + "; ".join(fails[:5])
report(ok, summary, res)
