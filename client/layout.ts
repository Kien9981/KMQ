// Kích thước hộp và "làm thẳng dây" (thuần tính toán, không phụ thuộc React: chạy thử độc lập được).
import { childrenOf, parentsOf, type Lab } from "../shared/lab";

export const W = 188;
export const H = 76;
/** Người duyệt chỉ là nút tròn nhỏ (bấm để xem thông tin). */
export const RV = 44;
export const wOf = (st: { kind: string }) => (st.kind === "review" ? RV : W);
export const hOf = (st: { kind: string }) => (st.kind === "review" ? RV : H);
const SNAP = 10;

/** Làm thẳng dây, giữ bố cục bạn đã xếp (không xếp lại theo mẫu), dời ít nhất có thể:
 *  - Dây gần thẳng (hai nốt lệch nhau < 45px, tức bạn có ý đặt thẳng hàng) được kéo thẳng hẳn:
 *    các hộp nối nhau bằng dây như vậy gom thành một hàng, đặt ở độ cao trung vị của hàng.
 *  - Dây lệch nhiều (bạn cố ý toả nhánh) để nguyên.
 *  - Cột: hộp gần thẳng hàng dọc (trục giữa lệch < 24px) căn cùng một trục.
 *  - Hàng/cột nào căn xong mà đè lên hộp khác thì bỏ qua, giữ chỗ cũ. Hộp và dây giữ nguyên. */
export function straighten(l: Lab): Lab {
  const ROW_TOL = 45;
  const COL_TOL = 24;
  const GAP = 10;
  const pos = new Map(l.steps.map((q) => [q.id, { x: q.x, y: q.y }]));
  const size = new Map(l.steps.map((q) => [q.id, { w: wOf(q), h: hOf(q) }]));
  const cy = (id: string) => pos.get(id)!.y + size.get(id)!.h / 2;
  const cx = (id: string) => pos.get(id)!.x + size.get(id)!.w / 2;
  const overlaps = (moved: Set<string>) => {
    for (const a of moved)
      for (const b of pos.keys()) {
        if (a === b || (moved.has(b) && b < a)) continue;
        const A = pos.get(a)!, SA = size.get(a)!, B = pos.get(b)!, SB = size.get(b)!;
        if (A.x < B.x + SB.w + GAP && B.x < A.x + SA.w + GAP && A.y < B.y + SB.h + GAP && B.y < A.y + SA.h + GAP) return true;
      }
    return false;
  };
  /** Thử dời một nhóm; đè lên hộp khác thì trả lại như cũ. */
  const tryMove = (ids: string[], f: (id: string) => { x: number; y: number }) => {
    const old = new Map(ids.map((id) => [id, { ...pos.get(id)! }]));
    for (const id of ids) pos.set(id, f(id));
    if (overlaps(new Set(ids))) for (const id of ids) pos.set(id, old.get(id)!);
  };
  // 1. Hàng: gom các hộp nối nhau bằng dây gần thẳng (union-find).
  const root = new Map(l.steps.map((q) => [q.id, q.id]));
  const find = (x: string): string => (root.get(x) === x ? x : (root.set(x, find(root.get(x)!)), root.get(x)!));
  for (const e of l.edges) {
    if (!pos.has(e.from) || !pos.has(e.to)) continue;
    if (Math.abs(cy(e.from) - cy(e.to)) < ROW_TOL) root.set(find(e.from), find(e.to));
  }
  const rows = new Map<string, string[]>();
  for (const id of pos.keys()) rows.set(find(id), [...(rows.get(find(id)) ?? []), id]);
  // Hàng dài trước (ưu tiên giữ thẳng chuỗi chính).
  for (const ids of [...rows.values()].filter((r) => r.length > 1).sort((a, b) => b.length - a.length)) {
    const ys = ids.map(cy).sort((a, b) => a - b);
    const mid = ys[Math.floor((ys.length - 1) / 2)];
    tryMove(ids, (id) => ({ x: pos.get(id)!.x, y: Math.round(mid - size.get(id)!.h / 2) }));
  }
  // 2. Cột: gom theo trục giữa ngang.
  const byX = [...pos.keys()].sort((a, b) => cx(a) - cx(b));
  for (let i = 0; i < byX.length; ) {
    let j = i + 1;
    while (j < byX.length && cx(byX[j]) - cx(byX[j - 1]) < COL_TOL) j++;
    const grp = byX.slice(i, j);
    if (grp.length > 1) {
      const xs = grp.map(cx).sort((a, b) => a - b);
      const mid = Math.round(xs[Math.floor((xs.length - 1) / 2)] / SNAP) * SNAP;
      tryMove(grp, (id) => ({ x: Math.round(mid - size.get(id)!.w / 2), y: pos.get(id)!.y }));
    }
    i = j;
  }
  return { ...l, steps: l.steps.map((q) => ({ ...q, ...pos.get(q.id)! })) };
}
