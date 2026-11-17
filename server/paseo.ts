// Shared helpers for reading Paseo's own files. Every KMQ module uses these.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

export const paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
export const kmqHome = join(paseoHome, "kmq");

export function normalize(path: string): string {
  let p = resolve(path.trim().replace(/^"(.*)"$/, "$1"));
  while (p.length > 3 && (p.endsWith("\\") || p.endsWith("/"))) p = p.slice(0, -1);
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/** True when cwd is root or inside it. Both sides are normalized. */
export function isInside(cwd: string, root: string): boolean {
  const c = normalize(cwd);
  const r = normalize(root);
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
}

export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

/** Write through a temp file so a crash never leaves half a file. */
export function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  renameSync(tmp, path);
}

interface ProviderEntry {
  extends?: string;
  label?: string;
  env?: Record<string, string>;
  enabled?: boolean;
}

function paseoConfig(): { agents?: { providers?: Record<string, ProviderEntry> } } {
  return readJson(join(paseoHome, "config.json"), {});
}

/** "claude-tk2" extends "claude" in config.json; built-ins map to themselves. */
export function providerFamily(provider: string): string {
  const id = String(provider).split("/")[0];
  if (id === "claude" || id === "codex") return id;
  const ext = paseoConfig().agents?.providers?.[id]?.extends;
  if (typeof ext === "string") return ext;
  return id.startsWith("claude") ? "claude" : id.startsWith("codex") ? "codex" : id;
}

/** Agent khác Claude/Codex đang bật trong Paseo (vd DeepSeek qua OpenCode hoặc provider riêng): nhãn hiển thị. */
export function extraAgentLabels(): string[] {
  const providers = paseoConfig().agents?.providers ?? {};
  const out: string[] = [];
  for (const [id, p] of Object.entries(providers)) {
    if (p.enabled === false) continue;
    const fam = providerFamily(id);
    if (fam === "claude" || fam === "codex") continue; // thêm tài khoản Claude/Codex = vẫn là Claude/Codex
    const label = (p.label ?? id).trim();
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

export interface Account {
  /** Paseo provider id: "claude", "claude-tk2", "codex"… */
  id: string;
  label: string;
  family: "claude" | "codex";
  /** The CLI's own config directory for this account. */
  configDir: string;
}

/** Every enabled Claude/Codex account Paseo knows about, built-ins first. */
export function accounts(): Account[] {
  const providers = paseoConfig().agents?.providers ?? {};
  const list: Account[] = [];
  const home = homedir();
  if (providers.claude?.enabled !== false) {
    list.push({ id: "claude", label: providers.claude?.label ?? "Claude", family: "claude", configDir: providers.claude?.env?.CLAUDE_CONFIG_DIR ?? join(home, ".claude") });
  }
  if (providers.codex?.enabled !== false) {
    list.push({ id: "codex", label: providers.codex?.label ?? "Codex", family: "codex", configDir: providers.codex?.env?.CODEX_HOME ?? join(home, ".codex") });
  }
  for (const [id, p] of Object.entries(providers)) {
    if (id === "claude" || id === "codex" || p.enabled === false) continue;
    const family = providerFamily(id);
    if (family === "claude") {
      list.push({ id, label: p.label ?? id, family, configDir: p.env?.CLAUDE_CONFIG_DIR ?? join(home, ".claude") });
    } else if (family === "codex") {
      list.push({ id, label: p.label ?? id, family, configDir: p.env?.CODEX_HOME ?? join(home, ".codex") });
    }
  }
  return list;
}

export interface Project {
  name: string;
  path: string;
}

/** Paseo's projects that are not archived and still exist on disk. */
export function allProjects(): Project[] {
  const list = readJson<{ rootPath?: string; displayName?: string; customName?: string | null; archivedAt?: string | null }[]>(
    join(paseoHome, "projects", "projects.json"),
    [],
  );
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p.rootPath && !p.archivedAt && existsSync(p.rootPath))
    .map((p) => ({ name: p.customName || p.displayName || p.rootPath!, path: p.rootPath! }));
}

/** The project an agent started in cwd belongs to: the deepest project root containing cwd. */
export function projectForCwd(cwd: string): Project | undefined {
  let best: Project | undefined;
  for (const p of allProjects()) {
    if (isInside(cwd, p.path) && (!best || normalize(p.path).length > normalize(best.path).length)) best = p;
  }
  return best;
}

/** Replace (or add) a tagged block in a system prompt. */
export function setPromptBlock(prompt: string | undefined, tag: string, body: string | null): string {
  const start = `<${tag}>`;
  const end = `</${tag}>`;
  const base = (prompt ?? "").replace(new RegExp(`\\n*${start}[\\s\\S]*?${end}`), "");
  if (!body) return base;
  const block = `${start}\n${body}\n${end}`;
  return base ? `${base}\n\n${block}` : block;
}
