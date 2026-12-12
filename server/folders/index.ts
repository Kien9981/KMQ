import type { PluginHookRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  folderPickRpc,
  folderProjectSetRpc,
  folderTagDeleteRpc,
  folderTagSaveRpc,
  foldersOverviewRpc,
  type FolderTag,
  type FoldersOverview,
} from "../../shared/folders";
import { allProjects, isInside, kmqHome, normalize, paseoHome, providerFamily, readJson, setPromptBlock, writeJson } from "../paseo";

interface StoreFile {
  version: 1;
  tags: FolderTag[];
  /** normalized project root → the tags it wears */
  projects: Record<string, { root: string; tags: string[] }>;
  /** Set once the old also-included.json has been turned into tags. */
  importedAlsoIncluded?: boolean;
}

const storePath = join(kmqHome, "folders.json");
const NOTE_TAG = "kmq-folders";

function iconFor(name: string): string {
  return /brain|não|nao|obsidian/i.test(name) ? "🧠" : "📁";
}

/** Turn every folder from the old plugin into a tag, and give each project the tags it had. */
function importAlsoIncluded(data: StoreFile): void {
  const old = readJson<{ projects?: Record<string, { root: string; folders: string[]; rules?: Record<string, string> }> }>(
    join(paseoHome, "also-included.json"),
    {},
  );
  for (const entry of Object.values(old.projects ?? {})) {
    const ids: string[] = [];
    for (const folder of entry.folders ?? []) {
      const rule = entry.rules?.[normalize(folder)] ?? "";
      let tag = data.tags.find(
        (t) => t.folders.length === 1 && normalize(t.folders[0].path) === normalize(folder) && t.folders[0].rule === rule,
      );
      if (!tag) {
        const name = basename(folder);
        tag = { id: randomUUID(), name, icon: iconFor(name), folders: [{ path: folder, rule }] };
        data.tags.push(tag);
      }
      ids.push(tag.id);
    }
    if (ids.length === 0) continue;
    const key = normalize(entry.root);
    const p = data.projects[key] ?? { root: entry.root, tags: [] };
    for (const id of ids) if (!p.tags.includes(id)) p.tags.push(id);
    data.projects[key] = p;
  }
  data.importedAlsoIncluded = true;
}

function read(): StoreFile {
  const raw = readJson<Partial<StoreFile>>(storePath, {});
  const data: StoreFile = {
    version: 1,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    projects: raw.projects ?? {},
    importedAlsoIncluded: raw.importedAlsoIncluded,
  };
  if (!data.importedAlsoIncluded) {
    importAlsoIncluded(data);
    writeJson(storePath, data);
  }
  return data;
}

function overview(d = read()): FoldersOverview {
  return {
    tags: d.tags.map((t) => ({ ...t, missing: t.folders.filter((f) => !existsSync(f.path)).map((f) => f.path) })),
    projects: allProjects().map((p) => ({ ...p, tags: d.projects[normalize(p.path)]?.tags ?? [] })),
  };
}

function update(fn: (d: StoreFile) => void): FoldersOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  return overview(d);
}

function cleanTag(input: Omit<FolderTag, "id"> & { id?: string }): FolderTag {
  const name = input.name.trim();
  if (!name) throw new Error("Đặt tên cho thẻ.");
  const folders: FolderTag["folders"] = [];
  for (const f of input.folders) {
    const raw = f.path.trim().replace(/^"(.*)"$/, "$1");
    if (!raw) continue;
    const path = resolve(raw);
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`Không tìm thấy thư mục: ${path}`);
    if (folders.some((x) => normalize(x.path) === normalize(path))) continue;
    folders.push({ path, rule: f.rule.trim() });
  }
  if (folders.length === 0) throw new Error("Thẻ cần ít nhất một thư mục.");
  return { id: input.id || randomUUID(), name, icon: input.icon.trim() || "📁", folders };
}

// ---- Injection into new agents ----

/** Folders for an agent started in cwd: every tag of every project root that contains cwd. */
function foldersForCwd(cwd: string): { path: string; rule: string }[] {
  const d = read();
  const found: { path: string; rule: string }[] = [];
  for (const p of Object.values(d.projects)) {
    if (!isInside(cwd, p.root)) continue;
    for (const id of p.tags) {
      const tag = d.tags.find((t) => t.id === id);
      for (const f of tag?.folders ?? []) {
        if (!existsSync(f.path) || normalize(f.path) === normalize(cwd)) continue;
        if (found.some((x) => normalize(x.path) === normalize(f.path))) continue;
        found.push(f);
      }
    }
  }
  return found;
}

function merge(existing: unknown, extra: string[]): string[] {
  const list = Array.isArray(existing) ? existing.filter((v): v is string => typeof v === "string") : [];
  for (const f of extra) if (!list.some((v) => normalize(v) === normalize(f))) list.push(f);
  return list;
}

function injectFolders({ request }: { request: PluginHookRequests["agent.create.before"] }) {
  const entries = foldersForCwd(request.config.cwd);
  if (entries.length === 0) return;
  const paths = entries.map((e) => e.path);
  const config = { ...request.config };
  const options = { ...((config.providerOptions as Record<string, unknown> | undefined) ?? {}) };
  const family = providerFamily(String(config.provider));
  if (family === "claude") {
    options.additionalDirectories = merge(options.additionalDirectories, paths);
  } else if (family === "codex") {
    const sww = { ...((options.sandbox_workspace_write as Record<string, unknown> | undefined) ?? {}) };
    sww.writable_roots = merge(sww.writable_roots, paths);
    options.sandbox_workspace_write = sww;
  }
  config.providerOptions = options;

  const hasRules = entries.some((e) => e.rule);
  const body =
    "This project also includes these folders. You may read and edit them" +
    (hasRules ? ", except where a folder's rule from the user says otherwise; those rules take precedence" : "") +
    ":\n" +
    entries.map((e) => (e.rule ? `- ${e.path}\n  Rule: ${e.rule.replace(/\s*\n\s*/g, " ")}` : `- ${e.path}`)).join("\n");
  // Drop the old plugin's block too, so an agent never gets the same folders twice.
  config.systemPrompt = setPromptBlock(setPromptBlock(config.systemPrompt, "also-included", null), NOTE_TAG, body);
  return { ...request, config };
}

// ---- Native folder picker ----

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((res) =>
    execFile(cmd, args, { windowsHide: true, timeout: 10 * 60_000 }, (err, out) =>
      res(err ? null : String(out).trim() || null),
    ),
  );
}

async function pickFolder(start?: string): Promise<string | null> {
  const dir = start && existsSync(start) ? start : undefined;
  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$d.ShowNewFolderButton = $true",
      dir ? `$d.SelectedPath = '${dir.replace(/'/g, "''")}'` : "",
      "$f = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}",
      "if ($d.ShowDialog($f) -eq 'OK') { [Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output $d.SelectedPath }",
    ].filter(Boolean).join("; ");
    return run("powershell.exe", ["-NoProfile", "-STA", "-Command", ps]);
  }
  if (process.platform === "darwin") {
    const loc = dir ? ` default location POSIX file "${dir.replace(/"/g, '\\"')}"` : "";
    return run("osascript", ["-e", `POSIX path of (choose folder${loc})`]);
  }
  const z = await run("zenity", ["--file-selection", "--directory", ...(dir ? [`--filename=${dir}/`] : [])]);
  if (z !== null) return z;
  return run("kdialog", ["--getexistingdirectory", dir ?? "."]);
}

// ---- Wiring ----

export function contributeFolders(server: PluginServerContext): () => void {
  server.handle(foldersOverviewRpc, () => overview());
  server.handle(folderPickRpc, async ({ start }) => ({ path: await pickFolder(start) }));
  server.handle(folderTagSaveRpc, ({ tag }) => {
    const clean = cleanTag(tag);
    return update((d) => {
      const i = d.tags.findIndex((t) => t.id === clean.id);
      if (i >= 0) d.tags[i] = clean;
      else d.tags.push(clean);
    });
  });
  server.handle(folderTagDeleteRpc, ({ id }) =>
    update((d) => {
      d.tags = d.tags.filter((t) => t.id !== id);
      for (const [key, p] of Object.entries(d.projects)) {
        p.tags = p.tags.filter((t) => t !== id);
        if (p.tags.length === 0) delete d.projects[key];
      }
    }),
  );
  server.handle(folderProjectSetRpc, ({ projectRoot, tags }) =>
    update((d) => {
      const key = normalize(projectRoot);
      const known = tags.filter((t) => d.tags.some((x) => x.id === t));
      if (known.length === 0) delete d.projects[key];
      else d.projects[key] = { root: projectRoot, tags: known };
    }),
  );
  const stop = server.addHook("agent.create.before", async (p) => injectFolders(p));
  return () => stop();
}
