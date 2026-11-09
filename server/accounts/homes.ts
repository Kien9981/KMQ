// Shares skills, chat history and plugins between Claude accounts, the way ZeroSub does:
// each extra account's folder keeps only its own login and settings; the shared folders
// become junctions to ~/.claude. Then any account can open any conversation.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { kmqHome, normalize } from "../paseo";

export const mainClaudeDir = join(homedir(), ".claude");

/** Folders every Claude account shares. Login, settings.json, sessions and state stay per account. */
export const SHARED = ["skills", "projects", "plugins", "file-history", "session-env", "todos", "commands", "agents"] as const;

export type ShareState = "linked" | "own" | "missing";

function linkTarget(path: string): string | null {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null;
    return readlinkSync(path).replace(/^\\\\\?\\/, "");
  } catch {
    return null;
  }
}

export function shareState(home: string, name: string): ShareState {
  const path = join(home, name);
  const target = linkTarget(path);
  if (target && normalize(target) === normalize(join(mainClaudeDir, name))) return "linked";
  return existsSync(path) ? "own" : "missing";
}

/** True when every shared folder already points at ~/.claude. */
export function isShared(home: string): boolean {
  return SHARED.every((n) => shareState(home, n) === "linked");
}

/**
 * Copies src into dst without replacing anything in dst. A file that exists on both sides
 * with a different size is kept as "<name>.from-<account>" so nothing is lost.
 */
function mergeInto(src: string, dst: string, account: string, stats: { copied: number; kept: number }): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name);
    const to = join(dst, entry.name);
    if (entry.isDirectory()) {
      mergeInto(from, to, account, stats);
    } else if (entry.isFile()) {
      if (!existsSync(to)) {
        copyFileSync(from, to);
        stats.copied++;
      } else if (statSync(to).size !== statSync(from).size) {
        copyFileSync(from, `${to}.from-${account}`);
        stats.kept++;
      }
    }
  }
}

export interface ShareResult {
  linked: string[];
  failed: { name: string; error: string }[];
  copied: number;
  kept: number;
  backup: string;
}

/**
 * Turns one account folder into a sharing one. Its own copy of each folder is merged into
 * ~/.claude, then moved (not deleted) to ~/.paseo/kmq/backups/homes, then replaced by a junction.
 */
export function shareHome(home: string): ShareResult {
  if (normalize(home) === normalize(mainClaudeDir)) throw new Error("Đây là thư mục Claude chính.");
  const account = basename(home).replace(/^\./, "");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = join(kmqHome, "backups", "homes", `${account}-${stamp}`);
  const result: ShareResult = { linked: [], failed: [], copied: 0, kept: 0, backup };
  for (const name of SHARED) {
    const path = join(home, name);
    const target = join(mainClaudeDir, name);
    try {
      const state = shareState(home, name);
      if (state === "linked") continue;
      mkdirSync(target, { recursive: true });
      if (state === "own") {
        if (linkTarget(path) === null && lstatSync(path).isDirectory()) mergeInto(path, target, account, result);
        mkdirSync(backup, { recursive: true });
        // Fails while a running Claude holds a file open; then this folder stays as it was.
        renameSync(path, join(backup, name));
      }
      symlinkSync(target, path, "junction");
      result.linked.push(name);
    } catch (e) {
      result.failed.push({ name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
