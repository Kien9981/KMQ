// Sổ tay: mục lục ngắn đưa vào đầu mọi chat (Cách làm việc + mỗi nhóm việc một dòng),
// chi tiết từng nhóm nằm trong file .md, chat chỉ đọc khi việc cần (tool kmq_handbook_read).
// Chat đề xuất điều nên nhớ (kmq_handbook_suggest), người dùng duyệt trên tab Sổ tay.
import type { PluginHookRequests, PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Group,
  hbDeleteRpc,
  hbDraftClearRpc,
  hbDraftRpc,
  hbMoveRpc,
  hbOverviewRpc,
  hbResolveRpc,
  hbSaveRpc,
  WAY_ID,
  type AutoKind,
  type Draft,
  type HandbookOverview,
  type Suggestion,
} from "../../shared/handbook";
import { mcpForHandbook } from "../mcp";
import { DEFAULT_GROUPS } from "./defaults";
import { detectNeeds, missingOf, type Needs } from "./needs";
import { accounts, allProjects, isInside, kmqHome, normalize, providerFamily, readJson, setPromptBlock, writeJson } from "../paseo";

const dir = join(kmqHome, "handbook");
const storePath = join(dir, "handbook.json");
const NOTE_TAG = "kmq-handbook";
const LIMIT = 1500;

type Meta = Omit<Group, "detail"> & { needs?: Needs };
interface StoreFile {
  version: 1;
  groups: Meta[];
  suggestions: Suggestion[];
  drafts?: Draft[];
}

const mdPath = (id: string) => join(dir, `${id}.md`);
const readMd = (id: string) => {
  try {
    return readFileSync(mdPath(id), "utf8");
  } catch {
    return "";
  }
};
function writeMd(id: string, text: string) {
  mkdirSync(dir, { recursive: true });
  const body = text.trim();
  if (!body) {
    if (existsSync(mdPath(id))) unlinkSync(mdPath(id));
    return;
  }
  const tmp = mdPath(id) + ".tmp";
  writeFileSync(tmp, body + "\n", "utf8");
  renameSync(tmp, mdPath(id));
}

// ---------- lần đầu: sổ tay mặc định của plugin ----------

/**
 * Máy chưa có sổ tay: lấy bộ mặc định đi kèm plugin (server/handbook/defaults.ts). Máy từng dùng
 * tab Vai trò cũ thì giữ ghi chú của chính họ cho "Cách làm việc".
 */
function seed(): StoreFile {
  const orch = readJson<{ styles?: { id: string; note: string; target: string }[]; defaultStyle?: string | null }>(join(kmqHome, "orchestration.json"), {});
  const style = orch.styles?.find((s) => s.id === orch.defaultStyle);
  const groups = DEFAULT_GROUPS.map((g) => ({ ...g, needs: { mcp: [...g.needs.mcp], skills: [...g.needs.skills] } }));
  const way = groups.find((g) => g.id === WAY_ID);
  if (way && style?.note.trim()) {
    way.detail = style.note;
    if (style.target === "claude" || style.target === "codex") way.target = style.target;
  }
  for (const g of groups) writeMd(g.id, g.detail);
  const file: StoreFile = { version: 1, groups: groups.map(({ detail: _d, ...m }) => m), suggestions: [] };
  writeJson(storePath, file);
  return file;
}

function read(): StoreFile {
  if (!existsSync(storePath)) return seed();
  const raw = readJson<Partial<StoreFile>>(storePath, {});
  const groups = Array.isArray(raw.groups) ? raw.groups : [];
  // "Cách làm việc" luôn có và luôn đứng đầu.
  if (!groups.some((g) => g.id === WAY_ID))
    groups.unshift({ id: WAY_ID, icon: "🧭", name: "Cách làm việc", summary: "", auto: "none", projects: [], target: "all", on: false });
  groups.sort((a, b) => (a.id === WAY_ID ? -1 : b.id === WAY_ID ? 1 : 0));
  // Nhóm có từ trước khi KMQ ghi "cần gì": tìm một lần trên máy này rồi lưu lại.
  const fill = groups.filter((g) => !g.needs);
  for (const g of fill) g.needs = detectNeeds(g.summary);
  if (fill.length) writeJson(storePath, { ...raw, groups });
  return {
    version: 1,
    groups,
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions : [],
    drafts: Array.isArray(raw.drafts) ? raw.drafts : [],
  };
}

function save(d: StoreFile) {
  writeJson(storePath, d);
}

// ---------- phần tự điền ----------

/** Thư mục cấu hình Blender của bản mới nhất trên máy. */
function blenderConfigDir(): string | null {
  const base =
    process.platform === "win32"
      ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Blender Foundation", "Blender")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support", "Blender")
        : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "blender");
  try {
    const vers = readdirSync(base)
      .filter((v) => /^\d+\.\d+$/.test(v))
      .sort((a, b) => {
        const [a1, a2] = a.split(".").map(Number);
        const [b1, b2] = b.split(".").map(Number);
        return b1 - a1 || b2 - a2;
      });
    return vers[0] ? join(base, vers[0]) : null;
  } catch {
    return null;
  }
}

const head = (p: string) => {
  try {
    return readFileSync(p, "utf8").slice(0, 6000);
  } catch {
    return "";
  }
};
// Giá trị trong cùng loại nháy, để "Extends the 'Make Edge/Face'" không bị cắt giữa chừng.
const field = (src: string, key: string) => {
  const m = src.match(new RegExp(`["']?${key}["']?\\s*[:=]\\s*(?:"([^"\\n]+)"|'([^'\\n]+)')`));
  return (m?.[1] ?? m?.[2] ?? "").trim();
};

function blenderAddons(): string {
  const cfg = blenderConfigDir();
  if (!cfg) return "Không tìm thấy thư mục cấu hình Blender trên máy.";
  const lines: string[] = [];
  const addonDir = join(cfg, "scripts", "addons");
  for (const f of safeList(addonDir)) {
    if (f.startsWith("__") || f.startsWith(".")) continue;
    const src = f.endsWith(".py") ? head(join(addonDir, f)) : head(join(addonDir, f, "__init__.py"));
    if (!src && !f.endsWith(".py") && !existsSync(join(addonDir, f, "__init__.py"))) continue;
    const name = field(src, "name") || f.replace(/\.py$/, "");
    const desc = field(src, "description");
    lines.push(`- ${name} (${f.replace(/\.py$/, "")})${desc ? `: ${desc}` : ""}`);
  }
  const extDir = join(cfg, "extensions");
  for (const repo of safeList(extDir)) {
    if (repo.startsWith(".")) continue;
    for (const f of safeList(join(extDir, repo))) {
      if (f.startsWith(".")) continue;
      const src = head(join(extDir, repo, f, "blender_manifest.toml"));
      if (!src) continue;
      const name = field(src, "name") || f;
      const tag = field(src, "tagline");
      lines.push(`- ${name} (extension ${f})${tag ? `: ${tag}` : ""}`);
    }
  }
  const ver = cfg.split(/[\\/]/).pop();
  return lines.length
    ? `Addon/extension người dùng cài cho Blender ${ver} (đã cài, chưa chắc đang bật; bật bằng bpy.ops.preferences.addon_enable nếu cần):\n${lines.join("\n")}`
    : `Blender ${ver}: chưa cài addon riêng nào.`;
}

function safeList(p: string): string[] {
  try {
    return readdirSync(p).sort();
  } catch {
    return [];
  }
}

function mcpList(): string {
  const list = mcpForHandbook();
  if (!list.length) return "Chưa có MCP nào.";
  const mark = (s: string) => (s === "ok" ? "✅" : s === "down" ? "❌ đang lỗi" : s === "codex" ? "(chỉ Codex)" : `(${s})`);
  return `MCP trên máy (KMQ kiểm định kỳ):\n${list.map((m) => `- ${m.name} ${mark(m.state)}${m.about ? `: ${m.about}` : ""}`).join("\n")}`;
}

function autoText(kind: AutoKind): string {
  return kind === "mcp" ? mcpList() : kind === "blender" ? blenderAddons() : "";
}

/** Danh sách tài khoản Codex, kèm khi trang chi tiết nhắc tới codex (đổi tài khoản khi hết giới hạn). */
function codexAccounts(text: string): string {
  if (!/codex/i.test(text)) return "";
  const list = accounts().filter((a) => a.family === "codex" && existsSync(join(a.configDir, "auth.json")));
  if (list.length < 2) return "";
  return [
    "Tài khoản Codex (KMQ tự cập nhật):",
    ...list.map((a, i) => `  ${i + 1}. ${a.label}: CODEX_HOME="${a.configDir}"`),
    "- Mặc định `codex` dùng tài khoản 1. Codex báo hết giới hạn (usage limit / rate limit / quota) thì chạy lại đúng lệnh với tài khoản kế tiếp: `CODEX_HOME=\"<thư mục>\" codex exec ...` (Bash) hoặc `$env:CODEX_HOME=\"<thư mục>\"; codex exec ...` (PowerShell).",
    "- Thử lần lượt đến hết danh sách, báo người dùng đã chuyển sang tài khoản nào. Chỉ dừng khi mọi tài khoản đều hết, kèm lỗi cụ thể.",
  ].join("\n");
}

/** Toàn bộ trang chi tiết một nhóm: phần người dùng viết + phần KMQ tự điền. */
function fullDetail(g: Meta): string {
  const own = readMd(g.id).trim();
  return [own, autoText(g.auto), codexAccounts(own)].filter(Boolean).join("\n\n");
}

// ---------- đoạn chèn vào đầu chat ----------

function applies(g: Meta, cwd: string, family: string): boolean {
  if (!g.on || !g.summary.trim()) return false;
  if (g.target !== "all" && g.target !== family) return false;
  return g.projects.length === 0 || g.projects.some((p) => isInside(cwd, p));
}

function block(d: StoreFile, cwd: string, family: string): string | null {
  const list = d.groups.filter((g) => applies(g, cwd, family));
  if (!list.length) return null;
  const way = list.find((g) => g.id === WAY_ID);
  const rest = list.filter((g) => g.id !== WAY_ID);
  const hasDetail = (g: Meta) => g.auto !== "none" || readMd(g.id).trim().length > 0;
  const lacks = (g: Meta) => {
    const m = missingOf(g.needs);
    return m.length ? ` (máy này chưa có ${m.join(", ")}: việc cần tới thì báo người dùng, đừng gọi thử mãi)` : "";
  };
  const line = (g: Meta) => `- ${g.icon} ${g.name}: ${g.summary.trim().replace(/\s*\n\s*/g, " ")}${lacks(g)}${hasDetail(g) ? ` → chi tiết: ${g.id}` : ""}`;
  return [
    "📒 SỔ TAY CỦA NGƯỜI DÙNG (KMQ) — luật làm việc trên máy này, ưu tiên hơn thói quen mặc định của bạn.",
    way ? `${way.icon} Cách làm việc: ${way.summary.trim().replace(/\s*\n\s*/g, " ")}${lacks(way)}${hasDetail(way) ? ` → chi tiết: ${way.id}` : ""}` : "",
    rest.length ? "Nhóm việc (việc thuộc nhóm nào thì làm theo dòng đó):" : "",
    ...rest.map(line),
    `Chi tiết: gọi tool kmq_handbook_read với mã sau "chi tiết:" khi việc cần cách làm cụ thể (không thấy tool thì đọc file ${dir}/<mã>.md).`,
    'Người dùng bảo "ghi nhớ…", hoặc bạn bị sửa cùng một lỗi: gọi kmq_handbook_suggest để đề xuất ghi vào sổ tay (người dùng duyệt).',
  ]
    .filter(Boolean)
    .join("\n");
}

function injectNote({ request }: { request: PluginHookRequests["agent.create.before"] }) {
  const config = { ...request.config };
  const family = providerFamily(String(config.provider));
  if (family !== "claude" && family !== "codex") return;
  const next = setPromptBlock(config.systemPrompt, NOTE_TAG, block(read(), String(config.cwd ?? ""), family));
  if (next === (config.systemPrompt ?? "")) return;
  config.systemPrompt = next;
  return { ...request, config };
}

// ---------- tool cho chat ----------

const tools = [
  defineAgentTool({
    name: "kmq_handbook_read",
    title: "Đọc sổ tay",
    description: "Đọc trang chi tiết một nhóm trong sổ tay của người dùng (mã ghi sau \"chi tiết:\" ở mục 📒 SỔ TAY). Bỏ trống group = danh sách nhóm.",
    input: z.object({ group: z.string().default("").describe("Mã nhóm, vd model, web") }),
    execute: ({ group }) => {
      const d = read();
      const key = group.trim().toLowerCase();
      const g = key ? d.groups.find((x) => x.id === key || x.name.toLowerCase() === key) : undefined;
      if (!g) return { text: `${key ? `Không có nhóm "${group}". ` : ""}Các nhóm: ${d.groups.map((x) => `${x.id} (${x.icon} ${x.name}${x.on ? "" : ", đang tắt"})`).join(", ")}` };
      return { text: `${g.icon} ${g.name}\nTóm tắt: ${g.summary}\n\n${fullDetail(g) || "(chưa có chi tiết)"}` };
    },
  }),
  defineAgentTool({
    name: "kmq_handbook_suggest",
    title: "Đề xuất ghi vào sổ tay",
    description:
      "Đề xuất ghi một điều vào sổ tay của người dùng để mọi chat sau đều biết (người dùng duyệt trên KMQ). Dùng khi người dùng bảo ghi nhớ, hoặc khi phát hiện một luật làm việc lâu dài trên máy này. Viết 1 câu ngắn, cụ thể.",
    input: z.object({
      group: z.string().describe("Mã nhóm hợp nhất (gọi kmq_handbook_read không tham số để xem), hoặc mã mới nếu không nhóm nào hợp"),
      text: z.string().describe("Điều cần nhớ, 1 câu"),
    }),
    execute: ({ group, text }, { agent }) => {
      const t = text.trim();
      if (!t) return { text: "Viết điều cần nhớ.", isError: true };
      const d = read();
      const id = group.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "khac";
      d.suggestions.push({ id: randomUUID().slice(0, 8), group: id, text: t, from: (agent.title ?? agent.id.slice(0, 8)).slice(0, 60), at: new Date().toISOString() });
      d.suggestions = d.suggestions.slice(-50);
      save(d);
      return { text: `Đã gửi đề xuất "${t}" (nhóm ${id}). Báo người dùng vào KMQ → Sổ tay để duyệt.` };
    },
  }),
];

function injectTools({ request }: { request: PluginHookRequests["agent.open.before"] }) {
  if (request.purpose !== "interactive") return;
  const have = new Set(request.tools.map((t) => t.name));
  const add = tools.filter((t) => !have.has(t.name));
  if (!add.length) return;
  return { ...request, tools: [...request.tools, ...add] };
}

// ---------- AI điền hộ: bản nháp trang chi tiết ----------

type PaseoApi = PluginHandlerContext["paseo"];
const DRAFT_PROVIDER = "claude/claude-sonnet-5-5";
const DRAFT_TIMEOUT_MS = 15 * 60_000;
const draftDir = join(kmqHome, "handbook-draft");
/** Nhóm đang có chat soạn nháp trong lần chạy plugin này. */
const running = new Set<string>();

function setDraft(group: string, patch: Partial<Draft>) {
  const d = read();
  const list = d.drafts ?? [];
  const i = list.findIndex((x) => x.group === group);
  const base: Draft = { group, state: "running", text: "", error: "", at: new Date().toISOString(), agentId: "" };
  const next = { ...(i >= 0 ? list[i] : base), ...patch };
  if (i >= 0) list[i] = next;
  else list.push(next);
  d.drafts = list;
  save(d);
}

function draftPrompt(g: { id: string; name: string; summary: string; detail: string; auto: AutoKind }): string {
  const sugg = read().suggestions.filter((x) => x.group === g.id).map((x) => `- ${x.text}`);
  const auto = autoText(g.auto);
  const skillDirs = [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills")].join(", ");
  return `Bạn soạn BẢN NHÁP trang chi tiết cho một nhóm việc trong "Sổ tay" của người dùng. Sổ tay là hướng dẫn KMQ (plugin của Paseo) đưa cho mọi chat AI trên máy này: dòng tóm tắt luôn hiện, trang chi tiết chat chỉ đọc khi việc cần. Người dùng sẽ đọc bản nháp và tự quyết có dùng không.

NHÓM: ${g.name} (mã ${g.id})
DÒNG TÓM TẮT: ${g.summary.trim() || "(chưa có)"}
TRANG CHI TIẾT NGƯỜI DÙNG ĐANG VIẾT:
${g.detail.trim() || "(trống)"}
${sugg.length ? `\nĐỀ XUẤT GHI NHỚ CHƯA DUYỆT CỦA NHÓM NÀY:\n${sugg.join("\n")}\n` : ""}${auto ? `\nPHẦN KMQ TỰ ĐIỀN (đã luôn có ở cuối trang, KHÔNG chép lại, chỉ dùng để hiểu máy):\n${auto}\n` : ""}
Tìm hiểu trên máy (CHỈ ĐỌC: không cài, không sửa/xoá file, không mở app, không gọi MCP làm thay đổi gì), tối đa khoảng 5 phút:
1. Skill liên quan tới nhóm này trong ${skillDirs}: đọc phần đầu SKILL.md để biết skill nào dùng cho việc gì.
2. MCP liên quan: gọi kmq_handbook_read với mã "mcp" để xem MCP và việc chúng làm.
3. Cách người dùng thực sự làm việc này: tìm trong lịch sử chat Claude ~/.claude/projects/*/*.jsonl của 30 ngày gần đây (grep từ khoá của nhóm), chú ý chỗ người dùng sửa, chê, dặn "luôn/không được", và cách làm cuối cùng được khen. Đừng đọc cả file lớn, chỉ grep vài dòng quanh từ khoá.

Viết trang chi tiết MỚI hoàn chỉnh (thay cho bản đang có) theo các ý:
- Giữ mọi ý đúng trong bản người dùng đang viết và các đề xuất ghi nhớ; gộp ý trùng.
- Mục gợi ý: "Khi nào dùng", "Cách làm" (các bước ngắn), "Lưu ý / lỗi hay gặp", "Liên quan" (skill, MCP). Bỏ mục không có gì để viết.
- Gạch đầu dòng, câu ngắn, tiếng Việt, mệnh lệnh cụ thể cho AI ("Dùng…", "Không…"). Tối đa khoảng 40 dòng.
- Chỉ viết điều thấy được trên máy hoặc trong chat; không bịa. Không chép lại phần KMQ tự điền. Không lặp nguyên dòng tóm tắt.

Câu trả lời CUỐI CÙNG chỉ gồm bản nháp, đặt giữa hai dòng <<<NHAP và NHAP>>>, không thêm lời nào khác.`;
}

function pickDraft(text: string): string {
  const m = text.match(/<<<NHAP\s*\n([\s\S]*?)\n\s*NHAP>>>/);
  return (m?.[1] ?? text).trim();
}

async function runDraft(paseo: PaseoApi, g: { id: string; name: string; summary: string; detail: string; auto: AutoKind }) {
  running.add(g.id);
  setDraft(g.id, { state: "running", text: "", error: "", agentId: "", at: new Date().toISOString() });
  let agentId = "";
  try {
    mkdirSync(draftDir, { recursive: true });
    const agent = await paseo.agents.create({
      cwd: draftDir,
      title: `Sổ tay nháp: ${g.name}`.slice(0, 80),
      config: { provider: DRAFT_PROVIDER, modeId: "auto" },
      prompt: draftPrompt(g),
    });
    agentId = agent.id;
    setDraft(g.id, { agentId });
    const res = await agent.waitForFinish(DRAFT_TIMEOUT_MS);
    const text = res.status === "idle" && res.lastMessage ? pickDraft(res.lastMessage) : "";
    if (!text) throw new Error(res.status === "timeout" ? "Quá 15 phút chưa xong." : res.status === "permission" ? "Chat soạn nháp dừng lại xin quyền." : (res.error ?? "Không nhận được bản nháp."));
    setDraft(g.id, { state: "done", text, at: new Date().toISOString() });
    // Xong thì cất chat đi cho gọn; lỗi thì để lại cho người dùng mở xem.
    await agent.archive().catch(() => undefined);
  } catch (e) {
    setDraft(g.id, { state: "error", error: e instanceof Error ? e.message : String(e), agentId });
  } finally {
    running.delete(g.id);
  }
}

// ---------- bảng ----------

function overview(d = read()): HandbookOverview {
  const groups = d.groups.map(({ needs: _n, ...g }) => ({ ...g, detail: readMd(g.id) }));
  const kinds = new Set(d.groups.map((g) => g.auto).filter((k) => k !== "none"));
  return {
    groups,
    suggestions: d.suggestions,
    drafts: (d.drafts ?? []).map((x) =>
      // Plugin khởi động lại giữa chừng thì việc chờ đã mất: báo lỗi thay vì "đang soạn" mãi.
      x.state === "running" && !running.has(x.group) ? { ...x, state: "error" as const, error: "KMQ khởi động lại khi đang soạn. Bấm lại AI điền hộ." } : x,
    ),
    preview: block(d, join(homedir(), "__khong-thuoc-project__"), "claude") ?? "",
    limit: LIMIT,
    dir,
    projects: allProjects()
      .filter((p) => !/[\\/]\.paseo[\\/]kmq([\\/]|$)/i.test(p.path))
      .map((p) => ({ name: p.name, path: p.path })),
    missing: Object.fromEntries(d.groups.map((g) => [g.id, missingOf(g.needs)]).filter(([, m]) => m.length)),
    autoText: Object.fromEntries([...kinds].map((k) => [k, autoText(k)])),
  };
}

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24) || "nhom";

export function contributeHandbook(server: PluginServerContext): () => void {
  server.handle(hbOverviewRpc, () => overview());
  server.handle(hbSaveRpc, ({ group }) => {
    const name = group.name.trim();
    if (!name) throw new Error("Đặt tên nhóm.");
    const d = read();
    let id = group.id?.trim();
    if (!id) {
      id = slug(name);
      for (let i = 2; d.groups.some((g) => g.id === id); i++) id = `${slug(name)}-${i}`;
    }
    const meta: Meta = {
      id,
      icon: group.icon.trim() || "📌",
      name,
      summary: group.summary.trim(),
      auto: group.auto,
      projects: [...new Set(group.projects.map((p) => normalize(p)))],
      target: group.target,
      on: group.on,
    };
    const i = d.groups.findIndex((g) => g.id === id);
    meta.needs = detectNeeds(meta.summary, i >= 0 ? d.groups[i].needs : undefined);
    if (i >= 0) d.groups[i] = meta;
    else d.groups.push(meta);
    writeMd(id, group.detail);
    save(d);
    return overview(d);
  });
  server.handle(hbDeleteRpc, ({ id }) => {
    if (id === WAY_ID) throw new Error("Không xoá được Cách làm việc (tắt nó nếu không cần).");
    const d = read();
    d.groups = d.groups.filter((g) => g.id !== id);
    save(d);
    // Giữ file chi tiết làm bản sao lưu.
    if (existsSync(mdPath(id))) renameSync(mdPath(id), mdPath(`${id}.deleted-${Date.now()}`));
    return overview(d);
  });
  server.handle(hbMoveRpc, ({ id, by }) => {
    const d = read();
    const i = d.groups.findIndex((g) => g.id === id);
    const j = i + by;
    if (i > 0 && j > 0 && j < d.groups.length) [d.groups[i], d.groups[j]] = [d.groups[j], d.groups[i]];
    save(d);
    return overview(d);
  });
  server.handle(hbResolveRpc, ({ id, action }) => {
    const d = read();
    const sg = d.suggestions.find((x) => x.id === id);
    if (!sg) throw new Error("Đề xuất này không còn.");
    d.suggestions = d.suggestions.filter((x) => x.id !== id);
    if (action !== "reject") {
      let g = d.groups.find((x) => x.id === sg.group);
      if (!g) {
        g = { id: sg.group, icon: "📌", name: sg.group, summary: "", auto: "none", projects: [], target: "all", on: true };
        d.groups.push(g);
      }
      if (action === "summary") {
        g.summary = [g.summary.trim(), sg.text].filter(Boolean).join(" ");
        g.needs = detectNeeds(g.summary, g.needs);
      }
      else writeMd(g.id, [readMd(g.id).trim(), `- ${sg.text}`].filter(Boolean).join("\n"));
      // Nhóm mới chưa có tóm tắt thì vẫn cần một dòng để chat biết mà mở chi tiết.
      if (!g.summary.trim()) g.summary = `Xem chi tiết.`;
    }
    save(d);
    return overview(d);
  });
  server.handle(hbDraftRpc, (g, ctx) => {
    if (!g.name.trim()) throw new Error("Đặt tên nhóm trước.");
    if (running.has(g.id)) throw new Error("AI đang soạn nháp cho nhóm này.");
    void runDraft(ctx.paseo, g);
    return overview();
  });
  server.handle(hbDraftClearRpc, ({ id }) => {
    const d = read();
    d.drafts = (d.drafts ?? []).filter((x) => x.group !== id || running.has(id));
    save(d);
    return overview(d);
  });
  const stops = [server.addHook("agent.create.before", async (p) => injectNote(p)), server.addHook("agent.open.before", async (p) => injectTools(p))];
  return () => {
    for (const s of stops) s();
  };
}
