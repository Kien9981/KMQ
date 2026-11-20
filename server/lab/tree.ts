// Sửa test tree bằng lệnh: chat (qua agent tool) đi qua đây, nên mọi thay đổi theo cùng luật
// (không vòng, hộp mới tự xếp chỗ, chỉ người mới chốt được) và được ghi lịch sử để hoàn tác.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { applyPend, archiveRound, goalOf, goalState, KINDS, makesCycle, newBox, RuleStatus, StepKind, Who, type Lab, type LabEdge, type LabStep } from "../../shared/lab";

export const COL = 230;
export const ROW = 100;

const id8 = () => randomUUID().slice(0, 8);

/** Hộp chưa có vị trí (x NaN): đặt bên phải hộp cha, xuống dưới nếu trùng chỗ. */
export function placeNew(steps: LabStep[], edges: LabEdge[]): void {
  const placed = () => steps.filter((s) => !Number.isNaN(s.x));
  for (let pass = 0; pass <= steps.length; pass++) {
    for (const s of steps) {
      if (!Number.isNaN(s.x)) continue;
      const ps = edges.filter((e) => e.to === s.id).map((e) => steps.find((x) => x.id === e.from)!).filter((p) => p && !Number.isNaN(p.x));
      if (!ps.length && pass < steps.length) continue;
      const x = ps.length ? Math.max(...ps.map((p) => p.x)) + COL : 20;
      let y = ps.length ? Math.min(...ps.map((p) => p.y)) : 20;
      while (placed().some((q) => Math.abs(q.x - x) < 180 && Math.abs(q.y - y) < 80)) y += ROW;
      s.x = x;
      s.y = y;
    }
  }
}

const BoxFields = {
  kind: StepKind.optional().describe("goal 🎯 mục tiêu (một chặng) | try 🧪 cách thử | check 🚦 kiểm máy | compare ⚖️ so 2 bản | lock 🔒 bản chốt | stuck ⛔ tắc"),
  title: z.string().optional().describe("🎯: câu mục tiêu ngắn của người dùng; hộp khác: tên ngắn"),
  done: z.string().optional().describe("🎯: đạt khi, mỗi dòng một điều kiểm được"),
  limit: z.number().optional().describe("🎯: số cách thử tối đa của chặng (mặc định 3)"),
  who: Who.optional().describe("🧪: ai = AI tự làm; both = AI nháp + người chỉnh; human = người làm (AI viết checklist)"),
  agent: z.string().optional().describe("🧪/⚖️: Claude, Codex, provider khác"),
  tools: z.array(z.string()).optional().describe("🧪: app/MCP cần dùng (Blender, Tripo, Codex…)"),
  how: z.string().optional().describe("🧪: cách làm (gọi skill bằng /tên); ⚖️: tiêu chí so"),
  cost: z.string().optional().describe("🧪: chi phí ước tính, vd \"100 credit Tripo\""),
  command: z
    .string()
    .optional()
    .describe(
      "🚦: lệnh server tự chạy (mỗi dòng một lệnh, tất cả phải qua; qua = mã thoát 0 hoặc dòng KMQ_GATE{\"passed\":true}). Biến {file} {project} {out} {blender} {kmq} (server tự bọc nháy). Hàm Python trong Blender: {blender} -b {file} --python {kmq}/blender/kmq_gate.py -- <script.py tương đối gốc project> <tên hàm> '<json tham số>'",
    ),
  retries: z.number().optional().describe("🚦: số lần sửa tối đa khi trượt (0-5)"),
  a: z.string().optional().describe("⚖️: id hộp bản A (🧪 hoặc 🔒). Đổi A/B khi vòng đang có ý kiến = mở vòng so mới (vòng cũ tự cất vào lịch sử). Dây A/B → ⚖️ tự vẽ, không cần connect"),
  b: z.string().optional().describe("⚖️: id hộp bản B"),
  av: z.number().optional().describe("⚖️: phiên bản của A đem so (0 = mới nhất). A và B có thể là 2 phiên bản của cùng một 🧪"),
  bv: z.number().optional().describe("⚖️: phiên bản của B (0 = mới nhất)"),
  dropped: z.boolean().optional().describe("🧪: true = đã loại (vẽ mờ trên bảng)"),
  aiPick: z.enum(["", "a", "b", "tie"]).optional().describe("⚖️: ý kiến của AI (chỉ gợi ý)"),
  aiWhy: z.string().optional().describe("⚖️: lý do của AI, cụ thể, có số đo nếu có"),
  pick: z.enum(["", "a", "b", "tie"]).optional().describe("⚖️: CHỈ ghi khi người dùng vừa nói rõ trong chat họ chọn bản nào"),
  state: z.enum(["", "proposed", "locked"]).optional().describe("🔒: proposed = AI đề xuất chốt. locked CHỈ khi người dùng vừa nói rõ trong chat là chốt"),
  from: z.string().optional().describe("🔒: id hộp 🧪 đã thắng (công thức của bản chốt)"),
  fromV: z.number().optional().describe("🔒: phiên bản thắng của hộp from (0 = mới nhất)"),
  file: z.string().optional().describe("🔒/🧪: file kết quả (đường dẫn tuyệt đối)"),
  image: z.string().optional().describe("🔒/🧪: ảnh xem nhanh"),
  note: z.string().optional().describe("🔒: công thức tóm tắt; ⛔: lý do tắc + đề xuất"),
  why: z.string().optional().describe("Khi đổi tiêu chí đã có (đạt khi, hạn mức, lệnh 🚦, số lần sửa): vì sao muốn đổi, 1 câu. Thay đổi này KHÔNG áp ngay mà chờ người dùng duyệt"),
  approved: z.boolean().optional().describe("CHỈ true khi người dùng vừa nói rõ trong chat là đồng ý đổi tiêu chí này (hoặc đồng ý đề xuất đang chờ). Không thì để trống"),
};

export const TreeOp = z.object({
  op: z
    .enum(["set_tree", "add_box", "update_box", "remove_box", "connect", "disconnect", "add_rule", "update_rule", "remove_rule"])
    .describe(
      "set_tree: đổi name / goal (mục đích chung). add_box: thêm hộp (after = id hộp đứng trước; id tuỳ đặt để lệnh sau nối vào). update_box: sửa hộp id. remove_box: xoá hộp id (nối lại trước→sau). connect/disconnect: dây from→to. add_rule/update_rule/remove_rule: bài học (status trial = AI ghi, active = luật người chốt, retired = bỏ; scope = id hộp áp vào, [] = cả tree).",
    ),
  id: z.string().optional().describe("id hộp (update_box/remove_box) hoặc id bài học. add_box: id ngắn tuỳ đặt"),
  after: z.array(z.string()).optional().describe("add_box: id các hộp đứng trước"),
  from: z.string().optional(),
  to: z.string().optional(),
  text: z.string().optional().describe("Bài học"),
  status: RuleStatus.optional(),
  scope: z.array(z.string()).optional(),
  name: z.string().optional(),
  goal: z.string().optional().describe("set_tree: mục đích chung, một câu"),
  box: z.object(BoxFields).optional().describe("Các trường của hộp (add_box/update_box)"),
});
export type TreeOp = z.infer<typeof TreeOp>;

type Fields = NonNullable<TreeOp["box"]>;

/** Áp các lệnh lên bản sao của lab. Lệnh sai thì báo lỗi cụ thể, không áp gì cả. */
export function applyOps(lab0: Lab, ops: TreeOp[], by: string, agents: string[]): { lab: Lab; did: string[] } {
  const lab: Lab = structuredClone(lab0);
  const did: string[] = [];
  const box = (id: string | undefined, op: string) => {
    const s = lab.steps.find((x) => x.id === id);
    if (!s) throw new Error(`${op}: không thấy hộp "${id}". Gọi kmq_tree_read để xem id.`);
    return s;
  };
  const had = new Set(lab0.steps.map((x) => x.id));
  const pended: string[] = [];
  const fields = (o: Fields | undefined, s: LabStep) => {
    if (!o) return;
    if (o.kind) s.kind = o.kind;
    if (o.title != null) s.title = o.title.slice(0, 120);
    // Tiêu chí đã có (🎯 đạt khi / hạn mức, 🚦 lệnh / số lần sửa): chat không tự đổi, chỉ đề xuất chờ người duyệt.
    const want: NonNullable<LabStep["pend"]> = { why: "", by, at: "" };
    const guard = had.has(s.id) && !o.approved;
    const lim = o.limit != null ? Math.max(1, Math.min(9, Math.round(o.limit))) : undefined;
    const ret = o.retries != null ? Math.max(0, Math.min(5, Math.round(o.retries))) : undefined;
    if (o.done != null && o.done !== s.done) guard && s.done.trim() ? (want.done = o.done) : (s.done = o.done);
    if (lim != null && lim !== s.limit) guard && s.kind === "goal" ? (want.limit = lim) : (s.limit = lim);
    if (o.command != null && o.command !== s.command) guard && s.command.trim() ? (want.command = o.command) : (s.command = o.command);
    if (ret != null && ret !== s.retries) guard && s.command.trim() ? (want.retries = ret) : (s.retries = ret);
    if (o.approved && s.pend) applyPend(s);
    if (want.done != null || want.limit != null || want.command != null || want.retries != null) {
      s.pend = { ...(s.pend ?? {}), ...want, why: o.why?.trim() || s.pend?.why || "", at: new Date().toISOString() };
      pended.push(s.title.slice(0, 40));
    }
    if (o.agent != null && agents.includes(o.agent)) s.agent = o.agent;
    if (o.who) {
      s.who = o.who;
      if (o.who === "human") s.agent = "Bạn";
      else if (s.agent === "Bạn") s.agent = "Claude";
    }
    if (o.tools) s.tools = [...new Set(o.tools.map((t) => t.trim()).filter(Boolean))];
    if (o.how != null) s.how = o.how;
    if (o.cost != null) s.cost = o.cost;
    if (s.kind === "compare" && (o.a != null || o.b != null || o.av != null || o.bv != null)) {
      const na = o.a != null ? (o.a ? box(o.a, "a").id : "") : s.a;
      const nb = o.b != null ? (o.b ? box(o.b, "b").id : "") : s.b;
      const nav = o.av != null ? Math.max(0, Math.round(o.av)) : s.av;
      const nbv = o.bv != null ? Math.max(0, Math.round(o.bv)) : s.bv;
      if (na !== s.a || nb !== s.b || nav !== s.av || nbv !== s.bv) archiveRound(s);
      Object.assign(s, { a: na, b: nb, av: nav, bv: nbv });
    } else {
      if (o.a != null) s.a = o.a ? box(o.a, "a").id : "";
      if (o.b != null) s.b = o.b ? box(o.b, "b").id : "";
    }
    if (o.dropped != null) s.dropped = o.dropped;
    if (o.fromV != null) s.fromV = Math.max(0, Math.round(o.fromV));
    if (o.aiPick != null) (s.aiPick = o.aiPick), s.kind === "compare" && o.aiPick && (s.at = new Date().toISOString());
    if (o.aiWhy != null) s.aiWhy = o.aiWhy;
    if (o.pick != null) (s.pick = o.pick), (s.pickBy = o.pick ? `${by} (người dùng nói trong chat)` : "");
    if (o.state != null) {
      if (o.state === "locked" && s.state !== "locked") s.at = new Date().toISOString();
      s.state = o.state;
    }
    if (o.from != null) s.from = o.from ? box(o.from, "from").id : "";
    if (o.file != null) s.file = o.file;
    if (o.image != null) s.image = o.image;
    if (o.note != null) s.note = o.note;
  };
  const link = (from: string, to: string) => {
    const a = box(from, "connect");
    const b = box(to, "connect");
    if (lab.edges.some((e) => e.from === from && e.to === to)) return;
    if (makesCycle(lab, from, to)) throw new Error(`Nối "${a.title}" → "${b.title}" tạo vòng.`);
    lab.edges.push({ from, to });
  };
  for (const o of ops) {
    switch (o.op) {
      case "set_tree":
        if (o.goal != null) lab.goal = o.goal;
        if (o.name?.trim()) lab.name = o.name.trim();
        did.push(`sửa ${[o.goal != null && "mục đích", o.name && "tên"].filter(Boolean).join(", ")}`);
        break;
      case "add_box": {
        const id = o.id && !lab.steps.some((x) => x.id === o.id) ? o.id.slice(0, 12) : id8();
        const kind = o.box?.kind ?? "try";
        const s = newBox(id, kind, KINDS[kind].label);
        fields(o.box, s);
        lab.steps.push(s);
        for (const p of o.after ?? []) link(box(p, "add_box.after").id, id);
        did.push(`thêm ${KINDS[kind].icon} "${s.title.slice(0, 40)}"`);
        break;
      }
      case "update_box": {
        const s = box(o.id, "update_box");
        fields(o.box, s);
        did.push(`sửa ${KINDS[s.kind].icon} "${s.title.slice(0, 40)}"`);
        break;
      }
      case "remove_box": {
        const s = box(o.id, "remove_box");
        const ins = lab.edges.filter((e) => e.to === s.id).map((e) => e.from);
        const outs = lab.edges.filter((e) => e.from === s.id).map((e) => e.to);
        lab.steps = lab.steps.filter((x) => x.id !== s.id);
        lab.edges = lab.edges.filter((e) => e.from !== s.id && e.to !== s.id);
        for (const r of lab.rules) r.steps = r.steps.filter((x) => x !== s.id);
        for (const a of ins) for (const b of outs) if (!lab.edges.some((e) => e.from === a && e.to === b) && !makesCycle(lab, a, b)) lab.edges.push({ from: a, to: b });
        did.push(`xoá ${KINDS[s.kind].icon} "${s.title.slice(0, 40)}"`);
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
        const st = o.status === "active" || o.status === "retired" ? o.status : "trial";
        lab.rules.push({ id: o.id && !lab.rules.some((r) => r.id === o.id) ? o.id.slice(0, 12) : id8(), text, at: new Date().toISOString(), by, status: st, steps: (o.scope ?? []).map((x) => box(x, "scope").id), gate: "" });
        did.push(`ghi bài học "${text.slice(0, 40)}"`);
        break;
      }
      case "update_rule": {
        const r = lab.rules.find((x) => x.id === o.id);
        if (!r) throw new Error(`Không thấy bài học "${o.id}".`);
        if (o.text?.trim()) r.text = o.text.trim();
        if (o.status) r.status = o.status;
        if (o.scope) r.steps = o.scope.map((x) => box(x, "scope").id);
        did.push("sửa bài học");
        break;
      }
      case "remove_rule":
        lab.rules = lab.rules.filter((x) => x.id !== o.id);
        did.push("xoá bài học");
        break;
    }
  }
  if (pended.length) did.push(`ĐỀ XUẤT đổi tiêu chí của "${pended.join('", "')}" — CHƯA áp, chờ người dùng bấm Đồng ý trên bảng (hoặc họ nói đồng ý trong chat thì gọi lại với approved:true). Hỏi họ ngay`);
  guardLocked(lab0, lab);
  guardShape(lab0, lab);
  dropAbEdges(lab);
  placeNew(lab.steps, lab.edges);
  return { lab, did };
}

const ekey = (e: LabEdge) => `${e.from}>${e.to}`;

/** Luật dáng tree cho dây/hộp MỚI (tree cũ không bị bắt lỗi ngược):
 *  sửa tiếp cùng cách = phiên bản, không nối 🧪 → 🧪; 🚦 không nhận dây từ 🧪 (gắn bằng kmq_gate_run box); mỗi chặng một ⚖️. */
export function guardShape(before: Lab, after: Lab): void {
  const old = new Set(before.edges.map(ekey));
  const kind = (id: string) => after.steps.find((s) => s.id === id)?.kind;
  const title = (id: string) => after.steps.find((s) => s.id === id)?.title.slice(0, 40) ?? id;
  for (const e of after.edges) {
    if (old.has(ekey(e))) continue;
    if (kind(e.from) === "try" && kind(e.to) === "try")
      throw new Error(`Không nối 🧪 "${title(e.from)}" → 🧪 "${title(e.to)}". Sửa tiếp cùng cách làm thì ghi PHIÊN BẢN mới vào chính hộp đó (kmq_box_result newVersion:true, change: đổi gì). Đổi hẳn cách làm thì thêm 🧪 mới nối từ 🎯.`);
    if (kind(e.from) === "try" && kind(e.to) === "check")
      throw new Error(`Không nối 🧪 "${title(e.from)}" → 🚦. 🚦 nối từ 🎯 và ra ⚖️; kiểm bản nào thì gọi kmq_gate_run với box = id 🧪 đó (bảng hiện huy hiệu 🚦 trên hộp).`);
  }
  const had = new Set(before.steps.map((s) => s.id));
  for (const c of after.steps.filter((s) => s.kind === "compare" && !had.has(s.id))) {
    const g = goalOf(after, c.id);
    const other = g ? after.steps.find((s) => s.kind === "compare" && s.id !== c.id && goalOf(after, s.id)?.id === g.id) : undefined;
    if (other) throw new Error(`Chặng "${g!.title.slice(0, 40)}" đã có ⚖️ "${other.title}" (mã ${other.id}). Mỗi chặng một ⚖️: so vòng mới thì update_box ${other.id} với a/b (và av/bv) mới, vòng cũ tự cất vào lịch sử.`);
  }
}

/** Dây lưu trùng với dây tự vẽ A/B → ⚖️: bỏ (bảng tự vẽ theo A/B). */
export function dropAbEdges(lab: Lab): void {
  const cmp = new Map(lab.steps.filter((s) => s.kind === "compare").map((s) => [s.id, s]));
  lab.edges = lab.edges.filter((e) => {
    const c = cmp.get(e.to);
    return !c || (e.from !== c.a && e.from !== c.b) || lab.steps.find((s) => s.id === e.from)?.kind !== "try";
  });
}

/** Gọn một chặng khi chốt: gộp các ⚖️ thành một (các vòng nằm trong nó), 🔒 chỉ nhận một dây từ ⚖️ thắng,
 *  bỏ dây 🧪 → 🧪 / 🧪 → 🚦 (lịch sử đã nằm trong phiên bản / huy hiệu), hộp mồ côi nối lại từ 🎯. */
export function tidyStage(lab: Lab, lockId: string): string[] {
  const lock = lab.steps.find((s) => s.id === lockId);
  const g = lock ? goalOf(lab, lock.id) : undefined;
  if (!lock || !g) return [];
  const did: string[] = [];
  const ids = new Set(lab.steps.filter((s) => s.id === g.id || goalOf(lab, s.id)?.id === g.id).map((s) => s.id));
  const inStage = (k: LabStep["kind"]) => lab.steps.filter((s) => s.kind === k && ids.has(s.id));
  const cmps = inStage("compare");
  if (cmps.length) {
    const main = cmps.find((c) => lock.from && (c.a === lock.from || c.b === lock.from) && c.pick) ?? cmps.find((c) => c.a === lock.from || c.b === lock.from) ?? cmps[cmps.length - 1];
    const others = cmps.filter((c) => c.id !== main.id);
    if (others.length) {
      const old = others.flatMap((c) => [...c.rounds, ...(c.a && c.b && (c.pick || c.aiPick) ? [{ a: c.a, av: c.av, b: c.b, bv: c.bv, aiPick: c.aiPick, aiWhy: c.aiWhy, pick: c.pick, pickBy: c.pickBy, at: c.at }] : [])]);
      main.rounds = [...old, ...main.rounds].sort((x, y) => (x.at || "").localeCompare(y.at || ""));
      const gone = new Set(others.map((c) => c.id));
      for (const e of lab.edges.filter((e) => gone.has(e.to) && !gone.has(e.from))) if (!lab.edges.some((x) => x.from === e.from && x.to === main.id) && e.from !== main.a && e.from !== main.b) lab.edges.push({ from: e.from, to: main.id });
      lab.steps = lab.steps.filter((s) => !gone.has(s.id));
      lab.edges = lab.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
      for (const r of lab.rules) r.steps = [...new Set(r.steps.map((x) => (gone.has(x) ? main.id : x)))];
      did.push(`gộp ${others.length + 1} ⚖️ thành 1 (${main.rounds.length + 1} vòng)`);
    }
    // 🔒 chỉ một dây vào: từ ⚖️ chính.
    const n0 = lab.edges.length;
    lab.edges = lab.edges.filter((e) => e.to !== lock.id || e.from === main.id);
    if (!lab.edges.some((e) => e.from === main.id && e.to === lock.id)) lab.edges.push({ from: main.id, to: lock.id });
    if (lab.edges.length !== n0) did.push("🔒 chỉ còn một dây vào");
  } else if (lock.from) {
    lab.edges = lab.edges.filter((e) => e.to !== lock.id || e.from === lock.from);
    if (!lab.edges.some((e) => e.from === lock.from && e.to === lock.id)) lab.edges.push({ from: lock.from, to: lock.id });
  }
  const kind = (id: string) => lab.steps.find((s) => s.id === id)?.kind;
  const n1 = lab.edges.length;
  lab.edges = lab.edges.filter((e) => !(ids.has(e.from) && kind(e.from) === "try" && (kind(e.to) === "try" || kind(e.to) === "check")));
  if (lab.edges.length !== n1) did.push(`bỏ ${n1 - lab.edges.length} dây 🧪→🧪 / 🧪→🚦`);
  for (const s of lab.steps.filter((x) => ids.has(x.id) && (x.kind === "try" || x.kind === "check")))
    if (!lab.edges.some((e) => e.to === s.id)) lab.edges.push({ from: g.id, to: s.id });
  dropAbEdges(lab);
  return did;
}

/** Chặng đã 🔒 không được lùi: không xoá/sửa hộp của chặng đó (trừ khi người mở khoá trên bảng). */
export function guardLocked(before: Lab, after: Lab): void {
  for (const g of before.steps.filter((s) => s.kind === "goal" && goalState(before, s.id) === "locked")) {
    const ids = before.steps.filter((s) => s.id === g.id || goalOf(before, s.id)?.id === g.id).map((s) => s.id);
    for (const id of ids) {
      const a = before.steps.find((s) => s.id === id)!;
      const b = after.steps.find((s) => s.id === id);
      const { x: _x, y: _y, ...pa } = a;
      const pb = b ? (({ x: _bx, y: _by, ...rest }) => rest)(b) : null;
      if (!pb || JSON.stringify(pa) !== JSON.stringify(pb))
        throw new Error(`Chặng "${g.title.slice(0, 50)}" đã 🔒 chốt nên không sửa/xoá hộp "${a.title.slice(0, 40)}" được. Muốn đổi thì người dùng bấm "Mở khoá" ở hộp 🔒 trên bảng.`);
    }
  }
}

/** Tree gọn cho agent đọc: không toạ độ, có id, kèm trạng thái từng chặng. */
export function brief(lab: Lab) {
  const goals = lab.steps.filter((s) => s.kind === "goal");
  return {
    id: lab.id,
    name: lab.name,
    goal: lab.goal,
    stages: goals.map((g) => ({ goal: g.id, title: g.title, state: goalState(lab, g.id), boxes: lab.steps.filter((s) => s.kind !== "goal" && goalOf(lab, s.id)?.id === g.id).map((s) => s.id) })),
    rules: lab.rules.filter((r) => r.status !== "retired").map((r) => ({ id: r.id, text: r.text, status: r.status, scope: r.steps })),
    boxes: lab.steps.map(({ x, y, ...s }) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length)))),
    edges: lab.edges,
  };
}
