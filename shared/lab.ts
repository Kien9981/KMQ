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

/** input = hộp đầu vào (chỉ nốt phải); step = một việc; output = hộp đầu ra (chỉ nốt trái), mỗi hộp một kết quả thử. */
export const StepKind = z.enum(["input", "step", "output"]);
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
});
export type LabStep = z.infer<typeof LabStep>;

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
});
export type Lab = z.infer<typeof Lab>;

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
