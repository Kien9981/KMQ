// Reads MCP servers live from each account's own CLI config, so KMQ never holds a stale copy.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize as pathNormalize } from "node:path";
import { accounts, readJson, type Account } from "../paseo";
import { parseToml, type Table } from "./toml";

export type ServerConfig =
  | { type: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { type: "http" | "sse"; url: string; headers?: Record<string, string> };

export interface CatalogEntry {
  name: string;
  config: ServerConfig;
  /** Seconds the source allows for startup, if it says. */
  startupTimeoutSec?: number;
  accounts: string[];
  codexOnly: boolean;
  disabled: boolean;
}

function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
}

function record(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
  return Object.keys(out).length ? out : undefined;
}

function fromClaude(raw: Record<string, unknown>): ServerConfig | undefined {
  const type = raw.type;
  if (typeof raw.url === "string" && (type === "http" || type === "sse" || type === undefined)) {
    return { type: type === "sse" ? "sse" : "http", url: raw.url, headers: record(raw.headers) };
  }
  if (typeof raw.command === "string") {
    return { type: "stdio", command: raw.command, args: strings(raw.args), env: record(raw.env) };
  }
  return undefined;
}

/** A Claude account's .claude.json. Without CLAUDE_CONFIG_DIR it sits in the home folder, not in ~/.claude. */
export function claudeConfigFile(account: Account): string {
  const defaultDir = pathNormalize(join(homedir(), ".claude")).toLowerCase();
  return pathNormalize(account.configDir).toLowerCase() === defaultDir
    ? join(homedir(), ".claude.json")
    : join(account.configDir, ".claude.json");
}

export function codexConfigFile(account: Account): string {
  return join(account.configDir, "config.toml");
}

/** Servers defined in a Claude account's .claude.json (user scope). */
function claudeServers(account: Account): Map<string, ServerConfig> {
  const data = readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(claudeConfigFile(account), {});
  const out = new Map<string, ServerConfig>();
  for (const [name, raw] of Object.entries(data.mcpServers ?? {})) {
    const cfg = raw && typeof raw === "object" ? fromClaude(raw) : undefined;
    if (cfg) out.set(name, cfg);
  }
  return out;
}

interface CodexServer {
  config: ServerConfig;
  startupTimeoutSec?: number;
  codexOnly: boolean;
  disabled: boolean;
}

function codexServers(account: Account): Map<string, CodexServer> {
  const out = new Map<string, CodexServer>();
  let toml: Table;
  try {
    toml = parseToml(readFileSync(codexConfigFile(account), "utf8"));
  } catch {
    return out;
  }
  const servers = toml.mcp_servers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return out;
  for (const [name, raw] of Object.entries(servers as Table)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const t = raw as Table;
    let config: ServerConfig | undefined;
    if (typeof t.url === "string") {
      config = { type: "http", url: t.url, headers: record(t.http_headers) };
    } else if (typeof t.command === "string") {
      config = { type: "stdio", command: t.command, args: strings(t.args), env: record(t.env) };
    }
    if (!config) continue;
    // Codex's built-in servers live in its own runtime and expect env it passes through (env_vars).
    const codexOnly =
      Array.isArray(t.env_vars) ||
      (config.type === "stdio" && /[\\/]OpenAI[\\/]Codex[\\/]/i.test(config.command));
    out.set(name, {
      config,
      startupTimeoutSec: typeof t.startup_timeout_sec === "number" ? t.startup_timeout_sec : undefined,
      codexOnly,
      disabled: t.enabled === false,
    });
  }
  return out;
}

/** Every MCP server across all accounts, merged by name. Claude definitions win over Codex ones. */
export function catalog(): CatalogEntry[] {
  const byName = new Map<string, CatalogEntry>();
  const all = accounts();
  for (const account of all.filter((a) => a.family === "claude")) {
    for (const [name, config] of claudeServers(account)) {
      const e = byName.get(name);
      if (e) e.accounts.push(account.id);
      else byName.set(name, { name, config, accounts: [account.id], codexOnly: false, disabled: false });
    }
  }
  for (const account of all.filter((a) => a.family === "codex")) {
    for (const [name, s] of codexServers(account)) {
      const e = byName.get(name);
      if (e) {
        if (!s.disabled) e.accounts.push(account.id);
        e.startupTimeoutSec ??= s.startupTimeoutSec;
      } else {
        byName.set(name, {
          name,
          config: s.config,
          startupTimeoutSec: s.startupTimeoutSec,
          accounts: s.disabled ? [] : [account.id],
          codexOnly: s.codexOnly,
          disabled: s.disabled,
        });
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Names of the servers an account's own CLI already loads. */
export function ownServerNames(accountId: string): Set<string> {
  return new Set(catalog().filter((e) => e.accounts.includes(accountId)).map((e) => e.name));
}

export function describe(config: ServerConfig): string {
  if (config.type !== "stdio") return config.url;
  const q = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  return [config.command, ...(config.args ?? [])].map(q).join(" ");
}
