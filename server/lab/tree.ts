// Sửa test tree bằng lệnh: chat (qua agent tool) và AI đều đi qua đây, nên mọi thay đổi theo cùng luật
// (không vòng, hộp đầu vào giữ nguyên, hộp mới tự xếp chỗ) và được ghi lịch sử để hoàn tác.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { inputOf, makesCycle, StepKind, type Lab, type LabEdge, type LabStep } from "../../shared/lab";

export const COL = 230;
export const ROW = 100;

const id8 = () => randomUUID().slice(0, 8);

/** Hộp chưa có vị trí (x NaN): đặt bên phải hộp cha, xuống dưới nếu trùng chỗ. */
export function placeNew(steps: LabStep[], edges: LabEdge[]): void {
  const placed = () => steps.filter((s) => !Number.isNaN(s.x));
  for (let pass = 0; pass < steps.length; pass++) {
    for (const s of steps) {
      if (!Number.isNaN(s.x)) continue;
      const ps = edges.filter((e) => e.to === s.id).map((e) => steps.find((x) => x.id === e.from)!).filter((p) => p && !Number.isNaN(p.x));
      if (!ps.length && pass < steps.length - 1) continue;
      const x = ps.length ? Math.max(...ps.map((p) => p.x)) + COL : 20;
      let y = ps.length ? Math.min(...ps.map((p) => p.y)) : 20;
      while (placed().some((q) => Math.abs(q.x - x) < 120 && Math.abs(q.y - y) < 80)) y += ROW;
      s.x = x;
      s.y = y;
    }
  }
}

const StepFields = {
  kind: StepKind.optional().describe("step = việc; gate = cổng kiểm máy (lint/lệnh/số liệu); judge = chấm điểm theo tiêu chí bởi agent khác người làm; review = dừng chờ người duyệt; output = đầu ra"),
  title: z.string().optional(),
  agent: z.string().optional().describe("Claude, Codex, provider khác, hoặc Bạn (người làm tay)"),
  tools: z.array(z.string()).optional().describe("App agent điều khiển: Blender, Tripo, Substance Painter, Unity…"),
  mode: z.enum(["fixed", "free"]).optional().describe("fixed = làm đúng how; free = how là mục tiêu, agent tự chọn cách"),
  how: z.string().optional().describe("Cách làm / tiêu chí kiểm / tiêu chí chấm. Gọi skill bằng /tên-skill"),
  retries: z.number().optional().describe("Số lần tự sửa tối đa (0-5)"),
  review: z.boolean().optional().describe("Hộp việc: dừng cho người xem sau khi làm"),
  min: z.number().optional().describe("Hộp chấm điểm: điểm tối thiểu để qua (1-10)"),
};

export const TreeOp = z.object({
  op: z
    .enum(["set_lab", "add_step", "update_step", "remove_step", "connect", "disconnect", "add_rule", "update_rule", "remove_rule"])
    .describe(
      "set_lab: đổi goal/done/name. add_step: thêm hộp (after = id hộp cha; insert=true để chèn vào giữa hộp cha và các hộp sau nó, vd chèn cổng kiểm sau một bước). update_step: sửa hộp id. remove_step: xoá hộp id (nối lại cha→con). connect/disconnect: dây from→to. add_rule/update_rule/remove_rule: luật & bài học.",
    ),
  id: z.string().optional().describe("id hộp (update_step/remove_step) hoặc id luật (update_rule/remove_rule). add_step: đặt id ngắn tuỳ ý để các lệnh sau trong cùng lượt nối vào"),
  after: z.array(z.string()).optional().describe("add_step: id các hộp đứng trước (cha)"),
  insert: z.boolean().optional().describe("add_step: chuyển các dây đi ra của hộp cha sang hộp mới (chèn vào giữa)"),
  from: z.string().optional(),
  to: z.string().optional(),
  text: z.string().optional().describe("Nội dung luật/bài học"),
  goal: z.string().optional(),
  done: z.string().optional().describe("Tiêu chí hoàn thành, mỗi dòng một điều đo được"),
  name: z.string().optional(),
  ...StepFields,
});
export type TreeOp = z.infer<typeof TreeOp>;

/** Áp các lệnh lên bản sao của lab. Lệnh sai thì báo lỗi cụ thể, không áp gì cả. */
export function applyOps(lab0: Lab, ops: TreeOp[], by: string, agents: string[]): { lab: Lab; did: string[] } {
  const lab: Lab = structuredClone(lab0);
  const did: string[] = [];
  const step = (id: string | undefined, op: string) => {
    const s = lab.steps.find((x) => x.id === id);
    if (!s) throw new Error(`${op}: không thấy hộp "${id}". Gọi kmq_tree_read để xem id.`);
    return s;
  };
  const fields = (o: TreeOp, s: LabStep) => {
    if (o.kind && o.kind !== "input" && s.kind !== "input") s.kind = o.kind;
    if (o.title != null) s.title = o.title.slice(0, 80);
    if (o.agent != null) s.agent = agents.includes(o.agent) ? o.agent : o.agent.toLowerCase() === "user" || o.agent === "Người dùng" ? "Bạn" : s.agent;
    if (o.tools) {
      s.tools = [...new Set(o.tools.map((t) => t.trim()).filter(Boolean))];
      lab.tools = [...new Set([...lab.tools, ...s.tools])];
    }
    if (o.mode) s.mode = o.mode;
    if (o.how != null) s.how = o.how;
    if (o.retries != null) s.retries = Math.max(0, Math.min(5, Math.round(o.retries)));
    if (o.review != null) s.review = o.review;
    if (o.min != null) s.min = Math.max(1, Math.min(10, o.min));
  };
  const link = (from: string, to: string) => {
    const a = step(from, "connect");
    const b = step(to, "connect");
    if (a.kind === "output") throw new Error(`Không nối ra từ hộp đầu ra "${a.title}".`);
    if (b.kind === "input") throw new Error("Không nối vào hộp đầu vào.");
    if (lab.edges.some((e) => e.from === from && e.to === to)) return;
    if (makesCycle(lab, from, to)) throw new Error(`Nối "${a.title}" → "${b.title}" tạo vòng.`);
    lab.edges.push({ from, to });
  };
  for (const o of ops) {
    switch (o.op) {
      case "set_lab":
        if (o.goal != null) lab.goal = o.goal;
        if (o.done != null) lab.done = o.done;
        if (o.name?.trim()) lab.name = o.name.trim();
        did.push(`sửa ${[o.goal != null && "mục tiêu", o.done != null && "tiêu chí hoàn thành", o.name && "tên"].filter(Boolean).join(", ")}`);
        break;
      case "add_step": {
        const id = o.id && !lab.steps.some((x) => x.id === o.id) ? o.id.slice(0, 12) : id8();
        const kind = o.kind && o.kind !== "input" ? o.kind : "step";
        const s: LabStep = { id, kind, x: NaN, y: NaN, title: "Bước mới", agent: "Claude", tools: [], mode: "fixed", how: "", retries: kind === "gate" || kind === "judge" ? 2 : 0, review: false, min: 7 };
        fields(o, s);
        lab.steps.push(s);
        const parents = o.after?.length ? o.after : [];
        for (const p of parents) {
          step(p, "add_step.after");
          if (o.insert) {
            // Chèn vào giữa: các dây đi ra của hộp cha giờ đi ra từ hộp mới.
            for (const e of lab.edges) if (e.from === p && e.to !== id) e.from = id;
          }
          link(p, id);
        }
        lab.edges = lab.edges.filter((e, i, a) => a.findIndex((x) => x.from === e.from && x.to === e.to) === i);
        if (o.insert && parents.length === 1) {
          // Chèn vào giữa: hộp mới đứng ngay sau hộp cha, mọi hộp phía sau dịch phải một cột.
          const p = step(parents[0], "add_step.after");
          const after = new Set<string>();
          const stack = lab.edges.filter((e) => e.from === id).map((e) => e.to);
          while (stack.length) {
            const c = stack.pop()!;
            if (after.has(c)) continue;
            after.add(c);
            stack.push(...lab.edges.filter((e) => e.from === c).map((e) => e.to));
          }
          for (const q of lab.steps) if (after.has(q.id) && !Number.isNaN(q.x)) q.x += COL;
          s.x = p.x + COL;
          s.y = p.y;
        }
        did.push(`thêm ${kind === "gate" ? "cổng kiểm" : kind === "judge" ? "chấm điểm" : kind === "review" ? "người duyệt" : kind === "output" ? "đầu ra" : "hộp"} "${s.title}"`);
        break;
      }
      case "update_step": {
        const s = step(o.id, "update_step");
        fields(o, s);
        did.push(`sửa "${s.title}"`);
        break;
      }
      case "remove_step": {
        const s = step(o.id, "remove_step");
        if (s.kind === "input") throw new Error("Không xoá hộp đầu vào.");
        const ins = lab.edges.filter((e) => e.to === s.id).map((e) => e.from);
        const outs = lab.edges.filter((e) => e.from === s.id).map((e) => e.to);
        lab.steps = lab.steps.filter((x) => x.id !== s.id);
        lab.edges = lab.edges.filter((e) => e.from !== s.id && e.to !== s.id);
        // Nối lại cha → con để nhánh không bị đứt.
        for (const a of ins) for (const b of outs) if (!lab.edges.some((e) => e.from === a && e.to === b) && !makesCycle(lab, a, b)) lab.edges.push({ from: a, to: b });
        did.push(`xoá "${s.title}"`);
        break;
      }
      case "connect":
        link(String(o.from), String(o.to));
        did.push("nối dây");
        break;
      case "disconnect":
        lab.edges = lab.edges.filter((e) => !(e.from === o.from && e.to === o.to));
        did.push("gỡ dây");
        break;
      case "add_rule": {
        const text = o.text?.trim();
        if (!text) throw new Error("add_rule cần text.");
        lab.rules.push({ id: id8(), text, at: new Date().toISOString(), by });
        did.push(`thêm luật "${text.slice(0, 40)}"`);
        break;
      }
      case "update_rule": {
        const r = lab.rules.find((x) => x.id === o.id);
        if (!r) throw new Error(`Không thấy luật "${o.id}".`);
        if (o.text?.trim()) r.text = o.text.trim();
        did.push("sửa luật");
        break;
      }
      case "remove_rule":
        lab.rules = lab.rules.filter((x) => x.id !== o.id);
        did.push("xoá luật");
        break;
    }
  }
  if (!inputOf(lab)) throw new Error("Mất hộp đầu vào.");
  placeNew(lab.steps, lab.edges);
  return { lab, did };
}

/** Tree gọn cho agent đọc: không toạ độ, có id để sửa. */
export function brief(lab: Lab) {
  return {
    id: lab.id,
    name: lab.name,
    goal: lab.goal,
    done: lab.done,
    rules: lab.rules.map((r) => ({ id: r.id, text: r.text })),
    tools: lab.tools,
    steps: lab.steps.map(({ x, y, ...s }) => s),
    edges: lab.edges,
  };
}
