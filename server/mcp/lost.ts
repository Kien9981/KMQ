// A Claude chat whose MCP server failed to connect when the session opened stays without that
// server's tools for the rest of the session: Claude Code never retries, and /mcp cannot reconnect
// from inside Paseo. KMQ finds those chats from Claude's own connection logs and reopens them, which
// starts every MCP server again while the chat history stays.
import type { PluginBeforeRequests, PluginHandlerContext, PluginHookContext, PluginLifecycleEvents } from "@getpaseo/plugin/server";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { accounts, kmqHome, paseoHome, providerFamily, readJson, writeJson } from "../paseo";

type Paseo = PluginHandlerContext["paseo"];

export interface LostChat {
  agentId: string;
  title: string;
  servers: string[];
}

/** Claude Code waits 30 s by default; a busy machine (Unity importing, many chats opening) needs more. */
const MCP_TIMEOUT_MS = "60000";
const RECENT_MS = 24 * 3600_000;

function cacheRoot(): string {
  const base = process.platform === "win32" ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : join(homedir(), ".cache");
  return join(base, "claude-cli-nodejs", "Cache");
}

/** Claude Code names a project's cache folder after its path, every other character a dash. */
function cacheDir(cwd: string): string {
  return join(cacheRoot(), cwd.replace(/[^A-Za-z0-9]/g, "-"));
}

/**
 * When KMQ last reopened each chat. A failure logged before that belongs to the old process and
 * must not keep the card up: the reopened session may log under a new id, or not log "connected"
 * for servers that came up quietly. Kept on disk so a plugin restart does not bring cards back.
 */
const RELOADS_FILE = join(kmqHome, "mcp-reloads.json");
function reloads(): Record<string, string> {
  return readJson<Record<string, string>>(RELOADS_FILE, {});
}

/**
 * Paseo's reload only resumes the chat from disk; Claude and its MCP servers start again with the
 * next message, so right after a reload no new log line exists to prove the servers are back.
 * The same holds when Paseo itself restarted: every Claude process died with it. A failure logged
 * before either moment belongs to a process that is gone, so it no longer counts.
 */
const STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();
export function staleBefore(agentId: string, saved = reloads()): string {
  const r = saved[agentId] ?? "";
  return r > STARTED_AT ? r : STARTED_AT;
}
function markReloaded(agentId: string): void {
  const all = reloads();
  const cutoff = new Date(Date.now() - RECENT_MS).toISOString();
  for (const [k, v] of Object.entries(all)) if (v < cutoff) delete all[k];
  all[agentId] = new Date().toISOString();
  try {
    writeJson(RELOADS_FILE, all);
  } catch {
    // Only a convenience; the card just may show again.
  }
}

/**
 * MCP servers the user said to stop warning about, per chat. A server that fails again later in the
 * same chat stays hidden; the card only comes back for a server not on this list.
 */
const DISMISSED_FILE = join(kmqHome, "mcp-dismissed.json");
function dismissedAll(): Record<string, string[]> {
  return readJson<Record<string, string[]>>(DISMISSED_FILE, {});
}
export function dismiss(agentId: string, servers: string[]): void {
  const all = dismissedAll();
  all[agentId] = [...new Set([...(all[agentId] ?? []), ...servers])];
  writeJson(DISMISSED_FILE, all);
}

/** Claude's transcript of this session: <config dir>/projects/<cwd as dashes>/<session>.jsonl. */
function transcriptPath(provider: string, cwd: string, sessionId: string): string | null {
  const dir = cwd.replace(/[^A-Za-z0-9]/g, "-");
  const list = accounts().filter((a) => a.family === "claude");
  // The chat's own account first, then any other in case it was moved between accounts.
  list.sort((a, b) => Number(b.id === provider) - Number(a.id === provider));
  for (const a of list) {
    const path = join(a.configDir, "projects", dir, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

/** Claude names a server's tools mcp__<name>__<tool>, with characters outside [A-Za-z0-9_-] as "_". */
function toolPrefix(server: string): string {
  return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
}

const usedCache = new Map<string, { key: string; text: string }>();

/**
 * Whether this chat ever reached for the server: called one of its tools, or looked for them
 * (ToolSearch, a question about it) in a tool call. A chat that never touches the server does not
 * need it, so its card would only be noise. Only tool calls count, not the tool lists Claude is
 * shown, which name every connected server.
 */
export function chatWantsServer(transcript: string | null, server: string): boolean {
  if (!transcript) return true; // Cannot tell: keep warning rather than hide a real problem.
  let text: string;
  try {
    const st = statSync(transcript);
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = usedCache.get(transcript);
    if (hit?.key === key) text = hit.text;
    else {
      // Keep only the tool calls, lower-cased: small, and enough to answer for every server.
      const calls: string[] = [];
      for (const line of readFileSync(transcript, "utf8").split(/\r?\n/)) {
        if (!line.includes('"tool_use"')) continue;
        try {
          const e = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
          if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
          for (const c of e.message.content as { type?: string; name?: string; input?: unknown }[]) {
            if (c.type === "tool_use") calls.push(`${c.name ?? ""} ${JSON.stringify(c.input ?? {})}`);
          }
        } catch {
          continue;
        }
      }
      text = calls.join(" ").toLowerCase();
      usedCache.set(transcript, { key, text });
    }
  } catch {
    return true;
  }
  return text.includes(toolPrefix(server).toLowerCase()) || text.includes(server.toLowerCase());
}

/** Lost servers this chat actually needs and the user has not dismissed. */
export function lostThatMatter(agentId: string, provider: string, cwd: string, sid: string, since: string): string[] {
  const hidden = new Set(dismissedAll()[agentId] ?? []);
  const lost = lostServers(cwd, sid, since).filter((s) => !hidden.has(s));
  if (!lost.length) return [];
  const t = transcriptPath(provider, cwd, sid);
  return lost.filter((s) => chatWantsServer(t, s));
}

/** Paseo keeps each agent at ~/.paseo/agents/<cwd>/<id>.json, with the Claude session id inside. */
function sessionIdOf(agentId: string): string | null {
  const root = join(paseoHome, "agents");
  try {
    for (const dir of readdirSync(root)) {
      const file = join(root, dir, `${agentId}.json`);
      if (!existsSync(file)) continue;
      const d = readJson<{ persistence?: { sessionId?: string }; runtimeInfo?: { sessionId?: string } }>(file, {});
      return d.runtimeInfo?.sessionId ?? d.persistence?.sessionId ?? null;
    }
  } catch {
    // No agents folder.
  }
  return null;
}

/**
 * MCP servers that failed to connect in this Claude session and never connected after.
 * Reads mcp-logs-<server>/*.jsonl: one line per event, each tagged with the session id.
 */
export function lostServers(cwd: string, sessionId: string, since = ""): string[] {
  const dir = cacheDir(cwd);
  if (!existsSync(dir)) return [];
  const lost: string[] = [];
  for (const sub of readdirSync(dir)) {
    if (!sub.startsWith("mcp-logs-")) continue;
    const name = sub.slice("mcp-logs-".length);
    // Connectors from claude.ai and plugins are not ours to restart, and fail for unrelated reasons.
    if (name.startsWith("claude-ai-") || name.startsWith("plugin-")) continue;
    let last: "failed" | "ok" | null = null;
    let lastAt = "";
    try {
      for (const f of readdirSync(join(dir, sub))) {
        const path = join(dir, sub, f);
        if (!f.endsWith(".jsonl") || Date.now() - statSync(path).mtimeMs > RECENT_MS) continue;
        const text = readFileSync(path, "utf8");
        if (!text.includes(sessionId)) continue;
        for (const line of text.split(/\r?\n/)) {
          if (!line.includes(sessionId)) continue;
          let e: { debug?: string; error?: string; timestamp?: string; sessionId?: string };
          try {
            e = JSON.parse(line);
          } catch {
            continue;
          }
          if (e.sessionId !== sessionId || !e.timestamp || e.timestamp < lastAt || e.timestamp < since) continue;
          if (e.error?.startsWith("Connection failed") || e.debug?.startsWith("Connection failed")) {
            last = "failed";
            lastAt = e.timestamp;
          } else if (e.debug?.startsWith("Successfully connected")) {
            last = "ok";
            lastAt = e.timestamp;
          }
        }
      }
    } catch {
      continue;
    }
    if (last === "failed") lost.push(name);
  }
  return lost;
}

/** Open Claude chats (not archived, used in the last day) that are missing an MCP server. */
export async function lostChats(paseo: Paseo): Promise<LostChat[]> {
  const result = await paseo.agents.list({ page: { limit: 200 } });
  const out: LostChat[] = [];
  const saved = reloads();
  for (const { agent: g } of result.entries) {
    if (g.archivedAt || providerFamily(String(g.provider)) !== "claude" || !g.cwd) continue;
    if (String(g.status) === "closed") continue;
    const at = Date.parse(String(g.lastUserMessageAt ?? g.updatedAt ?? ""));
    if (!(Date.now() - at < RECENT_MS)) continue;
    const sid = sessionIdOf(g.id);
    if (!sid) continue;
    const servers = lostThatMatter(g.id, String(g.provider), g.cwd, sid, staleBefore(g.id, saved));
    if (servers.length) out.push({ agentId: g.id, title: g.title ?? "(không tên)", servers });
  }
  return out;
}

/** Reopens the chat so its MCP servers start again. Refuses while a turn is running. */
export async function reconnect(paseo: Paseo, agentId: string): Promise<void> {
  const result = await paseo.agents.list({ page: { limit: 200 } });
  const g = result.entries.find((e) => e.agent.id === agentId)?.agent;
  if (!g) throw new Error("Không tìm thấy chat này.");
  if (String(g.status) === "running") throw new Error("Chat đang chạy, chờ xong lượt rồi nối lại.");
  await paseo.agents.ref(agentId).reload();
  markReloaded(agentId);
  console.log(`[kmq] ${agentId} mở lại phiên để nối lại MCP.`);
}

/** session_open: give MCP servers 60 s to start instead of 30, unless the user set their own. */
export function longerMcpTimeout({ request }: { request: PluginBeforeRequests["agent.session_open"] }) {
  if (providerFamily(request.provider) !== "claude" || request.env.MCP_TIMEOUT) return;
  return { ...request, env: { ...request.env, MCP_TIMEOUT: MCP_TIMEOUT_MS } };
}

const autoTried = new Map<string, number>();

/**
 * turn_ended: a chat that lost an MCP server is reopened once on its own, so the next message
 * already has the tools. Once per chat every 30 minutes, so a server that is truly broken never loops.
 */
export async function onTurnEndedReconnect(
  event: PluginLifecycleEvents["agent.turn_ended"],
  ctx: PluginHookContext,
  enabled: () => boolean,
): Promise<void> {
  const agent = event.agent;
  if (!enabled() || providerFamily(String(agent.provider)) !== "claude" || !agent.cwd) return;
  const last = autoTried.get(agent.id) ?? 0;
  if (Date.now() - last < 30 * 60_000) return;
  const sid = sessionIdOf(agent.id);
  if (!sid) return;
  const servers = lostThatMatter(agent.id, String(agent.provider), agent.cwd, sid, staleBefore(agent.id));
  if (!servers.length) return;
  autoTried.set(agent.id, Date.now());
  console.log(`[kmq] ${agent.id} mất MCP ${servers.join(", ")}, tự mở lại phiên.`);
  try {
    await ctx.paseo.agents.ref(agent.id).reload();
    markReloaded(agent.id);
  } catch (e) {
    console.log(`[kmq] ${agent.id} mở lại phiên thất bại: ${e instanceof Error ? e.message : e}`);
  }
}
