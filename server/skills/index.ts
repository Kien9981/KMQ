// Skills the user made, in one place.
// Claude Code keeps skills made on claude.ai per account (~/.claude/skills/synced/<org>_<account>),
// so a skill made while logged in as one account is missing in the others even though
// ~/.claude/skills itself is shared. KMQ copies those skills into ~/.claude/skills, where every
// account (and every new chat) sees them as /<name>. Anthropic's own skills are left alone.
// Codex reads the same SKILL.md format from ~/.agents/skills (one folder for every Codex account).
// KMQ links each skill missing on one side to the other, so a skill made for Claude or Codex works in both.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { skillDeleteRpc, skillsOverviewRpc, type Skill, type SkillsOverview } from "../../shared/skills";
import { mainClaudeDir } from "../accounts/homes";
import { kmqHome, readJson, writeJson } from "../paseo";

const claudeSkills = join(mainClaudeDir, "skills");
const syncedDir = join(claudeSkills, "synced");
/** Where Codex looks for the user's skills. */
const codexSkills = join(homedir(), ".agents", "skills");
const storePath = join(kmqHome, "skills.json");
const backupRoot = join(kmqHome, "backups", "skills");
/** Written into every copy KMQ makes, so it knows which folders are its own. */
const MARKER = ".kmq-cloud.json";

interface Store {
  /** Cloud skill names the user deleted; KMQ no longer copies them. */
  hidden: string[];
}
interface Marker {
  name: string;
  updatedAt: string;
  from: string;
}
interface CloudSkill {
  name: string;
  description: string;
  updatedAt: string;
  dir: string;
  accounts: number;
}

const readStore = (): Store => ({ hidden: [], ...readJson<Partial<Store>>(storePath, {}) });

function dirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** Skills made by the user on claude.ai (source "plugin"), newest copy per name across accounts. */
function cloudSkills(): Map<string, CloudSkill> {
  const found = new Map<string, CloudSkill>();
  for (const bucket of dirs(syncedDir)) {
    const manifest = readJson<{ skills?: { name: string; description?: string; source?: string; updatedAt?: string }[] }>(
      join(syncedDir, bucket, "manifest.json"),
      {},
    );
    for (const s of manifest.skills ?? []) {
      if (s.source !== "plugin" || !/^[\w.-]+$/.test(s.name)) continue;
      const dir = join(syncedDir, bucket, s.name);
      if (!existsSync(join(dir, "SKILL.md"))) continue;
      const prev = found.get(s.name);
      const updatedAt = s.updatedAt ?? "";
      const entry = { name: s.name, description: s.description ?? "", updatedAt, dir, accounts: (prev?.accounts ?? 0) + 1 };
      if (!prev || updatedAt > prev.updatedAt) found.set(s.name, entry);
      else prev.accounts = entry.accounts;
    }
  }
  return found;
}

const markerOf = (dir: string) => readJson<Marker | null>(join(dir, MARKER), null);

/** Copies each cloud skill into ~/.claude/skills, refreshes stale copies, drops copies of skills gone from claude.ai. */
export function syncCloudSkills(): void {
  const cloud = cloudSkills();
  const { hidden } = readStore();
  for (const s of cloud.values()) {
    if (hidden.includes(s.name)) continue;
    const to = join(claudeSkills, s.name);
    try {
      if (existsSync(to)) {
        const m = markerOf(to);
        if (!m || m.updatedAt >= s.updatedAt) continue; // the user's own folder, or already current
        rmSync(to, { recursive: true, force: true });
      }
      cpSync(s.dir, to, { recursive: true, filter: (src) => !src.includes(".staging") });
      writeJson(join(to, MARKER), { name: s.name, updatedAt: s.updatedAt, from: s.dir } satisfies Marker);
    } catch {
      // A chat reading the folder can lock it on Windows; the next round tries again.
    }
  }
  // Only remove copies once claude.ai has actually synced at least one account.
  if (cloud.size === 0) return;
  for (const name of dirs(claudeSkills)) {
    const dir = join(claudeSkills, name);
    if (markerOf(dir) && !cloud.has(name)) rmSync(dir, { recursive: true, force: true });
  }
}

// ---- Sharing between Claude and Codex ----

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** A real skill folder (not a link) directly in root. */
function ownSkills(root: string): string[] {
  return dirs(root).filter((n) => n !== "synced" && !isLink(join(root, n)) && existsSync(join(root, n, "SKILL.md")));
}

/** A link KMQ made: it points into the other side's skills folder. */
function linkInto(p: string, root: string): boolean {
  if (!isLink(p)) return false;
  try {
    return resolve(dirname(p), readlinkSync(p)).startsWith(root + sep);
  } catch {
    return false;
  }
}

function linkMissing(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const name of ownSkills(from)) {
    const link = join(to, name);
    // lstat, not exists: a broken link of the same name is cleaned below, never overwritten here.
    if (existsSync(link) || isLink(link)) continue;
    try {
      symlinkSync(join(from, name), link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      // No permission for links (Windows without developer mode): that skill stays on one side.
    }
  }
  // Drop links whose skill was deleted or renamed.
  for (const name of dirs(to)) {
    const link = join(to, name);
    if (linkInto(link, from) && !existsSync(join(link, "SKILL.md"))) {
      try {
        unlinkSync(link);
      } catch {
        // Try again next round.
      }
    }
  }
}

/** Every skill of Claude appears for Codex and the other way round. Copies already on both sides stay as they are. */
export function shareSkills(): void {
  linkMissing(claudeSkills, codexSkills);
  linkMissing(codexSkills, claudeSkills);
}

/** Whether name is usable on the other side: its own copy there, or a link. */
const onSide = (root: string, name: string) => existsSync(join(root, name, "SKILL.md"));

function description(dir: string): string {
  try {
    const head = readFileSync(join(dir, "SKILL.md"), "utf8").slice(0, 4000);
    const fm = head.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
    const line = fm.match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? "";
    return line.replace(/^["'>|]\s*|["']$/g, "");
  } catch {
    return "";
  }
}

function modified(dir: string): number {
  try {
    return statSync(join(dir, "SKILL.md")).mtimeMs;
  } catch {
    return 0;
  }
}

function overview(): SkillsOverview {
  const cloud = cloudSkills();
  const skills: Skill[] = [];
  for (const name of ownSkills(claudeSkills)) {
    const dir = join(claudeSkills, name);
    const m = markerOf(dir);
    const c = cloud.get(name);
    skills.push({
      id: `${m ? "cloud" : "local"}:${name}`,
      name,
      description: c?.description || description(dir),
      kind: m ? "cloud" : "local",
      path: dir,
      accounts: m ? c?.accounts : undefined,
      modified: modified(dir),
      shared: onSide(codexSkills, name),
    });
  }
  const mine = new Set(skills.map((x) => x.name));
  for (const name of ownSkills(codexSkills)) {
    if (mine.has(name)) continue; // a copy of a Claude skill: shown once, as that skill
    const dir = join(codexSkills, name);
    skills.push({ id: `codex:${name}`, name, description: description(dir), kind: "codex", path: dir, modified: modified(dir), shared: onSide(claudeSkills, name) });
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, backups: backupRoot };
}

function parseId(id: string): { kind: Skill["kind"]; name: string } {
  const [kind, name] = id.split(/:(.*)/s);
  if (!["local", "codex", "cloud"].includes(kind) || !name || !/^[^\\/]+$/.test(name) || name.startsWith(".")) throw new Error("Skill không hợp lệ.");
  return { kind: kind as Skill["kind"], name };
}

function setHidden(name: string, on: boolean): void {
  const store = readStore();
  store.hidden = store.hidden.filter((n) => n !== name);
  if (on) store.hidden.push(name);
  writeJson(storePath, store);
}

function backup(dir: string, label: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(backupRoot, `${label}-${stamp}`);
  mkdirSync(backupRoot, { recursive: true });
  try {
    renameSync(dir, dest);
  } catch {
    // Different drive or a junction: copy, then remove.
    cpSync(dir, dest, { recursive: true, dereference: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Deleting a skill removes it for Claude and Codex alike; each real copy goes to the backups first. */
function remove(id: string): SkillsOverview {
  const { kind, name } = parseId(id);
  const codexCopy = join(codexSkills, name);
  if (kind === "cloud") {
    setHidden(name, true);
    const dir = join(claudeSkills, name);
    if (markerOf(dir)) rmSync(dir, { recursive: true, force: true });
  } else {
    const dir = join(kind === "codex" ? codexSkills : claudeSkills, name);
    if (!existsSync(dir) || isLink(dir)) throw new Error(`Không thấy skill ${name}.`);
    backup(dir, `${kind}-${name}`);
  }
  if (kind !== "codex" && existsSync(codexCopy) && !isLink(codexCopy)) backup(codexCopy, `codex-${name}`);
  shareSkills(); // drops the links that now point at nothing
  return overview();
}

export function contributeSkills(server: PluginServerContext): () => void {
  const sync = () => {
    try {
      syncCloudSkills();
      shareSkills();
    } catch {
      // Never let a bad manifest break the server.
    }
  };
  sync();
  const timer = setInterval(sync, 5 * 60_000);
  server.handle(skillsOverviewRpc, () => {
    sync();
    return overview();
  });
  server.handle(skillDeleteRpc, ({ id }) => remove(id));
  return () => clearInterval(timer);
}
