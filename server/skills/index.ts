// Skills the user made, in one place.
// Claude Code keeps skills made on claude.ai per account (~/.claude/skills/synced/<org>_<account>),
// so a skill made while logged in as one account is missing in the others even though
// ~/.claude/skills itself is shared. KMQ copies those skills into ~/.claude/skills, where every
// account (and every new chat) sees them as /<name>. Anthropic's own skills are left alone.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { skillDeleteRpc, skillRestoreRpc, skillsOverviewRpc, type Skill, type SkillsOverview } from "../../shared/skills";
import { mainClaudeDir } from "../accounts/homes";
import { kmqHome, readJson, writeJson } from "../paseo";

const claudeSkills = join(mainClaudeDir, "skills");
const syncedDir = join(claudeSkills, "synced");
const codexSkills = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "skills");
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
  const { hidden } = readStore();
  const skills: Skill[] = [];
  for (const name of dirs(claudeSkills)) {
    if (name === "synced") continue;
    const dir = join(claudeSkills, name);
    if (!existsSync(join(dir, "SKILL.md"))) continue;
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
    });
  }
  for (const name of hidden) {
    const c = cloud.get(name);
    if (!c || skills.some((s) => s.name === name)) continue;
    skills.push({ id: `cloud:${name}`, name, description: c.description, kind: "cloud", path: c.dir, accounts: c.accounts, hidden: true, modified: modified(c.dir) });
  }
  for (const name of dirs(codexSkills)) {
    const dir = join(codexSkills, name);
    if (!existsSync(join(dir, "SKILL.md"))) continue;
    skills.push({ id: `codex:${name}`, name, description: description(dir), kind: "codex", path: dir, modified: modified(dir) });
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

function remove(id: string): SkillsOverview {
  const { kind, name } = parseId(id);
  if (kind === "cloud") {
    setHidden(name, true);
    const dir = join(claudeSkills, name);
    if (markerOf(dir)) rmSync(dir, { recursive: true, force: true });
    return overview();
  }
  const dir = join(kind === "codex" ? codexSkills : claudeSkills, name);
  if (!existsSync(dir)) throw new Error(`Không thấy skill ${name}.`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(backupRoot, `${kind}-${name}-${stamp}`);
  mkdirSync(backupRoot, { recursive: true });
  try {
    renameSync(dir, dest);
  } catch {
    // Different drive or a junction: copy, then remove.
    cpSync(dir, dest, { recursive: true, dereference: true });
    rmSync(dir, { recursive: true, force: true });
  }
  return overview();
}

export function contributeSkills(server: PluginServerContext): () => void {
  const sync = () => {
    try {
      syncCloudSkills();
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
  server.handle(skillRestoreRpc, ({ id }) => {
    const { kind, name } = parseId(id);
    if (kind !== "cloud") throw new Error("Chỉ khôi phục được skill từ claude.ai.");
    setHidden(name, false);
    sync();
    return overview();
  });
  return () => clearInterval(timer);
}
