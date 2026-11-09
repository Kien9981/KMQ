// Removes an MCP server from every account's own CLI config, backing each file up first.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { accounts, kmqHome } from "../paseo";
import { claudeConfigFile, codexConfigFile } from "./sources";
import { splitKey } from "./toml";

const backupDir = join(kmqHome, "backups");

export function backup(file: string): string {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const parent = basename(dirname(file));
  const target = join(backupDir, `${parent}_${basename(file)}.${stamp}.bak`);
  copyFileSync(file, target);
  return target;
}

/** Drop the [mcp_servers.<name>] table and its sub-tables, keeping every other line as it was. */
export function removeFromToml(src: string, name: string): string | null {
  const lines = src.split(/(?<=\n)/);
  const out: string[] = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?\r?\n?$/.exec(line);
    if (header) {
      const key = splitKey(header[1]);
      skipping = key[0] === "mcp_servers" && key[1] === name;
      if (skipping) removed = true;
    }
    if (!skipping) out.push(line);
  }
  return removed ? out.join("") : null;
}

export interface RemoveResult {
  removedFrom: string[];
  backups: string[];
}

export function removeServer(name: string): RemoveResult {
  const result: RemoveResult = { removedFrom: [], backups: [] };
  const seen = new Set<string>();
  for (const account of accounts()) {
    const file = account.family === "claude" ? claudeConfigFile(account) : codexConfigFile(account);
    // Several providers can share one config dir; touch each file once.
    if (seen.has(file.toLowerCase()) || !existsSync(file)) continue;
    seen.add(file.toLowerCase());
    const src = readFileSync(file, "utf8");
    let next: string | null = null;
    if (account.family === "claude") {
      const data = JSON.parse(src) as { mcpServers?: Record<string, unknown> };
      if (data.mcpServers && name in data.mcpServers) {
        delete data.mcpServers[name];
        next = JSON.stringify(data, null, 2);
      }
    } else {
      next = removeFromToml(src, name);
    }
    if (next === null) continue;
    result.backups.push(backup(file));
    writeFileSync(file, next, "utf8");
    result.removedFrom.push(account.label);
  }
  return result;
}
