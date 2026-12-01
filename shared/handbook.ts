import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Mã nhóm "Cách làm việc": luôn đứng đầu sổ tay, không xoá được. */
export const WAY_ID = "cach-lam-viec";

/** Phần KMQ tự điền vào trang chi tiết, để không phải gõ tay thứ máy tự biết. */
export const AutoKind = z.enum(["none", "mcp", "blender"]);
export type AutoKind = z.infer<typeof AutoKind>;

export const Target = z.enum(["all", "claude", "codex"]);
export type Target = z.infer<typeof Target>;

/**
 * Một nhóm việc trong sổ tay. Dòng tóm tắt vào đầu mọi chat; trang chi tiết (file .md) chỉ đọc khi cần.
 */
export const Group = z.object({
  id: z.string(),
  icon: z.string(),
  name: z.string(),
  /** Một-hai câu: dùng gì, luật bắt buộc. Chat nào cũng thấy. */
  summary: z.string(),
  /** Trang chi tiết (markdown). Chỉ đọc khi việc cần. */
  detail: z.string(),
  auto: AutoKind,
  /** Trống = mọi project. */
  projects: z.array(z.string()),
  target: Target,
  on: z.boolean(),
});
export type Group = z.infer<typeof Group>;

/** Điều chat đề xuất ghi nhớ, chờ người dùng duyệt. */
export const Suggestion = z.object({
  id: z.string(),
  group: z.string(),
  text: z.string(),
  from: z.string(),
  at: z.string(),
});
export type Suggestion = z.infer<typeof Suggestion>;

/** Bản nháp trang chi tiết do AI soạn (nút "AI điền hộ"); người dùng xem rồi mới dùng. */
export const Draft = z.object({
  group: z.string(),
  state: z.enum(["running", "done", "error"]),
  text: z.string(),
  error: z.string(),
  at: z.string(),
  agentId: z.string(),
});
export type Draft = z.infer<typeof Draft>;

const Overview = z.object({
  groups: z.array(Group),
  suggestions: z.array(Suggestion),
  drafts: z.array(Draft),
  /** Đoạn một chat mới (Claude, project bất kỳ không có nhóm riêng) sẽ thấy. */
  preview: z.string(),
  /** Ngưỡng ký tự nên giữ dưới. */
  limit: z.number(),
  dir: z.string(),
  projects: z.array(z.object({ name: z.string(), path: z.string() })),
  /** MCP/skill mà dòng tóm tắt nhắc tới nhưng máy này không có, theo mã nhóm. */
  missing: z.record(z.string(), z.array(z.string())),
  /** Phần tự điền hiện tại của từng loại (để xem trên bảng). */
  autoText: z.record(z.string(), z.string()),
});
export type HandbookOverview = z.infer<typeof Overview>;

export const hbOverviewRpc = defineRpc({ name: "kmq.hb.overview", input: z.object({}), output: Overview });
export const hbSaveRpc = defineRpc({
  name: "kmq.hb.save",
  input: z.object({ group: Group.extend({ id: z.string().optional() }) }),
  output: Overview,
});
export const hbDeleteRpc = defineRpc({ name: "kmq.hb.delete", input: z.object({ id: z.string() }), output: Overview });
export const hbMoveRpc = defineRpc({ name: "kmq.hb.move", input: z.object({ id: z.string(), by: z.number() }), output: Overview });
export const hbResolveRpc = defineRpc({
  name: "kmq.hb.resolve",
  input: z.object({ id: z.string(), action: z.enum(["detail", "summary", "reject"]) }),
  output: Overview,
});
/** Nhờ AI soạn bản nháp trang chi tiết, dựa trên nội dung đang có trong ô sửa (chưa cần lưu). */
export const hbDraftRpc = defineRpc({
  name: "kmq.hb.draft",
  input: z.object({ id: z.string(), name: z.string(), summary: z.string(), detail: z.string(), auto: AutoKind }),
  output: Overview,
});
export const hbDraftClearRpc = defineRpc({ name: "kmq.hb.draft-clear", input: z.object({ id: z.string() }), output: Overview });
