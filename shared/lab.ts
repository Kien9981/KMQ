import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Thử nghiệm: tìm workflow trước khi xây kiến trúc.
 * Một thử nghiệm là một ĐỒ THỊ hộp nối dây: hộp Đầu vào (có sẵn) → các hộp việc → hộp Đầu ra.
 * Một hộp nối sang 2 hộp = rẽ nhánh; 2 hộp nối vào 1 hộp = 2 việc trước chạy song song, xong cả hai mới làm tiếp.
 * Mỗi hộp Đầu ra là một kết quả sẽ chạy thử: lượt chạy làm mọi hộp dẫn tới nó.
 */
export const StepMode = z.enum(["fixed", "free"]);
export type StepMode = z.infer<typeof StepMode>;

/** input = hộp đầu vào (chỉ nốt phải); step = một việc; output = hộp đầu ra (chỉ nốt trái), mỗi hộp một kết quả thử.
 *  Hộp kiểm (vòng phản hồi của workflow tự động):
 *  gate = cổng kiểm máy đo được (lint, lệnh, số liệu), trượt thì quay lại hộp trước sửa;
 *  judge = chấm điểm theo tiêu chí (eval), một agent KHÁC người làm chấm, dưới ngưỡng thì quay lại sửa;
 *  review = người duyệt, dừng chờ bạn ở điểm quyết định. */
export const StepKind = z.enum(["input", "step", "gate", "judge", "review", "output"]);
export type StepKind = z.infer<typeof StepKind>;

export const LabStep = z.object({
  id: z.string(),
  kind: StepKind,
  /** Vị trí trên canvas. */
  x: z.number(),
  y: z.number(),
  title: z.string(),
  /** Agent chịu trách nhiệm bước: Claude, Codex, hoặc Bạn (người làm tay). */
  agent: z.string(),
  /** App/công cụ agent điều khiển trong bước (Tripo, Blender…). Rỗng = chỉ agent. */
  tools: z.array(z.string()),
  /** fixed: làm đúng cách ghi; free: chỉ có mục tiêu, AI tự chọn cách và công cụ. */
  mode: StepMode,
  how: z.string(),
  /** Số lần tự sửa tối đa trong bước (vòng lặp). 0 = không lặp. */
  retries: z.number(),
  /** Dừng cho người xem kết quả bước này. */
  review: z.boolean(),
  /** Hộp chấm điểm: điểm tối thiểu để qua (1-10). */
  min: z.number().default(7),
});
export type LabStep = z.infer<typeof LabStep>;

/** Luật / bài học rút ra khi chạy thử: agent nào chạy workflow cũng phải theo. */
export const LabRule = z.object({ id: z.string(), text: z.string(), at: z.string(), by: z.string() });
export type LabRule = z.infer<typeof LabRule>;

export const LabEdge = z.object({ from: z.string(), to: z.string() });
export type LabEdge = z.infer<typeof LabEdge>;

export const Lab = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  /** Mục tiêu chung, tiêu chí đạt. */
  goal: z.string(),
  /** Cũ: đường dẫn ảnh concept gắn sẵn. Không dùng nữa (thay bằng `concept`), giữ để đọc dữ liệu cũ. */
  input: z.string().default(""),
  /** Có ảnh concept gốc: chat chạy thử sẽ hỏi người dùng gửi ảnh ngay trong chat trước khi làm. */
  concept: z.boolean().default(false),
  /** Project được gán (đường dẫn gốc). Rỗng = chưa gán, chạy trong thư mục mặc định của KMQ. */
  project: z.string().default(""),
  /** "auto": kết quả vào thư mục "output" ở gốc project (tự tạo); "custom": vào `dir`. */
  dirMode: z.enum(["auto", "custom"]).default("auto"),
  /** Thư mục kết quả tự chọn (chỉ dùng khi dirMode = "custom"). */
  dir: z.string(),
  /** Danh mục công cụ để gắn vào bước. */
  tools: z.array(z.string()),
  steps: z.array(LabStep),
  /** Dây nối: from (nốt phải) → to (nốt trái). */
  edges: z.array(LabEdge),
  /** Gọi được trong chat bằng /tên-skill. Rỗng = tắt. */
  skill: z.string(),
  /** Tiêu chí hoàn thành: danh sách điều kiện đo được, mỗi dòng một điều. */
  done: z.string().default(""),
  /** Luật & bài học: chat thảo luận chốt được gì thì ghi vào đây. */
  rules: z.array(LabRule).default([]),
  /** Phiên bản, tăng mỗi lần lưu: bảng rời biết khi nào chat vừa sửa tree. */
  rev: z.number().default(0),
});
export type Lab = z.infer<typeof Lab>;

/** Một lần sửa tree (bởi bạn trên bảng hoặc bởi chat), kèm bản trước để hoàn tác. */
export const LabChange = z.object({ at: z.string(), by: z.string(), summary: z.string(), rev: z.number() });
export type LabChange = z.infer<typeof LabChange>;

export const StepStatus = z.enum(["ok", "retry", "fail", "skip"]);
export type StepStatus = z.infer<typeof StepStatus>;

/** Một dòng agent ghi sau mỗi bước. */
export const StepResult = z.object({
  run: z.string(),
  step: z.string(),
  status: StepStatus,
  attempts: z.number(),
  score: z.number().nullable(),
  note: z.string(),
  image: z.string().nullable(),
  at: z.string(),
});
export type StepResult = z.infer<typeof StepResult>;

export const LabRun = z.object({
  id: z.string(),
  labId: z.string(),
  /** Hộp đầu ra (hoặc lá) của nhánh đã chạy. */
  leaf: z.string(),
  agentId: z.string(),
  at: z.string(),
  input: z.string(),
  /** Chạy lại từ bước này, dùng kết quả các bước trước từ lượt `reuse`. */
  from: z.string().nullable(),
  reuse: z.string().nullable(),
  /** Điểm người chấm (1-10) và nhận xét. */
  score: z.number().nullable(),
  comment: z.string(),
  dir: z.string(),
  label: z.string(),
});
export type LabRun = z.infer<typeof LabRun>;

/** Tổng hợp một bước qua mọi lượt chạy: cái này tô màu bản đồ điểm yếu. */
export const StepHeat = z.object({
  ok: z.number(),
  retry: z.number(),
  fail: z.number(),
  attempts: z.number(),
  score: z.number().nullable(),
  last: StepResult.nullable(),
});
export type StepHeat = z.infer<typeof StepHeat>;

const Overview = z.object({
  labs: z.array(Lab),
  runs: z.array(LabRun),
  /** labId → stepId → heat */
  heat: z.record(z.string(), z.record(z.string(), StepHeat)),
  /** runId → kết quả từng bước */
  results: z.record(z.string(), z.array(StepResult)),
  providers: z.array(z.string()),
  /** "Ai làm": Claude, Codex, mọi provider khác đang bật trong Paseo (vd DeepSeek), và Bạn. */
  agents: z.array(z.object({ id: z.string(), color: z.string(), hint: z.string() })).default([]),
  /** labId → thư mục kết quả thật sẽ dùng (đã tính chế độ auto/custom). */
  outDirs: z.record(z.string(), z.string()).default({}),
  /** Project trong Paseo, để gán thử nghiệm. */
  projects: z.array(z.object({ name: z.string(), path: z.string() })).default([]),
  /** labId → các lần sửa gần nhất (mới nhất trước). */
  changes: z.record(z.string(), z.array(LabChange)).default({}),
});
export type LabOverview = z.infer<typeof Overview>;

export const labOverviewRpc = defineRpc({ name: "kmq.lab.overview", input: z.object({}), output: Overview });
export const labSaveRpc = defineRpc({ name: "kmq.lab.save", input: z.object({ lab: Lab }), output: Overview });
export const labCreateRpc = defineRpc({
  name: "kmq.lab.create",
  input: z.object({ name: z.string(), template: z.string().nullable() }),
  output: z.object({ id: z.string(), overview: Overview }),
});
/** Gán các thử nghiệm vào một project (bảng Project): lab trong danh sách gán vào project này, lab khác đang ở project này thì gỡ. */
/** Gán MỘT thử nghiệm vào project (từ khung Mục tiêu). Lưu thường (labSaveRpc) không đổi project, tránh ghi đè lẫn nhau. */
export const labMoveRpc = defineRpc({ name: "kmq.lab.move", input: z.object({ labId: z.string(), project: z.string() }), output: Overview });
export const labSetProjectRpc = defineRpc({
  name: "kmq.lab.set-project",
  input: z.object({ projectRoot: z.string(), labIds: z.array(z.string()) }),
  output: Overview,
});
export const labDeleteRpc = defineRpc({ name: "kmq.lab.delete", input: z.object({ id: z.string() }), output: Overview });
/** Chạy song song mỗi lá một chat. `from` = chạy lại từ bước đó, dùng lại kết quả lượt `reuse`. */
export const labRunRpc = defineRpc({
  name: "kmq.lab.run",
  input: z.object({
    labId: z.string(),
    leaves: z.array(z.string()),
    input: z.string(),
    provider: z.string(),
    from: z.string().nullable(),
    reuse: z.string().nullable(),
  }),
  output: z.object({ agentIds: z.array(z.string()), overview: Overview }),
});
export const labPreviewRpc = defineRpc({
  name: "kmq.lab.preview",
  input: z.object({ labId: z.string(), leaf: z.string() }),
  output: z.object({ prompt: z.string() }),
});
export const labScoreRpc = defineRpc({
  name: "kmq.lab.score",
  input: z.object({ runId: z.string(), score: z.number().nullable(), comment: z.string() }),
  output: Overview,
});
/** Nhánh gần đạt → kiến trúc (các bước thành khối, xếp theo làn công cụ). */
export const labPromoteRpc = defineRpc({
  name: "kmq.lab.promote",
  input: z.object({ labId: z.string(), leaf: z.string(), name: z.string() }),
  output: z.object({ archId: z.string() }),
});
/** Nhờ AI tạo hoặc sửa đồ thị theo prompt. Trả về lab mới (chưa lưu) và lời giải thích. */
export const labAiRpc = defineRpc({
  name: "kmq.lab.ai",
  input: z.object({ lab: Lab, prompt: z.string() }),
  output: z.object({ lab: Lab, reply: z.string() }),
});
/** Phiên bản mọi tree (rẻ, gọi liên tục): đổi là tải lại để bảng rời thấy ngay chat vừa sửa. */
export const labRevsRpc = defineRpc({ name: "kmq.lab.revs", input: z.object({}), output: z.object({ revs: z.record(z.string(), z.number()) }) });
/** Chat nào đang gắn với tree nào (bảng rời cạnh chat). labId null = gỡ. */
export const labLinkRpc = defineRpc({
  name: "kmq.lab.link",
  input: z.object({ agentId: z.string(), labId: z.string().nullable() }),
  output: z.object({ labId: z.string().nullable() }),
});
export const labLinkedRpc = defineRpc({ name: "kmq.lab.linked", input: z.object({ agentId: z.string() }), output: z.object({ labId: z.string().nullable() }) });
/** Hoàn tác một lần sửa (về đúng bản trước lần sửa đó). */
export const labRevertRpc = defineRpc({ name: "kmq.lab.revert", input: z.object({ labId: z.string(), rev: z.number() }), output: Overview });
/** Tiến độ đang làm trên một tree (chat báo hoặc bạn đánh dấu tay): bước đang làm và các bước đã xong.
 *  Lưu riêng, không tăng phiên bản tree và không vào lịch sử sửa. */
export const ChatProgress = z.object({
  active: z.array(z.string()).default([]),
  passed: z.array(z.string()).default([]),
  /** Tên hiện trên đồ thị: tên chat, hoặc "Bạn". */
  label: z.string().default(""),
  at: z.string().default(""),
});
export type ChatProgress = z.infer<typeof ChatProgress>;
export const LabProgress = z.object({
  /** Gộp mọi chat: bước đang làm / đã xong. */
  active: z.array(z.string()).default([]),
  passed: z.array(z.string()).default([]),
  /** Ai báo lần cuối: "Bạn" hoặc "chat: …". */
  by: z.string().default(""),
  at: z.string().default(""),
  /** Tiến độ riêng từng chat (agentId → …): nhiều chat chạy các nhánh khác nhau cùng lúc thì mỗi chat một vòng sáng. */
  chats: z.record(z.string(), ChatProgress).default({}),
});
export type LabProgress = z.infer<typeof LabProgress>;
export const ProgressStatus = z.enum(["doing", "done", "clear", "reset"]);
const ProgressMap = z.object({ progress: z.record(z.string(), LabProgress) });
export const labProgressRpc = defineRpc({ name: "kmq.lab.progress", input: z.object({}), output: ProgressMap });
export const labSetProgressRpc = defineRpc({
  name: "kmq.lab.progress.set",
  input: z.object({ labId: z.string(), step: z.string().nullable(), status: ProgressStatus }),
  output: ProgressMap,
});

/** Mở thư mục (hoặc thư mục chứa file) trong Explorer. */
export const labRevealRpc = defineRpc({ name: "kmq.lab.reveal", input: z.object({ path: z.string() }), output: z.object({ ok: z.boolean() }) });

/** Ai thực sự làm bước: agent điều khiển công cụ, hoặc người. */
export const AGENTS = [
  { id: "Claude", color: "#F97316", hint: "Claude điều khiển công cụ" },
  { id: "Codex", color: "#0EA5E9", hint: "Codex điều khiển công cụ" },
  { id: "Bạn", color: "#F43F5E", hint: "Bạn tự làm tay, agent chờ" },
] as const;
/** Màu cho agent mới (provider thêm sau): chọn theo tên để mỗi agent luôn cùng một màu. */
const EXTRA_COLORS = ["#10B981", "#EAB308", "#8B5CF6", "#14B8A6", "#EC4899", "#84CC16"];
export const agentColor = (a: string) => {
  const known = AGENTS.find((x) => x.id === a)?.color;
  if (known) return known;
  let h = 0;
  for (const ch of a) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return EXTRA_COLORS[h % EXTRA_COLORS.length];
};

export const DEFAULT_TOOLS = ["Tripo", "Blender", "Substance Painter", "Unity", "Photoshop", "ComfyUI", "ArmorPaint"];

export const LAB_TEMPLATES = [
  { id: "xe02", label: "3 option xe02 (có sẵn kết quả)" },
  { id: "blank", label: "Trống" },
] as const;

export const inputOf = (lab: Pick<Lab, "steps">) => lab.steps.find((s) => s.kind === "input");
/** Hộp đầu ra: mỗi hộp là một kết quả sẽ chạy thử. */
export const outputsOf = (steps: LabStep[]) => steps.filter((s) => s.kind === "output");
export const parentsOf = (lab: Pick<Lab, "edges">, id: string) => lab.edges.filter((e) => e.to === id).map((e) => e.from);
export const childrenOf = (lab: Pick<Lab, "edges">, id: string) => lab.edges.filter((e) => e.from === id).map((e) => e.to);

/** id và mọi hộp dẫn tới nó (ngược dây). */
export function upstream(lab: Pick<Lab, "edges">, id: string): Set<string> {
  const out = new Set([id]);
  const stack = [id];
  while (stack.length) for (const p of parentsOf(lab, stack.pop()!)) if (!out.has(p)) out.add(p), stack.push(p);
  return out;
}

/** Nối a → b có tạo vòng không (b đã dẫn tới a). */
export const makesCycle = (lab: Pick<Lab, "edges">, a: string, b: string) => a === b || upstream(lab, a).has(b);

/** Các hộp việc cần làm để ra đầu ra id, theo thứ tự làm được (hộp trước làm trước), kể cả hộp đầu ra; bỏ hộp đầu vào. */
export function flowTo(lab: Pick<Lab, "steps" | "edges">, id: string): LabStep[] {
  const need = upstream(lab, id);
  const steps = lab.steps.filter((s) => need.has(s.id));
  const done = new Set<string>();
  const out: LabStep[] = [];
  let left = steps;
  while (left.length) {
    const ready = left.filter((s) => parentsOf(lab, s.id).every((p) => done.has(p) || !need.has(p)));
    if (!ready.length) break; // vòng: bỏ phần còn lại
    ready.sort((a, b) => a.y - b.y);
    for (const r of ready) done.add(r.id), out.push(r);
    left = left.filter((s) => !done.has(s.id));
  }
  return out.filter((s) => s.kind !== "input");
}

/** Skill gọi trong "cách làm" bằng /tên. */
export const skillRefs = (how: string) => [...new Set([...how.matchAll(/(?:^|\s)\/([a-z0-9][\w:-]*)/gi)].map((m) => m[1]))];

/** "Kiến trúc xe pháo" → "kmq-kien-truc-xe-phao" */
export function skillSlug(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `kmq-${base || "workflow"}`;
}

// ---------- hộp thẻ & độ chín của workflow ----------

/** Hộp kiểm: chặn kết quả xấu đi tiếp, trượt thì quay lại hộp trước sửa. */
export const isCheck = (k: StepKind) => k === "gate" || k === "judge" || k === "review";
/** Hộp làm việc (hộp việc + hộp kiểm): có agent, cách làm. */
export const isWork = (k: StepKind) => k === "step" || isCheck(k);

/** Mỗi loại hộp: biểu tượng, màu, nghĩa. Dùng chung cho canvas, bảng rời và hướng dẫn agent. */
export const KINDS: Record<StepKind, { icon: string; label: string; color: string; hint: string; how: string }> = {
  input: { icon: "📥", label: "Đầu vào", color: "#3B82F6", hint: "Mục tiêu + concept đi vào workflow.", how: "" },
  step: { icon: "▭", label: "Hộp việc", color: "#A855F7", hint: "Một việc agent (hoặc bạn) làm, có công cụ và cách làm.", how: "Làm thế nào, thông số… gõ / để gọi skill" },
  gate: {
    icon: "🚦",
    label: "Cổng kiểm",
    color: "#F59E0B",
    hint: "Kiểm bằng máy, đo được, không cảm tính: lint mesh/UV, đếm tris, lệnh trả mã 0, console Unity sạch. Trượt → quay lại hộp trước sửa.",
    how: "vd: chạy lint midpoly_handpaint; tris ≤ 8000; không UV chồng; console Unity 0 lỗi",
  },
  judge: {
    icon: "⚖️",
    label: "Chấm điểm",
    color: "#06B6D4",
    hint: "Một agent KHÁC người làm chấm theo tiêu chí (rubric), có ảnh so concept. Dưới ngưỡng → quay lại sửa.",
    how: "Tiêu chí chấm, vd: hình khối 40%, tỉ lệ bánh 20%, màu chủ đạo 20%, chất sơn mờ 20%",
  },
  review: { icon: "👤", label: "Người duyệt", color: "#F43F5E", hint: "Dừng chờ bạn ở điểm quyết định (chọn hướng, tốn credit, giao hàng).", how: "Bạn cần xem gì, quyết định gì" },
  output: { icon: "🎯", label: "Đầu ra", color: "#22C55E", hint: "Mỗi hộp là một kết quả sẽ chạy thử, so với concept.", how: "vd: FBX + texture 2K, ảnh Game View cạnh concept" },
};

export interface MaturityItem {
  id: string;
  ok: boolean;
  title: string;
  /** Vì sao cần (một câu). */
  why: string;
  /** Còn thiếu gì cụ thể. */
  todo: string;
}

/**
 * Workflow tự động "xịn" = chạy nhiều lần vẫn ra kết quả đạt mà không cần người đỡ.
 * Đủ các mảnh: mục tiêu + tiêu chí đo được, mỗi việc có vòng kiểm (cổng máy / chấm điểm bởi agent khác)
 * kèm tự sửa, cách làm đóng gói thành skill, luật/bài học ghi lại sau mỗi lần hỏng, người chỉ duyệt ở
 * điểm quyết định, và số liệu chạy thật chứng minh ổn định.
 */
export function maturity(lab: Lab, heat: Record<string, StepHeat> = {}, runs: number = 0): { items: MaturityItem[]; level: string; score: number } {
  const work = lab.steps.filter((s) => s.kind === "step");
  const checkAfter = (id: string) => {
    // Có hộp kiểm nằm sau hộp việc này (trực tiếp hoặc qua hộp việc khác trước khi tới đầu ra) không.
    const seen = new Set<string>();
    const stack = childrenOf(lab, id);
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c)) continue;
      seen.add(c);
      const st = lab.steps.find((x) => x.id === c);
      if (!st) continue;
      if (st.kind === "gate" || st.kind === "judge") return true;
      if (st.kind === "step") continue; // việc kế tiếp không kiểm hộ
      stack.push(...childrenOf(lab, c));
    }
    return false;
  };
  const unchecked = work.filter((s) => s.agent !== "Bạn" && !checkAfter(s.id));
  const judges = lab.steps.filter((s) => s.kind === "judge");
  const selfJudge = judges.filter((j) => parentsOf(lab, j.id).some((p) => lab.steps.find((x) => x.id === p)?.agent === j.agent));
  const noRetry = lab.steps.filter((s) => (s.kind === "gate" || s.kind === "judge") && !s.retries);
  const noSkill = work.filter((s) => s.agent !== "Bạn" && s.mode === "fixed" && !skillRefs(s.how).length);
  const humans = work.filter((s) => s.agent === "Bạn");
  const reviews = lab.steps.filter((s) => s.kind === "review" || (s.kind === "step" && s.review));
  const outs = outputsOf(lab.steps);
  const maxReviewsPerBranch = Math.max(0, ...outs.map((o) => flowTo(lab, o.id).filter((s) => s.kind === "review" || (s.kind === "step" && s.review)).length));
  const ran = Object.entries(heat).filter(([id]) => lab.steps.some((s) => s.id === id));
  const red = ran.filter(([, h]) => h.ok + h.retry + h.fail > 0 && h.fail / (h.ok + h.retry + h.fail) >= 0.5).map(([id]) => lab.steps.find((s) => s.id === id)!.title);
  const okOut = outs.filter((o) => heat[o.id] && heat[o.id].ok + heat[o.id].retry > 0 && (heat[o.id].score ?? 10) >= 7);
  const names = (xs: { title: string }[]) => xs.slice(0, 4).map((x) => `"${x.title}"`).join(", ") + (xs.length > 4 ? ` +${xs.length - 4}` : "");
  const items: MaturityItem[] = [
    { id: "goal", ok: !!lab.goal.trim() && lab.done.split("\n").filter((l) => l.trim()).length >= 2, title: "Mục tiêu + tiêu chí hoàn thành đo được", why: "Không có thước đo thì agent tự cho là đạt.", todo: lab.goal.trim() ? "Ghi ít nhất 2 tiêu chí đo được ở ô Tiêu chí hoàn thành." : "Ghi mục tiêu và tiêu chí hoàn thành." },
    { id: "loop", ok: work.length > 0 && !unchecked.length, title: "Mỗi hộp việc có vòng kiểm phía sau", why: "Cổng kiểm 🚦 hoặc chấm điểm ⚖️ bắt lỗi ngay ở bước đó, không để lỗi trôi tới cuối.", todo: work.length ? `Thêm 🚦/⚖️ sau: ${names(unchecked)}` : "Chưa có hộp việc." },
    { id: "gate", ok: lab.steps.some((s) => s.kind === "gate"), title: "Có cổng kiểm bằng máy (lint)", why: "Kiểm bằng script/số liệu thì lặp lại được và không nể nang như AI tự chấm.", todo: "Thêm ít nhất một 🚦 Cổng kiểm (lint mesh/UV, đếm tris, console Unity…)." },
    { id: "judge", ok: judges.length > 0 && !selfJudge.length, title: "Người chấm khác người làm", why: "Agent tự chấm bài mình thường chấm cao (xe02: tự chấm 7.5–8, thật là chưa đạt).", todo: judges.length ? `Đổi agent chấm ở: ${names(selfJudge)}` : "Thêm ⚖️ Chấm điểm, chọn agent khác người làm (vd Codex chấm Claude)." },
    { id: "retry", ok: !noRetry.length && lab.steps.some((s) => s.kind === "gate" || s.kind === "judge"), title: "Trượt kiểm thì tự sửa có giới hạn", why: "Vòng tự sửa ≤ N lần biến lỗi nhỏ thành tự khỏi, giới hạn để không đốt credit vô hạn.", todo: noRetry.length ? `Đặt số lần tự sửa ở: ${names(noRetry)}` : "Cần có hộp kiểm trước." },
    { id: "skill", ok: work.length > 0 && noSkill.length <= Math.floor(work.length / 3), title: "Cách làm đóng gói thành skill", why: "Skill giữ cách làm đã chốt, chạy lần nào cũng như nhau, sửa một chỗ là mọi workflow theo.", todo: noSkill.length ? `Gắn /skill hoặc chuyển sang tự do cho: ${names(noSkill)}` : "" },
    { id: "rules", ok: lab.rules.length >= 1, title: "Có luật & bài học từ lần chạy trước", why: "Mỗi lần hỏng ghi thành luật thì lần sau agent không lặp lại.", todo: "Ghi ít nhất 1 luật/bài học (trong chat nói: \"ghi bài học này vào test tree\")." },
    { id: "human", ok: maxReviewsPerBranch <= 2 && humans.length === 0, title: "Người chỉ duyệt ở điểm quyết định", why: "Càng ít chỗ phải chờ bạn, workflow càng tự động.", todo: [humans.length ? `Bạn đang tự làm: ${names(humans)}` : "", maxReviewsPerBranch > 2 ? `Một nhánh đang dừng duyệt ${maxReviewsPerBranch} lần, giữ ≤ 2` : ""].filter(Boolean).join(". ") },
    { id: "proof", ok: runs >= 3 && okOut.length > 0 && !red.length, title: "Chạy thật ≥ 3 lượt, có đầu ra đạt, không còn bước đỏ", why: "Workflow xịn là được chứng minh bằng số liệu, không phải bằng sơ đồ đẹp.", todo: [runs < 3 ? `Mới ${runs} lượt chạy` : "", !okOut.length ? "chưa đầu ra nào đạt ≥7đ" : "", red.length ? `bước đỏ: ${red.slice(0, 3).join(", ")}` : ""].filter(Boolean).join(", ") },
  ];
  const n = items.filter((i) => i.ok).length;
  const score = Math.round((n / items.length) * 100);
  const level = score >= 90 ? "Tự động xịn" : score >= 65 ? "Bán tự động" : score >= 35 ? "Có khung" : "Thử nghiệm";
  return { items, level, score };
}
