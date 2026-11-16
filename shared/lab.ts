import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Thử nghiệm: tìm workflow trước khi xây kiến trúc.
 * Một thử nghiệm là một CÂY các bước. Đi từ gốc xuống một lá là một workflow; các nhánh dùng chung
 * phần đầu, nên muốn thử cách khác chỉ cần mọc nhánh mới từ bước tốt nhất.
 */
export const StepMode = z.enum(["fixed", "free"]);
export type StepMode = z.infer<typeof StepMode>;

export const LabStep = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  title: z.string(),
  /** Làn = công cụ/app làm bước này (Codex, Tripo, Blender…). */
  lane: z.string(),
  /** fixed: làm đúng cách ghi; free: chỉ có mục tiêu, AI tự chọn cách và công cụ. */
  mode: StepMode,
  how: z.string(),
  /** Số lần tự sửa tối đa trong bước (vòng lặp). 0 = không lặp. */
  retries: z.number(),
  /** Dừng cho người xem kết quả bước này. */
  review: z.boolean(),
});
export type LabStep = z.infer<typeof LabStep>;

export const Lab = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  /** Mục tiêu chung, tiêu chí đạt. */
  goal: z.string(),
  /** Ảnh concept / đầu vào mặc định. */
  input: z.string(),
  /** Thư mục chứa kết quả các lượt chạy. */
  dir: z.string(),
  lanes: z.array(z.string()),
  steps: z.array(LabStep),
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
  /** Lá của nhánh đã chạy. */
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
});
export type LabOverview = z.infer<typeof Overview>;

export const labOverviewRpc = defineRpc({ name: "kmq.lab.overview", input: z.object({}), output: Overview });
export const labSaveRpc = defineRpc({ name: "kmq.lab.save", input: z.object({ lab: Lab }), output: Overview });
export const labCreateRpc = defineRpc({
  name: "kmq.lab.create",
  input: z.object({ name: z.string(), template: z.string().nullable() }),
  output: z.object({ id: z.string(), overview: Overview }),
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

export const DEFAULT_LANES = ["Bạn", "Claude", "Codex", "Tripo", "Blender", "Painter", "Unity", "AI tự chọn"];

export const LAB_TEMPLATES = [
  { id: "xe02", label: "3 option xe02 (có sẵn kết quả)" },
  { id: "blank", label: "Trống" },
] as const;

/** Đường từ gốc xuống bước id. */
export function pathTo(steps: LabStep[], id: string): LabStep[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out: LabStep[] = [];
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return out;
}

export const childrenOf = (steps: LabStep[], id: string | null) => steps.filter((s) => s.parent === id);
export const leavesOf = (steps: LabStep[]) => steps.filter((s) => !steps.some((c) => c.parent === s.id));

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
