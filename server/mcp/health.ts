// Health checks: start the server, do the MCP handshake, list tools, stop it.
import { spawn } from "node:child_process";
import type { Health } from "../../shared/mcp";
import type { CatalogEntry, ServerConfig } from "./sources";

const PROTOCOL = "2025-06-18";

/** What a server says about itself during the handshake, kept for the Info view. */
export interface Probe {
  server: string | null;
  instructions: string | null;
  tools: { name: string; description: string }[];
}

/** The latest probe per server name, written by checkServer. */
export const probes = new Map<string, Probe>();
const CLIENT = { name: "kmq-health", version: "0.1.0" };

function initialize(id: number) {
  return { jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT } };
}

function result(state: Health["state"], started: number, extra: Partial<Health> = {}): Health {
  return { state, checkedAt: new Date().toISOString(), ms: Date.now() - started, tools: null, error: null, ...extra };
}

function shortError(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" · ");
  return line.length > 300 ? line.slice(0, 297) + "…" : line;
}

// Windows: kill the whole tree (uvx → python, npx → node), or helpers outlive the check.
// taskkill runs in the background so a check never holds up an agent that is opening.
export function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    k.on("error", () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

function checkStdio(config: Extract<ServerConfig, { type: "stdio" }>, timeoutMs: number, onProbe: (p: Probe) => void): Promise<Health> {
  const started = Date.now();
  return new Promise((resolveHealth) => {
    let done = false;
    const probe: Probe = { server: null, instructions: null, tools: [] };
    let stderr = "";
    let buffer = "";
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(config.command);
    let child: ReturnType<typeof spawn>;
    const options = {
      env: { ...process.env, ...(config.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    };
    try {
      // .cmd/.bat need cmd.exe; quote every part so paths with spaces ("C:\Program Files\…") survive.
      child = needsShell
        ? spawn([config.command, ...(config.args ?? [])].map((a) => `"${a.replace(/"/g, '""')}"`).join(" "), { ...options, shell: true })
        : spawn(config.command, config.args ?? [], options);
    } catch (e) {
      resolveHealth(result("down", started, { error: e instanceof Error ? e.message : String(e) }));
      return;
    }

    // MCP thoát ngay (vd texturecraft-app khi app chưa mở) → ghi stdin ra EPIPE; không bắt là sập cả plugin.
    child.stdin?.on("error", () => {});
    const finish = (h: Health) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killTree(child.pid);
      resolveHealth(h);
    };
    const timer = setTimeout(
      () => finish(result("down", started, { error: `Không phản hồi sau ${Math.round(timeoutMs / 1000)}s${stderr ? " · " + shortError(stderr) : ""}` })),
      timeoutMs,
    );
    const send = (msg: unknown) => {
      try {
        child.stdin?.write(JSON.stringify(msg) + "\n");
      } catch {
        // stdin closed: the exit handler reports it.
      }
    };

    child.on("error", (e) => finish(result("down", started, { error: e.message })));
    child.on("exit", (code) => finish(result("down", started, { error: `Thoát với mã ${code}${stderr ? " · " + shortError(stderr) : ""}` })));
    child.stderr?.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-4000);
    });
    child.stdout?.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        let msg: {
          id?: number;
          result?: { tools?: unknown[]; serverInfo?: { name?: string; title?: string; version?: string }; instructions?: string };
          error?: { message?: string };
        };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(result("down", started, { error: msg.error.message ?? "initialize lỗi" }));
          const info = msg.result?.serverInfo;
          probe.server = info ? [info.title || info.name, info.version].filter(Boolean).join(" ") || null : null;
          probe.instructions = typeof msg.result?.instructions === "string" ? msg.result.instructions : null;
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
        } else if (msg.id === 2) {
          if (msg.error) return finish(result("down", started, { error: msg.error.message ?? "tools/list lỗi" }));
          const tools = Array.isArray(msg.result?.tools) ? (msg.result!.tools as { name?: unknown; description?: unknown }[]) : [];
          probe.tools = tools
            .filter((t) => typeof t?.name === "string")
            .map((t) => ({ name: String(t.name), description: typeof t.description === "string" ? t.description.slice(0, 400) : "" }));
          onProbe(probe);
          return finish(result("ok", started, { tools: tools.length }));
        }
      }
    });
    send(initialize(1));
  });
}

async function checkHttp(config: Extract<ServerConfig, { type: "http" | "sse" }>, timeoutMs: number): Promise<Health> {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res =
      config.type === "sse"
        ? await fetch(config.url, { headers: { Accept: "text/event-stream", ...(config.headers ?? {}) }, signal: ctrl.signal })
        : await fetch(config.url, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(config.headers ?? {}) },
            body: JSON.stringify(initialize(1)),
            signal: ctrl.signal,
          });
    // Don't read an event stream to the end.
    ctrl.abort();
    if (res.status === 401 || res.status === 403) {
      return result("auth", started, { error: `Cần đăng nhập (HTTP ${res.status})` });
    }
    if (res.ok) return result("ok", started);
    return result("down", started, { error: `HTTP ${res.status} ${res.statusText}` });
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return result("down", started, {
      error: aborted ? `Không phản hồi sau ${Math.round(timeoutMs / 1000)}s` : e instanceof Error ? e.message : String(e),
    });
  } finally {
    clearTimeout(timer);
  }
}

export function checkServer(entry: CatalogEntry): Promise<Health> {
  const timeoutMs = Math.min(Math.max((entry.startupTimeoutSec ?? 30) * 1000, 10_000), 120_000);
  return entry.config.type === "stdio"
    ? checkStdio(entry.config, timeoutMs, (p) => probes.set(entry.name, p))
    : checkHttp(entry.config, timeoutMs);
}

export function emptyHealth(state: Health["state"] = "unknown"): Health {
  return { state, checkedAt: null, ms: null, tools: null, error: null };
}
