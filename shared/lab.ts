import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Work tree: đi từ con số 0 tới một workflow tự động, TỪNG MỤC TIÊU MỘT, chắc bước nào khoá bước đó.
 *
 * Một chặng = 🎯 Mục tiêu → các 🧪 Cách thử (A/B/C, chạy song song được) → 🚦 Kiểm máy → ⚖️ So (A hay B, người bấm)
 *            → 🔒 Đã chốt (bản tốt nhất + công thức) hoặc ⛔ Tắc (hết hạn mức mà chưa đạt).
 * 🔒 của chặng trước là đầu vào của 🎯 chặng sau. Chặng đã chốt không được lùi (kiểm lại khi sửa chặng sau).
 * Hộp thuộc chặng của 🎯 gần nhất phía trước nó (đi ngược dây).
 */
export const StepKind = z.enum(["goal", "try", "check", "compare", "lock", "stuck"]);
export type StepKind = z.infer<typeof StepKind>;

/** Ai làm: ai = AI tự làm; both = AI làm nháp, người chỉnh, AI ghi lại người sửa gì; human = người làm, AI viết checklist. */
export const Who = z.enum(["ai", "both", "human"]);
export type Who = z.infer<typeof Who>;
export const WHO: Record<Who, { icon: string; label: string; hint: string }> = {
  ai: { icon: "🤖", label: "AI", hint: "AI tự làm" },
  both: { icon: "🤝", label: "AI + người", hint: "AI làm nháp, người chỉnh, AI ghi lại người sửa gì" },
  human: { icon: "👤", label: "Người", hint: "AI viết checklist, người làm rồi bấm Xong" },
};

/** Một phiên bản của 🧪: "sửa tiếp" cùng cách làm thì thêm phiên bản, không thêm hộp mới. */
export const LabVersion = z.object({
  n: z.number(),
  /** Bản này đổi gì so với bản trước (bản 1: rỗng). */
  change: z.string().default(""),
  status: z.enum(["", "doing", "done", "fail", "wait"]).default(""),
  file: z.string().default(""),
  image: z.string().default(""),
  note: z.string().default(""),
  at: z.string().default(""),
});
export type LabVersion = z.infer<typeof LabVersion>;

/** Một vòng so đã xong của ⚖️ (mỗi chặng một ⚖️, các vòng nằm trong nó). */
export const LabRound = z.object({
  a: z.string(),
  av: z.number().default(0),
  b: z.string(),
  bv: z.number().default(0),
  aiPick: z.enum(["", "a", "b", "tie"]).default(""),
  aiWhy: z.string().default(""),
  pick: z.enum(["", "a", "b", "tie"]).default(""),
  pickBy: z.string().default(""),
  at: z.string().default(""),
});
export type LabRound = z.infer<typeof LabRound>;

/** Chat muốn đổi tiêu chí đã có (🎯 "đạt khi"/hạn mức, 🚦 lệnh/số lần sửa): nằm chờ người duyệt, chưa áp. */
export const LabPending = z.object({
  done: z.string().optional(),
  limit: z.number().optional(),
  command: z.string().optional(),
  retries: z.number().optional(),
  why: z.string().default(""),
  by: z.string().default(""),
  at: z.string().default(""),
});
export type LabPending = z.infer<typeof LabPending>;

export const LabStep = z.object({
  id: z.string(),
  kind: StepKind,
  /** Vị trí trên canvas. */
  x: z.number(),
  y: z.number(),
  /** 🎯: câu mục tiêu ngắn; hộp khác: tên ngắn. */
  title: z.string(),

  // ---- 🎯 Mục tiêu ----
  /** Đạt khi: mỗi dòng một điều kiểm được (AI soạn nháp, người gật). */
  done: z.string().default(""),
  /** Hạn mức: số cách thử tối đa của chặng; hết mà chưa đạt thì thành ⛔. */
  limit: z.number().default(3),

  // ---- 🧪 Cách thử (và agent của 🚦/⚖️) ----
  who: Who.default("ai"),
  /** Agent làm: Claude, Codex, provider khác; "Bạn" khi người làm. */
  agent: z.string().default("Claude"),
  /** App/MCP cần dùng (Blender, Tripo, Codex…). AI kiểm có đủ chưa trước khi chạy. */
  tools: z.array(z.string()).default([]),
  /** Cách làm (gọi skill bằng /tên) hoặc, với ⚖️, tiêu chí so. */
  how: z.string().default(""),
  /** Chi phí ước tính (vd "100 credit Tripo"), để hỏi trước khi tiêu. */
  cost: z.string().default(""),
  /** Các phiên bản (bản cuối = file/image/note hiện tại). Rỗng = mới có một bản. */
  versions: z.array(LabVersion).default([]),
  /** Đã loại (AI hoặc người đánh dấu). Hộp thua ở ⚖️ hoặc không phải bản chốt cũng tự mờ đi. */
  dropped: z.boolean().default(false),

  // ---- 🚦 Kiểm máy ----
  /** Lệnh server tự chạy (mỗi dòng một lệnh). Biến {file} {project} {out} {blender} {kmq}. */
  command: z.string().default(""),
  /** Số lần sửa tối đa khi trượt. */
  retries: z.number().default(2),

  // ---- ⚖️ So ----
  /** Hai bản đem so: id hộp 🧪 hoặc 🔒. */
  a: z.string().default(""),
  b: z.string().default(""),
  /** Phiên bản đem so (0 = bản mới nhất), khi A/B là 🧪 có nhiều phiên bản. */
  av: z.number().default(0),
  bv: z.number().default(0),
  /** Các vòng so trước (cũ trước). Vòng hiện tại là a/b/pick ở trên. */
  rounds: z.array(LabRound).default([]),
  /** Ý kiến AI (gợi ý, không quyết): "a" | "b" | "tie" | "" và lý do. */
  aiPick: z.enum(["", "a", "b", "tie"]).default(""),
  aiWhy: z.string().default(""),
  /** Người chọn: "a" | "b" | "tie" | "" (chưa chọn). Phiếu này quyết. */
  pick: z.enum(["", "a", "b", "tie"]).default(""),
  pickBy: z.string().default(""),

  // ---- 🔒 Đã chốt ----
  /** proposed = AI đề xuất chốt; locked = người đã chốt (không được lùi). */
  state: z.enum(["", "proposed", "locked"]).default(""),
  /** Cách thử đã thắng (id hộp 🧪) — công thức của bản chốt. */
  from: z.string().default(""),
  /** Phiên bản thắng của hộp from (0 = mới nhất). */
  fromV: z.number().default(0),

  // ---- kết quả (🧪 / 🔒 / ⛔) ----
  /** Trạng thái lần làm gần nhất của 🧪. */
  status: z.enum(["", "doing", "done", "fail", "wait"]).default(""),
  /** File kết quả (đường dẫn tuyệt đối), ảnh xem nhanh, ghi chú (⛔: lý do tắc + đề xuất). */
  file: z.string().default(""),
  image: z.string().default(""),
  note: z.string().default(""),
  at: z.string().default(""),
  /** Đề xuất đổi tiêu chí đang chờ người duyệt. */
  pend: LabPending.nullable().default(null),
});
export type LabStep = z.infer<typeof LabStep>;

/** Vòng đời một bài học: trial = AI ghi, đang thử; active = luật người đã chốt; gate = đã thành 🚦; retired = bỏ. */
export const RuleStatus = z.enum(["trial", "active", "gate", "retired"]);
export type RuleStatus = z.infer<typeof RuleStatus>;
export const RULE_STATUS: Record<RuleStatus, { icon: string; label: string }> = {
  trial: { icon: "🧪", label: "Đang thử" },
  active: { icon: "📜", label: "Luật" },
  gate: { icon: "🚦", label: "Thành kiểm máy" },
  retired: { icon: "🗄️", label: "Đã bỏ" },
};
export const LabRule = z.object({
  id: z.string(),
  text: z.string(),
  at: z.string(),
  by: z.string(),
  status: RuleStatus.default("trial"),
  /** id các hộp áp vào; [] = cả tree. */
  steps: z.array(z.string()).default([]),
  gate: z.string().default(""),
});
export type LabRule = z.infer<typeof LabRule>;

export const LabEdge = z.object({ from: z.string(), to: z.string() });
export type LabEdge = z.infer<typeof LabEdge>;

export const Lab = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  /** Mục đích chung, một câu (AI ghi từ lời người dùng). */
  goal: z.string().default(""),
  /** Gốc project (đường dẫn). Rỗng = thư mục mặc định của KMQ. */
  project: z.string().default(""),
  steps: z.array(LabStep),
  edges: z.array(LabEdge),
  rules: z.array(LabRule).default([]),
  /** Phiên bản, tăng mỗi lần lưu: bảng biết khi nào chat vừa sửa tree. */
  rev: z.number().default(0),
});
export type Lab = z.infer<typeof Lab>;

/** Một lần sửa tree (bởi bạn hoặc chat), kèm bản trước để hoàn tác. */
export const LabChange = z.object({ at: z.string(), by: z.string(), summary: z.string(), rev: z.number() });
export type LabChange = z.infer<typeof LabChange>;

/** Một lần server chạy 🚦 (agent không tự ghi được). */
export const GateResult = z.object({
  step: z.string(),
  passed: z.boolean(),
  summary: z.string(),
  attempt: z.number(),
  file: z.string(),
  by: z.string(),
  at: z.string(),
  raw: z.string(),
  /** 🧪 được kiểm (hiện thành huy hiệu trên hộp đó) và phiên bản. */
  box: z.string().default(""),
  v: z.number().default(0),
});
export type GateResult = z.infer<typeof GateResult>;

/** Kết quả một chặng trong một lượt chạy theo tree. */
export const RunStage = z.object({
  goal: z.string(),
  status: z.enum(["", "doing", "pass", "fail", "stuck"]).default(""),
  file: z.string().default(""),
  image: z.string().default(""),
  note: z.string().default(""),
  at: z.string().default(""),
});
export type RunStage = z.infer<typeof RunStage>;

/** Một lượt chat đi theo work tree cho một asset mới: chặng đã 🔒 làm đúng công thức, kết quả lưu ở đây (không đè lên tree). */
export const LabRun = z.object({
  id: z.string(),
  labId: z.string(),
  agentId: z.string(),
  at: z.string(),
  label: z.string(),
  /** Đầu vào của asset mới (concept, model mẫu…), người dùng gửi. */
  input: z.string().default(""),
  /** doing = đang đi theo các chặng đã chốt; done = xong hết; fail = dừng vì trượt/tắc; stopped = người gỡ. */
  state: z.enum(["doing", "done", "fail", "stopped"]).default("doing"),
  stages: z.array(RunStage).default([]),
});
export type LabRun = z.infer<typeof LabRun>;

const Overview = z.object({
  labs: z.array(Lab),
  runs: z.array(LabRun),
  /** "Ai làm": Claude, Codex, provider khác đang bật trong Paseo, và Bạn. */
  agents: z.array(z.object({ id: z.string(), color: z.string(), hint: z.string() })).default([]),
  projects: z.array(z.object({ name: z.string(), path: z.string() })).default([]),
  /** labId → các lần sửa gần nhất (mới nhất trước). */
  changes: z.record(z.string(), z.array(LabChange)).default({}),
  /** labId → stepId → các lần chạy 🚦 gần nhất (mới nhất trước). */
  gates: z.record(z.string(), z.record(z.string(), z.array(GateResult))).default({}),
  /** labId → file tree trong project (lưu kèm project để commit git). */
  treeFiles: z.record(z.string(), z.string()).default({}),
  /** labId → chat đang gắn tree. */
  chats: z.record(z.string(), z.array(z.string())).default({}),
  /** Báo (thông báo Paseo) khi chat sửa tree làm có thêm việc chờ bạn. */
  notify: z.boolean().default(true),
});
export type LabOverview = z.infer<typeof Overview>;

export const labOverviewRpc = defineRpc({ name: "kmq.lab.overview", input: z.object({}), output: Overview });
export const labNotifyRpc = defineRpc({ name: "kmq.lab.notify", input: z.object({ on: z.boolean() }), output: Overview });
export const labSaveRpc = defineRpc({ name: "kmq.lab.save", input: z.object({ lab: Lab }), output: Overview });
/** Gán MỘT tree vào project. Lưu thường không đổi project. */
export const labMoveRpc = defineRpc({ name: "kmq.lab.move", input: z.object({ labId: z.string(), project: z.string() }), output: Overview });
export const labSetProjectRpc = defineRpc({
  name: "kmq.lab.set-project",
  input: z.object({ projectRoot: z.string(), labIds: z.array(z.string()) }),
  output: Overview,
});
export const labDeleteRpc = defineRpc({ name: "kmq.lab.delete", input: z.object({ id: z.string() }), output: Overview });
/** Phiên bản mọi tree (rẻ, gọi liên tục): đổi là tải lại để bảng thấy ngay chat vừa sửa. */
export const labRevsRpc = defineRpc({ name: "kmq.lab.revs", input: z.object({}), output: z.object({ revs: z.record(z.string(), z.number()) }) });
/** Chat nào đang gắn với tree nào. labId null = gỡ. */
export const labLinkRpc = defineRpc({
  name: "kmq.lab.link",
  input: z.object({ agentId: z.string(), labId: z.string().nullable() }),
  output: z.object({ labId: z.string().nullable() }),
});
export const labLinkedRpc = defineRpc({
  name: "kmq.lab.linked",
  input: z.object({ agentId: z.string() }),
  output: z.object({ labId: z.string().nullable(), runId: z.string().nullable().default(null) }),
});
/** Chat đang mở đi theo một work tree (chạy các chặng đã 🔒 cho asset mới, rồi làm tiếp chặng chưa chốt nếu có). */
export const labFollowRpc = defineRpc({
  name: "kmq.lab.follow",
  input: z.object({ agentId: z.string(), labId: z.string(), input: z.string().default("") }),
  output: z.object({ runId: z.string(), overview: Overview }),
});
/** Chạy thử 🚦 trên một file (bấm trên bảng). */
export const labGateRpc = defineRpc({
  name: "kmq.lab.gate",
  input: z.object({ labId: z.string(), stepId: z.string(), file: z.string() }),
  output: z.object({ result: GateResult, overview: Overview }),
});
/** Chat nào còn đang chạy. */
export const labBusyRpc = defineRpc({ name: "kmq.lab.busy", input: z.object({ agentIds: z.array(z.string()) }), output: z.object({ busy: z.record(z.string(), z.boolean()) }) });
/** Hoàn tác một lần sửa (về đúng bản trước lần sửa đó). */
export const labRevertRpc = defineRpc({ name: "kmq.lab.revert", input: z.object({ labId: z.string(), rev: z.number() }), output: Overview });

/** Bắt đầu tree trong chat đang mở (agentId) hoặc mở chat mới (agentId rỗng, cần cwd). */
export const labStartRpc = defineRpc({
  name: "kmq.lab.start",
  input: z.object({ agentId: z.string().default(""), idea: z.string().default(""), cwd: z.string().default(""), labId: z.string().default("") }),
  output: z.object({ id: z.string(), agentId: z.string(), overview: Overview }),
});
/** Người làm xong hộp 👤/🤝: báo vào chat đang gắn tree. */
export const labHumanDoneRpc = defineRpc({
  name: "kmq.lab.human-done",
  input: z.object({ labId: z.string(), stepId: z.string(), note: z.string() }),
  output: z.object({ ok: z.boolean() }),
});
/** Người bấm A/B ở hộp ⚖️: lưu phiếu và báo chat. */
export const labVoteRpc = defineRpc({
  name: "kmq.lab.vote",
  input: z.object({ labId: z.string(), stepId: z.string(), pick: z.enum(["", "a", "b", "tie"]), why: z.string().default("") }),
  output: Overview,
});
/** Người bấm 🔒 chốt / mở khoá ở hộp Đã chốt: lưu và báo chat. */
export const labLockRpc = defineRpc({
  name: "kmq.lab.lock",
  input: z.object({ labId: z.string(), stepId: z.string(), lock: z.boolean() }),
  output: Overview,
});
/** Người duyệt đề xuất đổi tiêu chí của chat (ok = áp, không = bỏ): lưu và báo chat. */
export const labApproveRpc = defineRpc({
  name: "kmq.lab.approve",
  input: z.object({ labId: z.string(), stepId: z.string(), ok: z.boolean(), why: z.string().default("") }),
  output: Overview,
});
/** Chạy tự động cả workflow đã chốt trong chat mới. */
export const labRunRpc = defineRpc({
  name: "kmq.lab.run",
  input: z.object({ labId: z.string(), input: z.string().default("") }),
  output: z.object({ agentId: z.string(), overview: Overview }),
});
/** Nhân bản tree cho loại model khác: giữ hộp, bản chốt và bài học. */
export const labCloneRpc = defineRpc({ name: "kmq.lab.clone", input: z.object({ labId: z.string(), name: z.string() }), output: z.object({ id: z.string(), overview: Overview }) });
/** Mở thư mục (hoặc thư mục chứa file). */
export const labRevealRpc = defineRpc({ name: "kmq.lab.reveal", input: z.object({ path: z.string() }), output: z.object({ ok: z.boolean() }) });

/** Ai làm. */
export const AGENTS = [
  { id: "Claude", color: "#F97316", hint: "Claude điều khiển công cụ" },
  { id: "Codex", color: "#0EA5E9", hint: "Codex điều khiển công cụ" },
  { id: "Bạn", color: "#F43F5E", hint: "Bạn tự làm tay, agent chờ" },
] as const;
const EXTRA_COLORS = ["#10B981", "#EAB308", "#8B5CF6", "#14B8A6", "#EC4899", "#84CC16"];
export const agentColor = (a: string) => {
  const known = AGENTS.find((x) => x.id === a)?.color;
  if (known) return known;
  let h = 0;
  for (const ch of a) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return EXTRA_COLORS[h % EXTRA_COLORS.length];
};

/** Mỗi loại hộp: biểu tượng, tên, màu, nghĩa. Dùng chung cho bảng và hướng dẫn agent. */
export const KINDS: Record<StepKind, { icon: string; label: string; color: string; hint: string }> = {
  goal: { icon: "🎯", label: "Mục tiêu", color: "#3B82F6", hint: "Một câu ngắn bạn nói ra + \"đạt khi\". Mỗi mục tiêu là một chặng." },
  try: { icon: "🧪", label: "Cách thử", color: "#A855F7", hint: "Một phương án để đạt mục tiêu: ai làm, công cụ gì, làm thế nào." },
  check: { icon: "🚦", label: "Kiểm máy", color: "#F59E0B", hint: "Script đo bằng số (kích thước, tris, lỗi lưới). Server chạy, AI không tự kết luận." },
  compare: { icon: "⚖️", label: "So", color: "#06B6D4", hint: "Đặt 2 bản cạnh concept cùng góc: bản nào hơn? Bạn bấm A/B là quyết." },
  lock: { icon: "🔒", label: "Đã chốt", color: "#22C55E", hint: "Bản tốt nhất + công thức làm ra nó. Đầu vào của mục tiêu sau, không được lùi." },
  stuck: { icon: "⛔", label: "Tắc", color: "#EF4444", hint: "Hết hạn mức mà chưa đạt: lý do + đề xuất (vd chuyển cho người làm)." },
};

type Graph = Pick<Lab, "edges"> & Partial<Pick<Lab, "steps">>;

/** Dây tự vẽ: bản A/B của ⚖️ → ⚖️ (không lưu, không xoá được; đổi A/B là dây đổi theo). */
export function virtualEdges(lab: Graph): LabEdge[] {
  const out: LabEdge[] = [];
  if (!lab.steps) return out;
  const ids = new Set(lab.steps.map((s) => s.id));
  for (const s of lab.steps)
    if (s.kind === "compare")
      for (const x of [s.a, s.b])
        if (x && x !== s.id && ids.has(x) && !lab.edges.some((e) => e.from === x && e.to === s.id) && !out.some((e) => e.from === x && e.to === s.id)) out.push({ from: x, to: s.id });
  return out;
}
/** Dây lưu + dây tự vẽ. */
export const allEdges = (lab: Graph): LabEdge[] => (lab.steps ? [...lab.edges, ...virtualEdges(lab)] : lab.edges);
export const parentsOf = (lab: Graph, id: string) => allEdges(lab).filter((e) => e.to === id).map((e) => e.from);
export const childrenOf = (lab: Graph, id: string) => allEdges(lab).filter((e) => e.from === id).map((e) => e.to);

/** id và mọi hộp dẫn tới nó (ngược dây). */
export function upstream(lab: Graph, id: string): Set<string> {
  const out = new Set([id]);
  const stack = [id];
  while (stack.length) for (const p of parentsOf(lab, stack.pop()!)) if (!out.has(p)) out.add(p), stack.push(p);
  return out;
}
/** Nối a → b có tạo vòng không. */
export const makesCycle = (lab: Graph, a: string, b: string) => a === b || upstream(lab, a).has(b);

/** 🎯 mà hộp thuộc về: đi ngược dây, gặp 🎯 gần nhất (bản thân nếu là 🎯). */
export function goalOf(lab: Pick<Lab, "steps" | "edges">, id: string): LabStep | undefined {
  const seen = new Set<string>();
  let layer = [id];
  while (layer.length) {
    const next: string[] = [];
    for (const x of layer) {
      if (seen.has(x)) continue;
      seen.add(x);
      const s = lab.steps.find((q) => q.id === x);
      if (s?.kind === "goal") return s;
      // Đi qua 🔒 của chặng trước là sang chặng khác: dừng.
      if (s?.kind === "lock" && x !== id) continue;
      next.push(...parentsOf(lab, x));
    }
    layer = next;
  }
  return undefined;
}

/** Các hộp của một chặng (không kể 🎯): hộp mà 🎯 gần nhất phía trước là goalId. */
export const stageOf = (lab: Pick<Lab, "steps" | "edges">, goalId: string) => lab.steps.filter((s) => s.kind !== "goal" && goalOf(lab, s.id)?.id === goalId);

/** Trạng thái chặng: locked khi có 🔒 đã chốt, stuck khi có ⛔, còn lại open. */
export function goalState(lab: Pick<Lab, "steps" | "edges">, goalId: string): "locked" | "stuck" | "open" {
  const st = stageOf(lab, goalId);
  if (st.some((s) => s.kind === "lock" && s.state === "locked")) return "locked";
  if (st.some((s) => s.kind === "stuck")) return "stuck";
  return "open";
}

/** Các 🎯 theo thứ tự làm (chặng trước trước). */
export function goalsInOrder(lab: Pick<Lab, "steps" | "edges">): LabStep[] {
  const goals = lab.steps.filter((s) => s.kind === "goal");
  const depth = (g: LabStep) => [...upstream(lab, g.id)].filter((id) => id !== g.id && lab.steps.find((s) => s.id === id)?.kind === "goal").length;
  return goals.sort((a, b) => depth(a) - depth(b) || a.x - b.x || a.y - b.y);
}

/** Tree đã thành workflow: có ít nhất một 🎯 và mọi 🎯 đều đã chốt. */
export const isReady = (lab: Pick<Lab, "steps" | "edges">) => {
  const g = lab.steps.filter((s) => s.kind === "goal");
  return g.length > 0 && g.every((x) => goalState(lab, x.id) === "locked");
};

/** Hộp mới với giá trị mặc định. */
export function newBox(id: string, kind: StepKind, title: string, x = NaN, y = NaN): LabStep {
  return {
    id, kind, x, y, title,
    done: "", limit: 3,
    who: "ai", agent: "Claude", tools: [], how: "", cost: "",
    command: "", retries: 2,
    versions: [], dropped: false,
    a: "", b: "", av: 0, bv: 0, rounds: [], aiPick: "", aiWhy: "", pick: "", pickBy: "",
    state: "", from: "", fromV: 0,
    status: "", file: "", image: "", note: "", at: "",
    pend: null,
  };
}

/** Skill gọi trong "cách làm" bằng /tên. */
export const skillRefs = (how: string) => [...new Set([...how.matchAll(/(?:^|\s)\/([a-z0-9][\w:-]*)/gi)].map((m) => m[1]))];


/** Số phiên bản của một hộp (ít nhất 1 nếu đã có kết quả). */
export const versionCount = (s: LabStep) => s.versions.length || (s.file || s.image || s.status ? 1 : 0);

/** Tên một bản: "Concept gốc v3" (v chỉ hiện khi hộp có nhiều phiên bản). */
export function verName(lab: Pick<Lab, "steps">, id: string, v = 0, max = 28): string {
  const s = lab.steps.find((x) => x.id === id);
  if (!s) return id || "—";
  const n = v || s.versions.length;
  return `${s.title.slice(0, max)}${s.versions.length > 1 && n ? ` v${n}` : ""}`;
}

/** Ảnh / file của một bản (v = 0: mới nhất). */
export function versionOf(s: LabStep | undefined, v = 0): { image: string; file: string; note: string } {
  if (!s) return { image: "", file: "", note: "" };
  const x = v ? s.versions.find((q) => q.n === v) : undefined;
  return x ? { image: x.image, file: x.file, note: x.note } : { image: s.image, file: s.file, note: s.note };
}

/** ⚖️ đổi A/B khi vòng hiện tại đã có ý kiến: cất vòng đó vào lịch sử, mở vòng mới. Trả true nếu đã cất. */
export function archiveRound(c: LabStep): boolean {
  if (c.kind !== "compare" || !c.a || !c.b || (!c.aiPick && !c.pick)) return false;
  c.rounds = [...c.rounds, { a: c.a, av: c.av, b: c.b, bv: c.bv, aiPick: c.aiPick, aiWhy: c.aiWhy, pick: c.pick, pickBy: c.pickBy, at: c.at || new Date().toISOString() }];
  c.aiPick = "";
  c.aiWhy = "";
  c.pick = "";
  c.pickBy = "";
  c.at = "";
  return true;
}

/** Các 🧪 đã loại (vẽ mờ, ẩn được): đánh dấu loại, thua ở vòng so gần nhất có mặt, hoặc chặng đã 🔒 mà không phải bản chốt. */
export function droppedIds(lab: Pick<Lab, "steps" | "edges">): Set<string> {
  const out = new Set<string>();
  const last = new Map<string, "won" | "lost" | "tie">();
  for (const c of lab.steps.filter((s) => s.kind === "compare"))
    for (const r of [...c.rounds, { a: c.a, b: c.b, pick: c.pick }]) {
      if (!r.pick || !r.a || !r.b || r.a === r.b) continue;
      last.set(r.a, r.pick === "tie" ? "tie" : r.pick === "a" ? "won" : "lost");
      last.set(r.b, r.pick === "tie" ? "tie" : r.pick === "b" ? "won" : "lost");
    }
  const locks = lab.steps.filter((s) => s.kind === "lock" && s.state === "locked");
  for (const s of lab.steps) {
    if (s.kind !== "try") continue;
    if (s.dropped || last.get(s.id) === "lost") out.add(s.id);
    const g = goalOf(lab, s.id);
    if (g && locks.some((l) => l.from && l.from !== s.id && goalOf(lab, l.id)?.id === g.id)) out.add(s.id);
  }
  return out;
}

/** Các dòng thay đổi của một đề xuất (để hiện cho người duyệt). */
export function pendLines(s: LabStep): { field: string; from: string; to: string }[] {
  const p = s.pend;
  if (!p) return [];
  const out: { field: string; from: string; to: string }[] = [];
  if (p.done != null) out.push({ field: "Đạt khi", from: s.done, to: p.done });
  if (p.limit != null) out.push({ field: "Hạn mức cách thử", from: String(s.limit), to: String(p.limit) });
  if (p.command != null) out.push({ field: "Lệnh kiểm", from: s.command, to: p.command });
  if (p.retries != null) out.push({ field: "Số lần sửa khi trượt", from: String(s.retries), to: String(p.retries) });
  return out;
}

/** Áp đề xuất vào hộp (khi người đồng ý). */
export function applyPend(s: LabStep): void {
  const p = s.pend;
  if (!p) return;
  if (p.done != null) s.done = p.done;
  if (p.limit != null) s.limit = p.limit;
  if (p.command != null) s.command = p.command;
  if (p.retries != null) s.retries = p.retries;
  s.pend = null;
}

/** Độ "ngon" của một tree: số lượt chạy, số lượt đạt, chặng hay trượt nhất. */
export function treeStats(lab: Pick<Lab, "id" | "steps" | "edges">, runs: LabRun[]): { runs: number; pass: number; weak: string } {
  const mine = runs.filter((r) => r.labId === lab.id && r.state !== "stopped");
  const bad = new Map<string, number>();
  for (const r of mine) for (const s of r.stages) if (s.status === "fail" || s.status === "stuck") bad.set(s.goal, (bad.get(s.goal) ?? 0) + 1);
  const worst = [...bad.entries()].sort((a, b) => b[1] - a[1])[0];
  return { runs: mine.length, pass: mine.filter((r) => r.state === "done").length, weak: worst ? (lab.steps.find((s) => s.id === worst[0])?.title ?? "") : "" };
}

/** Các 🎯 đã 🔒 theo thứ tự (phần tree chạy theo được). */
export const lockedGoals = (lab: Pick<Lab, "steps" | "edges">) => goalsInOrder(lab).filter((g) => goalState(lab, g.id) === "locked");

/** Các hộp đang chờ người dùng (duyệt đổi tiêu chí, bấm A/B, chốt, tự làm, tắc), theo thứ tự hiển thị. */
export function waitingItems(lab: Pick<Lab, "steps">): { step: LabStep; label: string }[] {
  const st = lab.steps;
  return [
    ...st.filter((x) => x.pend).map((step) => ({ step, label: "duyệt đổi tiêu chí" })),
    ...st.filter((x) => x.kind === "compare" && x.aiPick && !x.pick).map((step) => ({ step, label: "bấm A/B" })),
    ...st.filter((x) => x.kind === "lock" && x.state === "proposed").map((step) => ({ step, label: "chốt?" })),
    ...st.filter((x) => x.kind === "try" && x.status === "wait").map((step) => ({ step, label: "bạn làm" })),
    ...st.filter((x) => x.kind === "stuck").map((step) => ({ step, label: "tắc" })),
  ];
}
