// Copies an MCP server into the accounts whose own CLI config doesn't have it yet, backing each file up first.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { accounts, type Account } from "../paseo";
import { backup } from "./remove";
import { catalog, claudeConfigFile, codexConfigFile, type CatalogEntry, type ServerConfig } from "./sources";
import { splitKey } from "./toml";

function fileOf(a: Account): string {
  return a.family === "claude" ? claudeConfigFile(a) : codexConfigFile(a);
}

/** Accounts that can take this server but don't have it, one per config file. */
export function missingAccounts(e: CatalogEntry): Account[] {
  if (e.codexOnly || e.disabled) return [];
  const has = new Set(accounts().filter((a) => e.accounts.includes(a.id)).map((a) => fileOf(a).toLowerCase()));
  const seen = new Set<string>();
  return accounts().filter((a) => {
    const f = fileOf(a).toLowerCase();
    if (has.has(f) || seen.has(f)) return false;
    seen.add(f);
    return true;
  });
}

function toClaude(c: ServerConfig): Record<string, unknown> {
  if (c.type === "stdio") return { type: "stdio", command: c.command, args: c.args ?? [], env: c.env ?? {} };
  return { type: c.type, url: c.url, ...(c.headers ? { headers: c.headers } : {}) };
}

const key = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
const str = (s: string) => (/['\r\n]/.test(s) ? JSON.stringify(s) : `'${s}'`);

function tomlTables(name: string, c: ServerConfig, timeout?: number): string {
  const head = `mcp_servers.${key(name)}`;
  const lines = [`[${head}]`];
  if (c.type === "stdio") {
    lines.push(`command = ${str(c.command)}`, `args = [${(c.args ?? []).map(str).join(", ")}]`);
  } else {
    lines.push(`url = ${str(c.url)}`);
  }
  if (timeout) lines.push(`startup_timeout_sec = ${timeout}`);
  const sub = c.type === "stdio" ? c.env : c.headers;
  if (sub && Object.keys(sub).length) {
    lines.push("", `[${head}.${c.type === "stdio" ? "env" : "http_headers"}]`);
    for (const [k, v] of Object.entries(sub)) lines.push(`${key(k)} = ${str(v)}`);
  }
  return lines.join("\n") + "\n";
}

/** Puts the new tables right after the last [mcp_servers.*] block, or at the end. */
export function addToToml(src: string, block: string): string {
  const lines = src.split(/(?<=\n)/);
  let lastMcp = -1;
  let insertAt = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const h = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/.exec(lines[i]);
    if (!h) continue;
    if (splitKey(h[1])[0] === "mcp_servers") lastMcp = i;
    else if (lastMcp >= 0 && i > lastMcp) {
      insertAt = i;
      break;
    }
  }
  if (lastMcp < 0) insertAt = lines.length;
  const before = lines.slice(0, insertAt).join("");
  const sep = before.length === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  return before + sep + block + (insertAt < lines.length ? "\n" : "") + lines.slice(insertAt).join("");
}

export interface InstallResult {
  installedTo: string[];
  backups: string[];
}

/** A server to write: from another account's config, or from a file someone sent. */
export interface NewServer {
  name: string;
  config: ServerConfig;
  startupTimeoutSec?: number;
}

/** Writes each file once, after backing it up. Servers a file already has are left alone. */
function writePlan(byFile: Map<string, { account: Account; servers: NewServer[] }>): InstallResult {
  const result: InstallResult = { installedTo: [], backups: [] };
  for (const { account, servers } of byFile.values()) {
    const file = fileOf(account);
    const exists = existsSync(file);
    const src = exists ? readFileSync(file, "utf8") : "";
    let next: string;
    if (account.family === "claude") {
      const data = (src ? JSON.parse(src) : {}) as { mcpServers?: Record<string, unknown> };
      data.mcpServers ??= {};
      for (const e of servers) data.mcpServers[e.name] ??= toClaude(e.config);
      next = JSON.stringify(data, null, 2);
    } else {
      next = src;
      for (const e of servers) next = addToToml(next, tomlTables(e.name, e.config, e.startupTimeoutSec));
    }
    if (exists) result.backups.push(backup(file));
    writeFileSync(file, next, "utf8");
    for (const e of servers) result.installedTo.push(`${e.name} → ${account.label}`);
  }
  return result;
}

function add(byFile: Map<string, { account: Account; servers: NewServer[] }>, a: Account, e: NewServer) {
  const key = fileOf(a).toLowerCase();
  const slot = byFile.get(key) ?? { account: a, servers: [] };
  slot.servers.push(e);
  byFile.set(key, slot);
}

/** Adds the named servers (or every one that's missing somewhere) to each account that lacks them. */
export function installEverywhere(names?: string[]): InstallResult {
  const byFile = new Map<string, { account: Account; servers: NewServer[] }>();
  for (const e of catalog()) {
    if (names && !names.includes(e.name)) continue;
    for (const a of missingAccounts(e)) add(byFile, a, e);
  }
  return writePlan(byFile);
}

/** Adds new servers (from a shared file) to every account, one write per config file. */
export function installNew(servers: NewServer[]): InstallResult {
  const byFile = new Map<string, { account: Account; servers: NewServer[] }>();
  const taken = new Set(catalog().map((e) => e.name));
  const seen = new Set<string>();
  for (const a of accounts()) {
    const f = fileOf(a).toLowerCase();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const e of servers) if (!taken.has(e.name)) add(byFile, a, e);
  }
  return writePlan(byFile);
}

/** One config file per account family member, for telling an agent where to write. */
export function configFiles(): { label: string; family: "claude" | "codex"; file: string }[] {
  const seen = new Set<string>();
  return accounts().flatMap((a) => {
    const file = fileOf(a);
    if (seen.has(file.toLowerCase())) return [];
    seen.add(file.toLowerCase());
    return [{ label: a.label, family: a.family, file }];
  });
}
