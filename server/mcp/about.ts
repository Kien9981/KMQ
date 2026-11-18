// "What is this MCP for?": a short Vietnamese summary from the server's own tool list, cached.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { McpAbout } from "../../shared/mcp";
import { accounts, kmqHome, readJson, writeJson } from "../paseo";
import { killTree, type Probe } from "./health";

const cachePath = join(kmqHome, "mcp-about.json");
type Cache = Record<string, { key: string; summary: string; source: McpAbout["source"]; at: string }>;

const keyOf = (p: Probe) =>
  createHash("sha1")
    .update(JSON.stringify([p.server, p.tools.map((t) => t.name)]))
    .digest("hex")
    .slice(0, 12);

export function cachedSummary(name: string): string | null {
  return readJson<Cache>(cachePath, {})[name]?.summary ?? null;
}

function firstSentences(text: string, max = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const cut = clean.match(/^.{20,}?[.!?](\s|$)/)?.[0] ?? clean;
  return cut.length > max ? cut.slice(0, max - 1) + "…" : cut.trim();
}

/** Without a model: the server's own instructions, else its tool names. */
function plain(p: Probe): string {
  if (p.instructions) return `${p.tools.length} tool. Server tự mô tả: ${firstSentences(p.instructions)}`;
  const lead = p.tools.find((t) => t.description)?.description;
  const names = p.tools.slice(0, 6).map((t) => t.name).join(", ");
  return `${p.tools.length} tool${names ? `: ${names}${p.tools.length > 6 ? "…" : ""}` : ""}.${lead ? ` ${firstSentences(lead, 160)}` : ""}`;
}

const BAD = /not logged in|failed to authenticate|please run \/login|invalid bearer|unauthorized|error:/i;

/** Runs a CLI with the prompt on stdin; null on any failure. Windows needs the shell for .cmd shims. */
function run(cmd: string, args: string[], prompt: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const win = process.platform === "win32";
    const line = [cmd, ...args.map((a) => `"${a.replace(/"/g, '""')}"`)].join(" ");
    const child = win
      ? spawn(line, { env, shell: true, windowsHide: true, cwd: kmqHome })
      : spawn(cmd, args, { env, windowsHide: true, cwd: kmqHome });
    let out = "";
    const timer = setTimeout(() => {
      killTree(child.pid);
      resolve(null);
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr.on("data", () => {});
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = out.trim();
      resolve(code === 0 && text && !BAD.test(text.slice(0, 120)) ? text : null);
    });
    child.stdin.on("error", () => {}); // tiến trình thoát sớm → EPIPE, lỗi thật báo qua close/error
    child.stdin.end(prompt);
  });
}

/** Tries each Claude account until one answers. */
async function summarize(name: string, p: Probe): Promise<string | null> {
  const tools = p.tools
    .slice(0, 40)
    .map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, " ").slice(0, 160)}`)
    .join("\n");
  const prompt =
    `MCP server "${name}"${p.server ? ` (${p.server})` : ""}.\n` +
    (p.instructions ? `Server tự mô tả: ${p.instructions.slice(0, 800)}\n` : "") +
    `Các tool:\n${tools}\n\n` +
    "Viết bằng tiếng Việt, tối đa 2 câu ngắn, không markdown: MCP này cho agent làm được gì (nói theo việc của người dùng, không liệt kê tên tool), " +
    "và ai/khi nào thì nên giữ. Chỉ trả lời phần tóm tắt.";
  const clean = (t: string) => t.replace(/\s+/g, " ").slice(0, 400);
  // Claude first (fast, cheap model); a signed-out account fails in about a second.
  for (const dir of [...new Set(accounts().filter((a) => a.family === "claude").map((a) => a.configDir))]) {
    const args = ["-p", "--model", "haiku", "--strict-mcp-config", "--tools", "", "--no-session-persistence"];
    const text = await run("claude", args, prompt, { ...process.env, CLAUDE_CONFIG_DIR: dir }, 60_000);
    if (text) return clean(text);
  }
  for (const dir of [...new Set(accounts().filter((a) => a.family === "codex").map((a) => a.configDir))]) {
    const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-"];
    const text = await run("codex", args, prompt, { ...process.env, CODEX_HOME: dir }, 90_000);
    // Codex prints its final answer last.
    if (text) return clean(lastLine(text));
  }
  return null;
}

function lastLine(text: string): string {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? text;
}

export async function about(name: string, probe: Probe | undefined, refresh: boolean): Promise<McpAbout> {
  if (!probe) return { summary: "", source: "none", server: null, tools: [] };
  const base = { server: probe.server, tools: probe.tools };
  const cache = readJson<Cache>(cachePath, {});
  const key = keyOf(probe);
  const hit = cache[name];
  if (hit && hit.key === key && !refresh && hit.source === "ai") return { ...base, summary: hit.summary, source: "ai" };
  const ai = await summarize(name, probe);
  const entry = ai ? { summary: ai, source: "ai" as const } : { summary: plain(probe), source: "server" as const };
  writeJson(cachePath, { ...readJson<Cache>(cachePath, {}), [name]: { key, ...entry, at: new Date().toISOString() } });
  return { ...base, ...entry };
}
