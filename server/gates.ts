// Chạy cổng kiểm thật: lệnh shell / Blender nền, đọc kết quả. Dùng chung cho kiến trúc và test tree.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { paseoHome, readJson } from "./paseo";

/** Thư mục gates/ của plugin: hỏi config Paseo trước (Paseo chạy bản bundle), rồi đi ngược lên từ file này. */
export function gatesDir(): string | null {
  const cfg = readJson<{ plugins?: Record<string, { path?: string }> }>(join(paseoHome, "config.json"), {});
  const own = cfg.plugins?.kmq?.path;
  if (own && existsSync(join(own, "gates", "blender", "mesh_lint.py"))) return join(own, "gates");
  let dir: string;
  try {
    dir = dirname(fileURLToPath(import.meta.url));
  } catch {
    dir = process.cwd();
  }
  for (let i = 0; i < 6; i++) {
    const g = join(dir, "gates");
    if (existsSync(join(g, "blender", "mesh_lint.py"))) return g;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

let blenderCache: string | null | undefined;
/** BLENDER_PATH / BLENDER_BIN, rồi `blender` trong PATH, rồi các chỗ cài thường gặp (~/Apps như blender-mcp, Windows, macOS, Linux). */
export function blenderExe(): string | null {
  for (const env of [process.env.BLENDER_PATH, process.env.BLENDER_BIN]) if (env && existsSync(env)) return env;
  if (blenderCache !== undefined) return blenderCache;
  const found = (() => {
    const which = spawnSync(process.platform === "win32" ? "where" : "which", ["blender"], { encoding: "utf8" });
    const hit = which.status === 0 ? which.stdout.split(/\r?\n/).find((l) => l.trim()) : undefined;
    if (hit && existsSync(hit.trim())) return hit.trim();
    if (process.platform === "darwin" && existsSync("/Applications/Blender.app/Contents/MacOS/Blender")) return "/Applications/Blender.app/Contents/MacOS/Blender";
    try {
      const apps = join(homedir(), "Apps");
      const hits = readdirSync(apps).filter((d) => /^blender/i.test(d)).sort().reverse();
      for (const d of hits) if (existsSync(join(apps, d, "blender"))) return join(apps, d, "blender");
    } catch {
      // Không có ~/Apps.
    }
    for (const p of ["/snap/bin/blender", "/usr/bin/blender", "/usr/local/bin/blender"]) if (existsSync(p)) return p;
    const root = "C:/Program Files/Blender Foundation";
    try {
      const versions = readdirSync(root)
        .map((d) => ({ d, v: parseFloat(d.replace(/[^0-9.]/g, "")) || 0 }))
        .sort((a, b) => b.v - a.v);
      for (const { d } of versions) {
        const exe = join(root, d, "blender.exe");
        if (existsSync(exe)) return exe;
      }
    } catch {
      // Không có Blender ở đây.
    }
    return null;
  })();
  blenderCache = found;
  return found;
}

export function runCommand(cmd: string, timeoutMs = 300_000, cwd?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, windowsHide: true, cwd: cwd && existsSync(cwd) ? cwd : undefined });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    const t = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: 1, out: String(e) });
    });
  });
}

const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

/** Thay biến trong lệnh cổng. Đường dẫn được bọc nháy sẵn. */
export function expandGate(cmd: string, v: { file: string; project: string; out: string }): string {
  const g = gatesDir();
  const b = blenderExe();
  if (cmd.includes("{blender}") && !b) throw new Error("Không tìm thấy Blender: đặt biến BLENDER_PATH hoặc thêm blender vào PATH.");
  if (cmd.includes("{file}") && !v.file.trim()) throw new Error("Cổng này cần file để kiểm ({file}): truyền đường dẫn file .blend/.glb…");
  return cmd
    .replaceAll("{blender}", q(b ?? "blender"))
    .replaceAll("{kmq}", q(g ?? ""))
    .replaceAll("{file}", q(v.file.trim()))
    .replaceAll("{project}", q(v.project))
    .replaceAll("{out}", q(v.out));
}

export interface GateOutcome {
  passed: boolean;
  summary: string;
  raw: string;
}

/** Đọc kết quả một lệnh: dòng KMQ_GATE{json} / KMQ_LINT{json} cuối cùng nếu có, không thì theo mã thoát. */
export function parseGate(code: number, out: string): GateOutcome {
  const lines = out.split(/\r?\n/);
  const line = [...lines].reverse().find((l) => l.startsWith("KMQ_GATE") || l.startsWith("KMQ_LINT"));
  if (line) {
    try {
      const r = JSON.parse(line.replace(/^KMQ_(GATE|LINT)/, ""));
      const passed = r.passed === true && code === 0;
      const summary = typeof r.summary === "string" && r.summary ? r.summary : r.errors != null ? `${r.errors} lỗi, ${r.warnings ?? 0} cảnh báo` : passed ? "Đạt" : "Không đạt";
      return { passed, summary, raw: out.slice(-3000) };
    } catch {
      // Dòng hỏng: theo mã thoát.
    }
  }
  const tail = lines.filter((l) => l.trim()).slice(-3).join(" · ").slice(0, 300);
  return { passed: code === 0, summary: `Mã thoát ${code}${tail ? ` · ${tail}` : ""}`, raw: out.slice(-3000) };
}

/** Chạy mọi dòng lệnh của một cổng (dòng trống, dòng bắt đầu bằng # bỏ qua). Tất cả phải qua. */
export async function runGate(command: string, v: { file: string; project: string; out: string }): Promise<GateOutcome> {
  const cmds = command.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!cmds.length) throw new Error("Cổng chưa có lệnh.");
  const parts: GateOutcome[] = [];
  for (const c of cmds) {
    const cmd = expandGate(c, v);
    const { code, out } = await runCommand(cmd, 600_000, v.project || undefined);
    parts.push(parseGate(code, out));
  }
  const passed = parts.every((p) => p.passed);
  return {
    passed,
    summary: parts.length === 1 ? parts[0].summary : parts.map((p, i) => `${p.passed ? "✓" : "✗"} ${i + 1}: ${p.summary}`).join("\n"),
    raw: parts.map((p) => p.raw).join("\n----\n").slice(-4000),
  };
}
