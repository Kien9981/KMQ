// Lấy sổ tay trên máy này làm sổ tay mặc định của plugin (máy nào cài KMQ lần đầu cũng có).
// Chạy: npm run handbook:defaults  → ghi server/handbook/defaults.ts, rồi commit file đó.
// Bỏ phần gắn project (đường dẫn chỉ đúng trên máy này), đề xuất và bản nháp. Phần KMQ tự điền
// (MCP, addon Blender, tài khoản Codex) không nằm trong file: máy nào cũng tự quét lại của máy đó.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "kmq", "handbook");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "server", "handbook", "defaults.ts");
const store = JSON.parse(readFileSync(join(src, "handbook.json"), "utf8"));
const md = (id) => (existsSync(join(src, `${id}.md`)) ? readFileSync(join(src, `${id}.md`), "utf8").trim() : "");

const groups = store.groups.map((g) => ({
  id: g.id,
  icon: g.icon,
  name: g.name,
  summary: g.summary,
  detail: md(g.id),
  auto: g.auto,
  projects: [],
  target: g.target,
  on: g.on,
  needs: g.needs ?? { mcp: [], skills: [] },
}));
const dropped = store.groups.filter((g) => g.projects?.length).map((g) => g.name);

writeFileSync(
  out,
  `// Sổ tay mặc định của plugin: tạo bằng \`npm run handbook:defaults\` từ sổ tay của người bảo trì. Đừng sửa tay.
import type { Group } from "../../shared/handbook";
import type { Needs } from "./needs";

export const DEFAULT_GROUPS: (Group & { needs: Needs })[] = ${JSON.stringify(groups, null, 2)};
`,
  "utf8",
);
console.log(`Đã ghi ${groups.length} nhóm vào ${out}`);
if (dropped.length) console.log(`Bỏ phần gắn project của: ${dropped.join(", ")} (đường dẫn chỉ đúng trên máy này).`);
