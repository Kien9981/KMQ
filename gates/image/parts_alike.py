"""🚦 Các chi tiết lặp trong MỘT ảnh có giống nhau không (vd 4 sừng mái, 4 bánh xe).

Chạy bằng Python của Blender (có numpy, đọc ảnh bằng bpy, không cần PIL):
  {blender} -b --python {kmq}/image/parts_alike.py -- {file} '<json>'

json:
  boxes  : [[x0, y0, x1, y1], ...]  vùng từng chi tiết, toạ độ pixel, gốc TRÊN-TRÁI (bắt buộc, >= 2)
  pairs  : [[i, j], ...]            cặp cần so (mặc định: mọi cặp). Ảnh perspective: chỉ so các cặp cùng hướng nhìn.
  thr    : 0.7                      điểm tối thiểu của cặp kém nhất để QUA (0..1)
  mirror : true                     cho phép lật ngang (chi tiết đối xứng trái/phải)
  size   : 96                       cạnh ô chuẩn hoá khi so

Điểm một cặp = trung bình (IoU bóng chi tiết, tương quan độ sáng trong bóng), sau khi cắt sát bóng và co về cùng cỡ,
nên chỉ so DÁNG, không phụ thuộc vị trí/kích thước trong ảnh. Nền: alpha nếu có, không thì màu 4 góc của từng vùng.
In một dòng KMQ_GATE{json}; thoát 0 = qua, 1 = trượt, 2 = lỗi chạy.
"""
import json
import os
import sys


def report(passed, summary, detail=None, code=None):
    print("KMQ_GATE" + json.dumps(dict(passed=passed, summary=summary, detail=detail), ensure_ascii=False))
    sys.stdout.flush()
    os._exit(code if code is not None else (0 if passed else 1))


try:
    import bpy
    import numpy as np

    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if not argv:
        report(False, "Thiếu đường dẫn ảnh", code=2)
    path = argv[0]
    cfg = json.loads(argv[1]) if len(argv) > 1 and argv[1].strip() else {}
    boxes = cfg.get("boxes") or []
    if len(boxes) < 2:
        report(False, "Cần ít nhất 2 vùng trong 'boxes'", code=2)
    thr = float(cfg.get("thr", 0.7))
    mirror = bool(cfg.get("mirror", True))
    size = int(cfg.get("size", 96))
    pairs = cfg.get("pairs") or [[i, j] for i in range(len(boxes)) for j in range(i + 1, len(boxes))]

    img = bpy.data.images.load(os.path.abspath(path))
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    px = buf.reshape(h, w, 4)[::-1]  # Blender lưu từ dưới lên: lật về gốc trên-trái

    def resize(a, n):
        ys = (np.linspace(0, a.shape[0] - 1, n)).round().astype(int)
        xs = (np.linspace(0, a.shape[1] - 1, n)).round().astype(int)
        return a[ys][:, xs]

    def part(b):
        x0, y0, x1, y1 = [int(round(v)) for v in b]
        x0, x1 = max(0, min(x0, x1)), min(w, max(x0, x1))
        y0, y1 = max(0, min(y0, y1)), min(h, max(y0, y1))
        if x1 - x0 < 4 or y1 - y0 < 4:
            raise ValueError(f"Vùng quá nhỏ hoặc ngoài ảnh: {b}")
        c = px[y0:y1, x0:x1]
        rgb, a = c[..., :3], c[..., 3]
        if a.min() < 0.98:
            m = a > 0.5
        else:
            corners = np.stack([rgb[0, 0], rgb[0, -1], rgb[-1, 0], rgb[-1, -1]])
            bg = np.median(corners, axis=0)
            m = np.linalg.norm(rgb - bg, axis=-1) > 0.12
        if m.sum() < 16:
            raise ValueError(f"Không tách được chi tiết khỏi nền trong vùng {b}")
        ys, xs = np.nonzero(m)
        sl = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
        lum = rgb[sl] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        return resize(m[sl].astype(np.float32), size) > 0.5, resize(lum, size)

    def score(p, q):
        (ma, la), (mb, lb) = p, q
        u = ma | mb
        iou = float((ma & mb).sum() / max(1, u.sum()))
        x, y = la[u], lb[u]
        corr = float(np.corrcoef(x, y)[0, 1]) if x.std() > 1e-4 and y.std() > 1e-4 else 0.0
        return 0.5 * iou + 0.5 * max(0.0, corr), iou, corr

    parts = [part(b) for b in boxes]
    res = []
    for i, j in pairs:
        s, iou, corr = score(parts[i], parts[j])
        how = "thẳng"
        if mirror:
            mf = (parts[j][0][:, ::-1], parts[j][1][:, ::-1])
            s2, iou2, corr2 = score(parts[i], mf)
            if s2 > s:
                s, iou, corr, how = s2, iou2, corr2, "lật ngang"
        res.append(dict(pair=[i, j], score=round(s, 3), iou=round(iou, 3), corr=round(corr, 3), how=how))
    worst = min(res, key=lambda r: r["score"])
    ok = worst["score"] >= thr
    lines = ", ".join(f"{r['pair'][0]}-{r['pair'][1]}: {r['score']:.2f}" for r in res)
    report(ok, f"{'Giống' if ok else 'KHÁC'}: cặp kém nhất {worst['pair'][0]}-{worst['pair'][1]} = {worst['score']:.2f} (ngưỡng {thr}). Từng cặp: {lines}", res)
except SystemExit:
    raise
except Exception as e:  # noqa: BLE001
    report(False, f"Lỗi chạy: {e}", code=2)
