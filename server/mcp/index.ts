import type { PluginHookRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { join } from "node:path";
import {
  mcpAboutRpc,
  mcpAskOptionsRpc,
  mcpAskRpc,
  mcpExportRpc,
  mcpImportPreviewRpc,
  mcpImportRpc,
  mcpInboxRpc,
  mcpCheckRpc,
  mcpInstallRpc,
  mcpOverviewRpc,
  mcpRemoveRpc,
  mcpSetDefaultRpc,
  mcpSetSettingsRpc,
  type Health,
  type McpSettings,
  type Selection,
  type ServerView,
} from "../../shared/mcp";
import { accounts, kmqHome, projectForCwd, providerFamily, readJson, setPromptBlock, writeJson } from "../paseo";
import { accountOfAgent } from "../accounts/switch";
import { about, cachedSummary } from "./about";
import { askOptions, askToInstall, askToSetup } from "./ask";
import { checkServer, emptyHealth, probes, type Probe } from "./health";
import { exportServers, importServers, inbox, previewImport, setupReasons } from "./share";
import { installEverywhere, missingAccounts } from "./install";
import { removeServer } from "./remove";
import { catalog, describe, ownServerNames, type CatalogEntry } from "./sources";

type GlobalSelection = Exclude<Selection, { mode: "default" }>;

interface StoreFile {
  version: 1;
  default: GlobalSelection;
  settings: McpSettings;
  health: Record<string, Health>;
  /** Each server's self-description from its last good check. */
  probes: Record<string, Probe>;
}

const storePath = join(kmqHome, "mcp.json");
const DEFAULT_SETTINGS: McpSettings = { intervalMin: 15, warnAgents: true };
const PARALLEL = 3;
const NOTE_TAG = "kmq-mcp";

function read(): StoreFile {
  const data = readJson<Partial<StoreFile>>(storePath, {});
  return {
    version: 1,
    default: data.default ?? { mode: "all" },
    settings: { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) },
    health: data.health ?? {},
    probes: data.probes ?? {},
  };
}

function update(fn: (data: StoreFile) => void): StoreFile {
  const data = read();
  fn(data);
  writeJson(storePath, data);
  return data;
}

/** Servers a check makes sense for: not Codex-internal, not turned off at the source. */
function checkable(e: CatalogEntry): boolean {
  return !e.codexOnly && !e.disabled;
}

// ---- Health checks ----

const running = new Set<string>();

async function runChecks(names?: string[]): Promise<void> {
  const queue = catalog().filter((e) => checkable(e) && (!names || names.includes(e.name)) && !running.has(e.name));
  for (const e of queue) running.add(e.name);
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      let h: Health;
      try {
        h = await checkServer(e);
      } catch (err) {
        h = { ...emptyHealth("down"), checkedAt: new Date().toISOString(), error: String(err) };
      }
      const name = e.name;
      const probe = probes.get(name);
      update((d) => {
        d.health[name] = h;
        if (h.state === "ok" && probe) d.probes[name] = probe;
      });
      running.delete(name);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}

/** Servers whose last check failed, for KMQ's status dot. */
export function downServers(): string[] {
  const data = read();
  return catalog()
    .filter((e) => checkable(e) && !running.has(e.name) && data.health[e.name]?.state === "down")
    .map((e) => e.name);
}

function overview() {
  const data = read();
  const servers: ServerView[] = catalog().map((e) => ({
    name: e.name,
    transport: e.config.type,
    target: describe(e.config),
    accounts: e.accounts,
    missing: missingAccounts(e).map((a) => a.id),
    codexOnly: e.codexOnly,
    disabled: e.disabled,
    setup: setupReasons(e.config),
    health: running.has(e.name)
      ? { ...(data.health[e.name] ?? emptyHealth()), state: "checking" as const }
      : !checkable(e)
        ? emptyHealth("skipped")
        : (data.health[e.name] ?? emptyHealth()),
  }));
  return {
    servers,
    accounts: accounts().map((a) => ({ id: a.id, label: a.label, family: a.family })),
    defaultSelection: data.default,
    settings: data.settings,
    checking: running.size > 0,
  };
}

// ---- Which servers an agent gets (the same for every project) ----

/** The names the default selection resolves to, before per-account filtering. */
function resolveNames(data: StoreFile, entries: CatalogEntry[]): string[] {
  const s = data.default;
  if (s.mode === "none") return [];
  if (s.mode === "all") return entries.map((e) => e.name);
  return s.servers;
}

/** Servers KMQ adds for one agent: selected, working, and not already in that account's own config. */
function extraServersFor(accountId: string, cwd: string): CatalogEntry[] {
  if (!projectForCwd(cwd)) return [];
  const data = read();
  const entries = catalog();
  const wanted = new Set(resolveNames(data, entries));
  const own = ownServerNames(accountId);
  return entries.filter(
    (e) => wanted.has(e.name) && checkable(e) && !own.has(e.name) && data.health[e.name]?.state !== "down",
  );
}

/**
 * Claude only: add the servers through session_open, where Paseo merges them with the account's own.
 * Codex is left alone: Paseo hands session_open servers to Codex as one `mcp_servers` table, which
 * would replace every server in config.toml (with their timeouts, env_vars and tool approvals),
 * and Codex provider options accept no per-server key.
 */
function injectServers({ request }: { request: PluginHookRequests["agent.open.before"] }) {
  if (providerFamily(request.provider) !== "claude") return;
  // A chat KMQ moved runs on another account, whose own config decides what is already there.
  const extra = extraServersFor(accountOfAgent(request.agentId, String(request.provider)), request.cwd);
  if (extra.length === 0) return;
  const mcpServers = { ...request.mcpServers };
  for (const e of extra) if (!mcpServers[e.name]) mcpServers[e.name] = e.config;
  return { ...request, mcpServers };
}

function onAgentCreate(input: { request: PluginHookRequests["agent.create.before"] }) {
  return warnAgent(input);
}

/** Tell the agent which of its MCP servers are down, so it doesn't sit waiting on them. */
function warnAgent({ request }: { request: PluginHookRequests["agent.create.before"] }) {
  const data = read();
  if (!data.settings.warnAgents) return;
  const config = { ...request.config };
  const provider = String(config.provider);
  const family = providerFamily(provider);
  if (family !== "claude" && family !== "codex") return;
  const own = ownServerNames(provider.split("/")[0]);
  const project = projectForCwd(config.cwd);
  const entries = catalog();
  const selected = project ? new Set(resolveNames(data, entries)) : new Set<string>();
  const bad = entries.filter((e) => {
    const state = data.health[e.name]?.state;
    // "auth" only means KMQ's own probe has no login; the CLI may well have one, so don't alarm the agent.
    // Codex only ever has its own servers (KMQ adds none there).
    return checkable(e) && (own.has(e.name) || (family === "claude" && selected.has(e.name))) && state === "down";
  });
  const body =
    bad.length === 0
      ? null
      : "KMQ vừa kiểm tra các MCP server. Các server sau đang không dùng được:\n" +
        bad
          .map((e) => {
            const h = data.health[e.name]!;
            const when = h.checkedAt ? new Date(h.checkedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : "?";
            return `- ${e.name}: không phản hồi (lúc ${when}${h.error ? `, ${h.error}` : ""})`;
          })
          .join("\n") +
        "\nĐừng chờ hay gọi lại các server này nhiều lần. Nếu việc cần tới chúng, thử một lần; nếu vẫn lỗi thì báo người dùng và làm phần việc khác.";
  const next = setPromptBlock(config.systemPrompt, NOTE_TAG, body);
  if (next === (config.systemPrompt ?? "")) return;
  config.systemPrompt = next;
  return { ...request, config };
}

// ---- Wiring ----

export function contributeMcp(server: PluginServerContext): () => void {
  server.handle(mcpOverviewRpc, () => overview());
  server.handle(mcpCheckRpc, ({ name }) => {
    void runChecks(name ? [name] : undefined);
    return overview();
  });
  server.handle(mcpSetDefaultRpc, ({ selection }) => {
    update((d) => {
      d.default = selection;
    });
    return overview();
  });
  server.handle(mcpRemoveRpc, ({ name }) => {
    const result = removeServer(name);
    // Forget it everywhere KMQ itself refers to it.
    update((d) => {
      delete d.health[name];
      delete d.probes[name];
      const drop = (s: Selection): Selection => (s.mode === "pick" ? { ...s, servers: s.servers.filter((n) => n !== name) } : s);
      d.default = drop(d.default) as GlobalSelection;
    });
    return result;
  });
  server.handle(mcpInstallRpc, ({ names }) => {
    const result = installEverywhere(names);
    if (result.installedTo.length) console.log(`[kmq] cài MCP: ${result.installedTo.join(", ")}`);
    return result;
  });
  server.handle(mcpExportRpc, ({ names, note }) => exportServers(names, cachedSummary, note));
  server.handle(mcpInboxRpc, () => ({ files: inbox() }));
  server.handle(mcpImportPreviewRpc, (src) => previewImport(src));
  server.handle(mcpImportRpc, async (input, ctx) => {
    const { setup, ...result } = importServers(input);
    if (result.installedTo.length) console.log(`[kmq] cài MCP từ file: ${result.installedTo.join(", ")}`);
    let agentId: string | null = null;
    let setupError: string | null = null;
    if (setup) {
      try {
        agentId = (await askToSetup(ctx.paseo, setup)).agentId;
      } catch (e) {
        setupError = e instanceof Error ? e.message : String(e);
        console.warn(`[kmq] không mở được chat cài MCP: ${setupError}`);
      }
    }
    // The setup chat fixes these and checks them itself; without it, check everything now.
    const ready = input.names.filter((n) => !agentId || !setup?.servers.some((x) => x.name === n));
    if (ready.length) void runChecks(ready);
    return { ...result, agentId, setupError };
  });
  server.handle(mcpAboutRpc, async ({ name, refresh }) => {
    const entry = catalog().find((e) => e.name === name);
    if (!entry) throw new Error(`Không còn MCP ${name}.`);
    // Never checked yet (or only before this version kept tool lists): check it now.
    if (!read().probes[name] && checkable(entry)) await runChecks([name]);
    return about(name, read().probes[name], !!refresh);
  });
  server.handle(mcpAskRpc, ({ text, provider, fix }, ctx) => askToInstall(ctx.paseo, text, provider, fix));
  server.handle(mcpAskOptionsRpc, (_input, ctx) => askOptions(ctx.paseo));
  server.handle(mcpSetSettingsRpc, (settings) => {
    update((d) => {
      d.settings = settings;
    });
    schedule();
    return overview();
  });

  const stops = [server.addHook("agent.open.before", async (p) => injectServers(p)), server.addHook("agent.create.before", async (p) => onAgentCreate(p))];

  // First check shortly after start, then on the user's interval.
  let timer: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => void runChecks(), 15_000);
  function schedule() {
    if (timer) clearInterval(timer);
    const min = read().settings.intervalMin;
    timer = min > 0 ? setInterval(() => void runChecks(), min * 60_000) : undefined;
  }
  schedule();

  return () => {
    clearTimeout(first);
    if (timer) clearInterval(timer);
    for (const stop of stops) stop();
  };
}

/** For the Sổ tay: every MCP server with its state and a short note on what it does. */
export function mcpForHandbook(): { name: string; state: string; about: string }[] {
  const data = read();
  const list = catalog().filter((e) => !e.disabled);
  // Hai MCP cùng một chương trình (vd texturecraft / texturecraft-app) có mô tả giống hệt: ghi thêm tham số để chat phân biệt.
  const twin = (e: CatalogEntry) =>
    e.config.type === "stdio" ? list.filter((o) => o !== e && o.config.type === "stdio" && o.config.command === (e.config as { command: string }).command).map((o) => o.name) : [];
  return list.map((e) => {
    const p = data.probes[e.name];
    let about = cachedSummary(e.name) ?? (p ? `${p.tools.length} tool${p.instructions ? `. ${p.instructions.replace(/\s+/g, " ").slice(0, 200)}` : ""}` : "");
    const twins = twin(e);
    if (twins.length && e.config.type === "stdio") {
      const args = (e.config.args ?? []).join(" ").slice(0, 90);
      about = `${about} (cùng chương trình với ${twins.join(", ")}; bản này chạy với: ${args || "không tham số"})`;
    }
    return { name: e.name, state: e.codexOnly ? "codex" : (data.health[e.name]?.state ?? "chưa kiểm"), about };
  });
}
