import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Một file/thư mục cũ trong ~/.paseo/kmq mà KMQ không còn dùng tới. */
export const CleanupItem = z.object({
  path: z.string(),
  label: z.string(),
  why: z.string(),
  bytes: z.number(),
});
export type CleanupItem = z.infer<typeof CleanupItem>;

const Scan = z.object({ items: z.array(CleanupItem), trash: z.string() });

export const cleanupScanRpc = defineRpc({ name: "kmq.cleanup.scan", input: z.object({}), output: Scan });
/** Chuyển các mục đã chọn vào thùng rác (không xoá hẳn). Chỉ nhận đường dẫn có trong lần quét mới nhất. */
export const cleanupTrashRpc = defineRpc({
  name: "kmq.cleanup.trash",
  input: z.object({ paths: z.array(z.string()) }),
  output: Scan.extend({ moved: z.number(), failed: z.array(z.string()) }),
});
