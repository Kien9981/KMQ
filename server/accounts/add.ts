// Adding and removing accounts. A new account is a Paseo provider that extends "claude" or "codex"
// and points the CLI at its own folder (~/.claude-<name> or ~/.codex-<name>).
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
type PaseoApi = PluginHandlerContext["paseo"];
import { copyFileSync, existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { accounts, kmqHome, paseoHome, readJson, writeJson } from "../paseo";
import { mainClaudeDir, shareHome } from "./homes";

const configPath = join(paseoHome, "config.json");

function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return s || "moi";
}

function emptyOrMissing(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return !existsSync(dir);
  }
}

/** A provider id and folder nobody uses yet. */
function freshIdAndDir(family: "claude" | "codex", name: string): { id: string; dir: string } {
  const taken = new Set(Object.keys(readJson<{ agents?: { providers?: Record<string, unknown> } }>(configPath, {}).agents?.providers ?? {}));
  for (const a of accounts()) taken.add(a.id);
  const base = `${family}-${slug(name)}`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const dir = join(homedir(), `.${id}`);
    if (!taken.has(id) && emptyOrMissing(dir)) return { id, dir };
  }
}

function prepareClaudeHome(dir: string): void {
  mkdirSync(dir, { recursive: true });
  // Same plugins, hooks and permissions as the main account; env (keys, proxies) stays out.
  const main = readJson<Record<string, unknown> | null>(join(mainClaudeDir, "settings.json"), null);
  if (main) {
    const { env: _env, ...rest } = main;
    writeJson(join(dir, "settings.json"), rest);
  }
  shareHome(dir);
}

function prepareCodexHome(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const main = join(homedir(), ".codex");
  // MCP servers and settings come along; sign-in and history start fresh.
  for (const file of ["config.toml", "AGENTS.md"]) {
    if (existsSync(join(main, file))) copyFileSync(join(main, file), join(dir, file));
  }
  if (existsSync(join(main, "skills"))) symlinkSync(join(main, "skills"), join(dir, "skills"), "junction");
}

function backupConfig(): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(kmqHome, "backups");
  mkdirSync(dir, { recursive: true });
  if (existsSync(configPath)) copyFileSync(configPath, join(dir, `config-${stamp}.json`));
}

export async function addAccount(paseo: PaseoApi, family: "claude" | "codex", rawName: string): Promise<{ id: string; configDir: string }> {
  const name = rawName.trim();
  if (!name) throw new Error("Đặt tên cho tài khoản, ví dụ: Claude TK3.");
  const { id, dir } = freshIdAndDir(family, name);
  if (family === "claude") prepareClaudeHome(dir);
  else prepareCodexHome(dir);
  backupConfig();
  const env = family === "claude" ? { CLAUDE_CONFIG_DIR: dir } : { CODEX_HOME: dir };
  await paseo.config.patch({ providers: { [id]: { extends: family, label: name, env, enabled: true } } } as never);
  const saved = readJson<{ agents?: { providers?: Record<string, { extends?: string }> } }>(configPath, {}).agents?.providers?.[id];
  if (saved?.extends !== family) throw new Error("Paseo chưa lưu được tài khoản mới vào config.json.");
  return { id, configDir: dir };
}

export async function removeAccount(paseo: PaseoApi, id: string): Promise<void> {
  if (id === "claude" || id === "codex") throw new Error("Không gỡ được tài khoản gốc của Paseo.");
  if (!accounts().some((a) => a.id === id)) throw new Error(`Không có tài khoản ${id}.`);
  backupConfig();
  await paseo.config.patch({ removeProviders: [id] } as never);
}
