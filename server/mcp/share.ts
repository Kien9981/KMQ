// MCP files to hand to someone else: export with secrets blanked, find received ones, install them.
// A bundle carries where each MCP comes from and, for hand-written ones, their source, so it runs on another machine.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, join } from "node:path";
import type { ImportServer, InboxFile } from "../../shared/mcp";
import { installNew, type InstallResult, type NewServer } from "./install";
import { localize, originOf, originText, osLabel, packOf, senderNeeds, type Origin, type Pack } from "./portable";
import { catalog, describe, type ServerConfig } from "./sources";

const MARK = "<<ĐIỀN: ";
const SUFFIX = ".kmq-mcp.json";
const SECRET = /key|token|secret|password|passwd|auth|bearer|cookie|credential/i;
const FENCE = "```kmq-mcp";

interface BundleServer extends NewServer {
  about?: string | null;
  /** What the receiver still has to set up, as the sender's KMQ saw it. */
  setup?: string[];
  origin?: Origin;
  /** A hand-written MCP's own folder, as text files. */
  pack?: Pack;
}

interface Bundle {
  kmq: "mcp";
  version: 1 | 2;
  /** For an AI agent handed this file without KMQ: what to do with it. */
  readme?: string[];
  exportedAt: string;
  from: string;
  /** The sender's OS ("linux", "win32", "darwin"): the paths in configs are for it. */
  os?: string;
  /** Sender's own words for the receiver. */
  note?: string;
  servers: BundleServer[];
}

const APPS = /\b(blender|unity|substance|photoshop|illustrator|figma-desktop|houdini|maya|3ds ?max|unreal|godot|after ?effects|premiere|davinci)\b/i;

/** What the receiver will still have to set up (shown before export); empty means it should just run. */
export function setupReasons(c: ServerConfig): string[] {
  return senderNeeds(c, APPS);
}

/** Blank secrets passed as arguments: "--api-key xyz" and "--api-key=xyz". */
function blankArgs(name: string, args: string[] | undefined, out: string[]): string[] | undefined {
  if (!args) return args;
  const next = [...args];
  for (let i = 0; i < next.length; i++) {
    const a = next[i];
    const eq = /^(--?[\w-]+)=(.+)$/.exec(a);
    if (eq && SECRET.test(eq[1]) && !eq[2].startsWith(MARK)) {
      const k = eq[1].replace(/^-+/, "");
      next[i] = `${eq[1]}=${MARK}${k}>>`;
      out.push(`${name}.${k}`);
    } else if (/^--?[\w-]+$/.test(a) && SECRET.test(a) && i + 1 < next.length && !next[i + 1].startsWith("-") && !next[i + 1].startsWith(MARK)) {
      const k = a.replace(/^-+/, "");
      next[i + 1] = `${MARK}${k}>>`;
      out.push(`${name}.${k}`);
      i++;
    }
  }
  return next;
}

function blank(name: string, rec: Record<string, string> | undefined, out: string[]): Record<string, string> | undefined {
  if (!rec) return rec;
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (SECRET.test(k) && v && !v.startsWith(MARK)) {
      next[k] = `${MARK}${k}>>`;
      out.push(`${name}.${k}`);
    } else next[k] = v;
  }
  return next;
}

function downloads(): string {
  const d = join(homedir(), "Downloads");
  return existsSync(d) ? d : homedir();
}

function readme(os: string): string[] {
  return [
    "File MCP xuất từ KMQ (plugin của Paseo). Có KMQ: mở KMQ → MCP → Cài MCP → Từ file, chọn file này hoặc dán nội dung.",
    "Nếu bạn là AI agent nhận file/tin này: người dùng muốn bạn CÀI các MCP trong \"servers\" vào máy đang chạy. Không cần hỏi lại mục đích. Làm lần lượt từng MCP:",
    "1. \"config\" là cấu hình MCP (stdio: command/args/env; http/sse: url/headers). \"origin\" cho biết MCP lấy từ đâu (gói npm/PyPI, git, MCP tự viết…). \"about\" là MCP làm gì. \"setup\" là những thứ máy nhận thường phải cài thêm.",
    "2. Có \"pack\": đó là mã nguồn MCP tự viết. Ghi từng file trong pack.files (khoá là đường dẫn tương đối, giá trị là nội dung) vào một thư mục trên máy này (vd ~/.paseo/kmq/mcp-files/<tên>), rồi thay mọi chỗ có pack.dir trong config bằng thư mục đó.",
    `3. Đường dẫn trong config là của máy người gửi (${osLabel(os)}). Sửa cho đúng máy này: lệnh dạng /usr/bin/python3 hay C:\\...\\node.exe thì dùng python/node có trên máy; thư mục dữ liệu không có thì hỏi người dùng dùng thư mục nào.`,
    "4. Giá trị \"<<ĐIỀN: TÊN>>\" là khoá bí mật đã bị che: hỏi người dùng giá trị thật, không tự bịa.",
    "5. Thêm vào config của client: Claude Code là mục mcpServers trong ~/.claude.json (hoặc lệnh: claude mcp add-json <tên> '<json>' -s user); Codex là bảng [mcp_servers.<tên>] trong ~/.codex/config.toml. Sao lưu file trước khi sửa, không sửa hay xoá MCP khác.",
    "6. Trước khi tải hay cài phần mềm (Node, Python, uv, gói, app, add-on), nói rõ cài gì và từ đâu rồi chờ người dùng đồng ý. Việc người dùng phải tự làm trong app thì hướng dẫn từng bước đánh số.",
    "7. Chạy thử: gửi initialize rồi tools/list (stdio) hoặc gọi URL, báo đã chạy chưa và có bao nhiêu tool; nhắc mở chat mới để dùng.",
  ];
}

/** The message to paste into Zalo/Slack: works pasted into KMQ, and an AI agent given it knows what to do. */
function chatText(b: Bundle, json: string): string {
  const names = b.servers.map((s) => s.name).join(", ");
  const lines = [
    `[KMQ] Nhờ cài MCP: ${names} (gửi từ máy ${b.from}, ${osLabel(b.os)})`,
    "",
    "• Máy có Paseo + KMQ: mở KMQ → MCP → Cài MCP → Từ file, dán CẢ tin nhắn này vào ô \"Dán nội dung\" → Xem trước → Cài. KMQ tự chép mã nguồn kèm theo, sửa đường dẫn và mở chat cài phần còn thiếu.",
    "• Dán vào chat AI (Claude Code, Codex…): AI làm theo mục \"readme\" trong khối JSON bên dưới để cài.",
  ];
  if (b.note) lines.push("", `Ghi chú người gửi: ${b.note}`);
  lines.push("");
  for (const s of b.servers) {
    const bits = [s.about, originText(s.origin) && `Nguồn: ${originText(s.origin)}`, s.setup?.length ? `Máy nhận lưu ý: ${s.setup.join("; ")}` : null].filter(Boolean);
    lines.push(`- ${s.name}${bits.length ? ": " + bits.join(". ") : ""}`);
  }
  lines.push("", FENCE, json, "```");
  return lines.join("\n");
}

export function exportServers(
  names: string[],
  about: (name: string) => string | null,
  note?: string,
): { file: string; json: string; chat: string; blanked: string[]; packed: string[]; skipped: string[] } {
  const blanked: string[] = [];
  const packed: string[] = [];
  const skipped: string[] = [];
  const servers = catalog()
    .filter((e) => names.includes(e.name))
    .map((e): BundleServer => {
      const c = e.config;
      const config: ServerConfig =
        c.type === "stdio" ? { ...c, args: blankArgs(e.name, c.args, blanked), env: blank(e.name, c.env, blanked) } : { ...c, headers: blank(e.name, c.headers, blanked) };
      const p = packOf(c);
      if (p) {
        packed.push(`${e.name}: ${Object.keys(p.pack.files).length} file từ ${p.pack.dir}`);
        skipped.push(...p.skipped.map((x) => `${e.name}: ${x}`));
      }
      return { name: e.name, config, startupTimeoutSec: e.startupTimeoutSec, about: about(e.name), setup: setupReasons(c), origin: originOf(c), pack: p?.pack };
    });
  if (servers.length === 0) throw new Error("Không tìm thấy MCP nào để xuất.");
  const bundle: Bundle = {
    kmq: "mcp",
    version: 2,
    readme: readme(process.platform),
    exportedAt: new Date().toISOString(),
    from: hostname(),
    os: process.platform,
    note: note?.trim() || undefined,
    servers,
  };
  const json = JSON.stringify(bundle, null, 2);
  const stem = servers.length === 1 ? servers[0].name : `${servers.length}-mcp`;
  const file = join(downloads(), `${stem.replace(/[^\w.-]+/g, "_")}${SUFFIX}`);
  mkdirSync(downloads(), { recursive: true });
  writeFileSync(file, json, "utf8");
  return { file, json, chat: chatText(bundle, json), blanked, packed, skipped };
}

const CUT = "Nội dung bị cắt mất đoạn cuối (Zalo/Slack hay cắt tin dài). Gửi file .kmq-mcp.json thay vì dán.";

/** The JSON inside what was pasted: the kmq-mcp block of a chat message, a ```json block, or the outermost braces. */
function jsonIn(text: string): string {
  const t = text.replace(/^\uFEFF/, "").trim();
  const fence = t.indexOf(FENCE);
  if (fence >= 0) {
    const start = t.indexOf("\n", fence);
    const end = t.lastIndexOf("```");
    if (start < 0 || end <= start) throw new Error(CUT);
    return t.slice(start + 1, end);
  }
  const block = /```(?:json)?\s*\n([\s\S]*?)```/.exec(t);
  if (block) return block[1];
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  return a >= 0 && b > a ? t.slice(a, b + 1) : t;
}

function parse(text: string): Bundle {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonIn(text));
  } catch (e) {
    if (e instanceof Error && e.message === CUT) throw e;
    throw new Error(text.includes('"kmq"') || text.includes(FENCE) ? CUT : "Không đọc được: không thấy nội dung MCP (JSON) trong đó.");
  }
  const b = raw as Partial<Bundle> & { mcpServers?: Record<string, Record<string, unknown>> };
  // Also take a plain Claude-style { "mcpServers": { … } } block, the usual way MCPs are shared online.
  if (!b.servers && b.mcpServers && typeof b.mcpServers === "object") {
    const servers = Object.entries(b.mcpServers).flatMap(([name, r]) => {
      if (typeof r?.url === "string") return [{ name, config: { type: r.type === "sse" ? "sse" : "http", url: r.url, headers: r.headers } as ServerConfig }];
      if (typeof r?.command === "string") return [{ name, config: { type: "stdio", command: r.command, args: r.args, env: r.env } as ServerConfig }];
      return [];
    });
    return { kmq: "mcp", version: 1, exportedAt: "", from: "", servers };
  }
  if (b.kmq !== "mcp" || !Array.isArray(b.servers)) throw new Error("Đây không phải file MCP của KMQ.");
  return b as Bundle;
}

function load(src: { file?: string; text?: string }): Bundle {
  if (src.text?.trim()) return parse(src.text);
  if (src.file) return parse(readFileSync(src.file, "utf8"));
  throw new Error("Chưa có file hay nội dung để cài.");
}


function needs(c: ServerConfig): string[] {
  const rec = c.type === "stdio" ? c.env : c.headers;
  const keys = Object.entries(rec ?? {})
    .filter(([, v]) => typeof v === "string" && v.startsWith(MARK))
    .map(([k]) => k);
  if (c.type === "stdio") for (const a of c.args ?? []) {
    const m = a.indexOf(MARK);
    if (m >= 0) keys.push(a.slice(m + MARK.length).replace(/>>$/, ""));
  }
  return keys;
}

export function previewImport(src: { file?: string; text?: string }): { servers: ImportServer[]; from: string | null; note: string | null } {
  const b = load(src);
  const taken = new Set(catalog().map((e) => e.name));
  return {
    from: b.from ? `${b.from}${b.os ? ` (${osLabel(b.os)})` : ""}` : null,
    note: b.note ?? null,
    servers: b.servers.map((s) => {
      const here = localize(s.name, s.config, s.pack, APPS, false);
      return {
        name: s.name,
        transport: s.config.type,
        target: describe(here.config),
        about: s.about ?? null,
        origin: originText(s.origin),
        exists: taken.has(s.name),
        needs: needs(s.config),
        warnings: [],
        changes: here.changes,
        setup: here.reasons,
      };
    }),
  };
}

function fillIn(name: string, rec: Record<string, string> | undefined, fill: Record<string, string>) {
  if (!rec) return rec;
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) next[k] = v.startsWith(MARK) ? (fill[`${name}.${k}`] ?? "").trim() : v;
  return next;
}

function fillArgs(name: string, args: string[] | undefined, fill: Record<string, string>) {
  return args?.map((a) => {
    const m = a.indexOf(MARK);
    if (m < 0) return a;
    const k = a.slice(m + MARK.length).replace(/>>$/, "");
    return a.slice(0, m) + (fill[`${name}.${k}`] ?? "").trim();
  });
}

export interface SetupJob {
  note: string | null;
  from: string | null;
  os: string | null;
  servers: { name: string; about: string | null; origin: string | null; config: ServerConfig; changes: string[]; reasons: string[] }[];
}

export function importServers(src: { file?: string; text?: string; names: string[]; fill: Record<string, string> }): InstallResult & { setup: SetupJob | null } {
  const b = load(src);
  const pick = b.servers
    .filter((s) => src.names.includes(s.name))
    .map((s) => {
      const c = s.config;
      const filled: ServerConfig =
        c.type === "stdio" ? { ...c, args: fillArgs(s.name, c.args, src.fill), env: fillIn(s.name, c.env, src.fill) } : { ...c, headers: fillIn(s.name, c.headers, src.fill) };
      const here = localize(s.name, filled, s.pack, APPS, true);
      return { name: s.name, config: here.config, startupTimeoutSec: s.startupTimeoutSec, about: s.about ?? null, origin: originText(s.origin), changes: here.changes, reasons: here.reasons };
    });
  if (pick.length === 0) throw new Error("Chưa chọn MCP nào để cài.");
  const result = installNew(pick.map(({ name, config, startupTimeoutSec }) => ({ name, config, startupTimeoutSec })));
  const todo = pick.filter((p) => p.reasons.length);
  const setup = todo.length
    ? {
        note: b.note ?? null,
        from: b.from || null,
        os: b.os ?? null,
        servers: todo.map(({ name, about, origin, config, changes, reasons }) => ({ name, about, origin, config, changes, reasons })),
      }
    : null;
  return { ...result, setup };
}

/** KMQ MCP files in Downloads and on the Desktop, newest first. */
export function inbox(): InboxFile[] {
  const dirs = [join(homedir(), "Downloads"), join(homedir(), "Desktop"), join(homedir(), "Documents", "Zalo Received Files")];
  const out: InboxFile[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.toLowerCase().endsWith(SUFFIX)) continue;
      const path = join(dir, n);
      try {
        const b = parse(readFileSync(path, "utf8"));
        out.push({ path, name: basename(path), servers: b.servers.map((s) => s.name), modifiedAt: statSync(path).mtime.toISOString() });
      } catch {
        // Not ours, or broken: leave it out.
      }
    }
  }
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 12);
}
