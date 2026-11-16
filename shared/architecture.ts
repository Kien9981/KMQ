import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Block families. Each draws in its own color and compiles to a different kind of step. */
export const BlockKind = z.enum(["input", "agent", "gate", "human", "kit", "output"]);
export type BlockKind = z.infer<typeof BlockKind>;

/** A block on the canvas. `type` points into BLOCKS; `config` holds that block's fields. */
export const Node = z.object({
  id: z.string(),
  type: z.string(),
  label: z.string(),
  x: z.number(),
  y: z.number(),
  config: z.record(z.string(), z.string()),
});
export type Node = z.infer<typeof Node>;

export const Edge = z.object({ from: z.string(), to: z.string() });
export type Edge = z.infer<typeof Edge>;

export const Architecture = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  nodes: z.array(Node),
  edges: z.array(Edge),
  /** Gọi được trong chat bằng /tên-skill. Rỗng/không có = tắt. */
  skill: z.string().optional(),
});
export type Architecture = z.infer<typeof Architecture>;

/** Pass/fail counts per block, from gate tests here and gate results the run agent logs. */
export const Trust = z.object({ passed: z.number(), failed: z.number(), humanFixes: z.number() });
export type Trust = z.infer<typeof Trust>;

export const Issue = z.object({ level: z.enum(["error", "warn"]), node: z.string().nullable(), message: z.string() });
export type Issue = z.infer<typeof Issue>;

const Overview = z.object({
  architectures: z.array(Architecture),
  /** archId → nodeId → counts */
  trust: z.record(z.string(), z.record(z.string(), Trust)),
  issues: z.record(z.string(), z.array(Issue)),
  runs: z.array(z.object({ id: z.string(), archId: z.string(), agentId: z.string(), at: z.string(), input: z.string() })),
  blender: z.string().nullable(),
  /** Every project and the architecture its new agents follow (null = none). */
  projects: z.array(z.object({ name: z.string(), path: z.string(), arch: z.string().nullable() })),
});
export type ArchOverview = z.infer<typeof Overview>;

export const GateReport = z.object({
  passed: z.boolean(),
  summary: z.string(),
  issues: z.array(z.object({ level: z.string(), object: z.string().nullable(), message: z.string() })),
  raw: z.string(),
});
export type GateReport = z.infer<typeof GateReport>;

export const archOverviewRpc = defineRpc({ name: "kmq.arch.overview", input: z.object({}), output: Overview });
export const archSaveRpc = defineRpc({ name: "kmq.arch.save", input: z.object({ arch: Architecture }), output: Overview });
export const archCreateRpc = defineRpc({
  name: "kmq.arch.create",
  input: z.object({ name: z.string(), template: z.string().nullable() }),
  output: z.object({ id: z.string(), overview: Overview }),
});
export const archDeleteRpc = defineRpc({ name: "kmq.arch.delete", input: z.object({ id: z.string() }), output: Overview });
/** Runs one gate block now on a file (e.g. Blender lint on a .blend). */
export const archTestGateRpc = defineRpc({
  name: "kmq.arch.test-gate",
  input: z.object({ archId: z.string(), nodeId: z.string(), file: z.string() }),
  output: GateReport,
});
/** The prompt a run would get, for a look before running. */
export const archPreviewRpc = defineRpc({
  name: "kmq.arch.preview",
  input: z.object({ archId: z.string(), input: z.string() }),
  output: z.object({ prompt: z.string() }),
});
/** Opens a chat that walks the architecture step by step with its gates. */
export const archRunRpc = defineRpc({
  name: "kmq.arch.run",
  input: z.object({ archId: z.string(), input: z.string(), provider: z.string().optional() }),
  output: z.object({ agentId: z.string() }),
});
/** Attach an architecture to a project: its new agents get the pipeline as instructions. */
export const archSetProjectRpc = defineRpc({
  name: "kmq.arch.set-project",
  input: z.object({ projectRoot: z.string(), archId: z.string().nullable() }),
  output: Overview,
});

/** The person fixed something a gate let through: counts against that block's trust. */
export const archHumanFixRpc = defineRpc({
  name: "kmq.arch.human-fix",
  input: z.object({ archId: z.string(), nodeId: z.string() }),
  output: Overview,
});

/** A field a block asks for. */
export interface Field {
  key: string;
  label: string;
  placeholder?: string;
  multiline?: boolean;
}

export interface BlockDef {
  type: string;
  kind: BlockKind;
  label: string;
  icon: string;
  /** What this step does, told to the run agent. */
  does: string;
  fields: Field[];
  defaults?: Record<string, string>;
  /** Pipeline order for 3D steps; a step reached before a lower one is flagged. */
  stage?: number;
}

const PROMPT: Field = { key: "note", label: "Dặn thêm cho agent", multiline: true, placeholder: "Không bắt buộc" };

/** The block palette. Shared so client and server agree on what each block means. */
export const BLOCKS: BlockDef[] = [
  { type: "input.concept", kind: "input", label: "Concept", icon: "🖼️", does: "Ảnh concept đầu vào (đường dẫn người dùng đưa khi chạy).", fields: [PROMPT] },
  { type: "kit.library", kind: "kit", label: "Thư viện chi tiết", icon: "🧩", does: "Thư viện chi tiết đã duyệt. Dùng lại chi tiết có sẵn thay vì dựng mới.", fields: [{ key: "json", label: "File kit .json", placeholder: "E:/CV_Puzzle/Kit/xe1/xe1.json" }], defaults: { json: "E:/CV_Puzzle/Kit/xe1/xe1.json" } },
  { type: "agent.split", kind: "agent", label: "Tách bộ phận", icon: "✂️", stage: 1, does: "Đọc concept, liệt kê bộ phận (tên, đối xứng, bộ phận chuyển động), đánh dấu cái nào có sẵn trong thư viện chi tiết, cái nào phải dựng mới.", fields: [PROMPT] },
  { type: "agent.model", kind: "agent", label: "Dựng mesh", icon: "🧱", stage: 2, does: "Dựng mesh midpoly cho các bộ phận mới trong Blender (Blender MCP), cặp _high/_low nếu cần bake. Dùng skill game-ready-mesh.", fields: [PROMPT] },
  { type: "agent.assemble", kind: "agent", label: "Lắp ráp", icon: "🔩", stage: 3, does: "Lắp chi tiết thư viện và bộ phận mới theo bố cục concept, lặp/đối xứng chính xác, đặt pivot đúng trục quay.", fields: [PROMPT] },
  { type: "agent.uv", kind: "agent", label: "UV", icon: "🗺️", stage: 4, does: "UV unwrap, phần đối xứng dùng chung UV, texel density đều, đủ padding.", fields: [PROMPT] },
  { type: "agent.bake", kind: "agent", label: "Bake", icon: "🔥", stage: 5, does: "Bake normal/AO/curvature từ _high sang _low trong Substance Painter (substance-painter MCP).", fields: [PROMPT] },
  { type: "agent.paint", kind: "agent", label: "Vẽ tay (Substance)", icon: "🎨", stage: 6, does: "Vẽ tay stylized trong Substance Painter theo concept, dùng smart material của team. Dùng skill substance-painter-stylized.", fields: [PROMPT] },
  { type: "agent.unity", kind: "agent", label: "Xuất Unity", icon: "🎮", stage: 7, does: "Xuất FBX + texture sang Unity (skill export_hoidz), gán material, đặt vào scene xem Game View.", fields: [PROMPT] },
  { type: "agent.custom", kind: "agent", label: "Bước tuỳ chỉnh", icon: "🤖", does: "Việc ghi trong phần dặn thêm.", fields: [{ ...PROMPT, label: "Việc cần làm", placeholder: "Mô tả việc" }] },
  { type: "gate.mesh_lint", kind: "gate", label: "Lint mesh/UV", icon: "🔍", does: "Chạy script lint Blender: tam giác, texel density, UV, material tạm, cặp high/low.", fields: [{ key: "profile", label: "Bộ ngưỡng", placeholder: "midpoly_handpaint" }, { key: "retries", label: "Số lần tự sửa tối đa", placeholder: "3" }], defaults: { profile: "midpoly_handpaint", retries: "3" } },
  { type: "gate.render", kind: "gate", label: "So render với concept", icon: "📸", does: "Render 4 góc (trước, sau, trái, 3/4 từ trên), đặt cạnh concept, tự chấm hình khối/bố cục/màu chủ đạo theo thang 1-10, dưới ngưỡng thì sửa.", fields: [{ key: "min", label: "Điểm tối thiểu (1-10)", placeholder: "7" }, { key: "retries", label: "Số lần tự sửa tối đa", placeholder: "2" }], defaults: { min: "7", retries: "2" } },
  { type: "gate.unity", kind: "gate", label: "Kiểm tra Unity", icon: "✅", does: "Import vào Unity, đọc console không có lỗi, chụp Game View.", fields: [{ key: "retries", label: "Số lần tự sửa tối đa", placeholder: "2" }], defaults: { retries: "2" } },
  { type: "gate.command", kind: "gate", label: "Lệnh kiểm tra", icon: "⌨️", does: "Chạy một lệnh; mã thoát 0 là đạt.", fields: [{ key: "command", label: "Lệnh", placeholder: "python check.py {file}" }, { key: "retries", label: "Số lần tự sửa tối đa", placeholder: "3" }], defaults: { retries: "3" } },
  { type: "human.review", kind: "human", label: "Người duyệt", icon: "👤", does: "DỪNG, gửi ảnh và tóm tắt cho người dùng, chờ họ duyệt hoặc góp ý.", fields: [{ key: "what", label: "Duyệt cái gì", placeholder: "Danh sách bộ phận" }] },
  { type: "output.asset", kind: "output", label: "Asset hoàn thành", icon: "📦", does: "Lưu kết quả cuối, báo đường dẫn file.", fields: [{ key: "dir", label: "Thư mục lưu", placeholder: "E:/CV_Puzzle/Run7" }] },
];

export const blockDef = (type: string): BlockDef | undefined => BLOCKS.find((b) => b.type === type);

/** Starting layouts offered when creating an architecture. */
export const TEMPLATES = [
  { id: "midpoly_handpaint", label: "Prop midpoly vẽ tay nhiều bộ phận" },
  { id: "blank", label: "Trống" },
] as const;
