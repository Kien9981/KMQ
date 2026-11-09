import type { PluginBeforeRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  orchDeleteStyleRpc,
  orchOverviewRpc,
  orchSaveStyleRpc,
  orchSetDefaultRpc,
  orchSetProjectRpc,
  type OrchestrationOverview,
  type Style,
} from "../../shared/orchestration";
import { allProjects, kmqHome, normalize, paseoHome, projectForCwd, providerFamily, readJson, setPromptBlock, writeJson } from "../paseo";

interface StoreFile {
  version: 1;
  styles: Style[];
  defaultStyle: string | null;
  /** normalized project root → style id or "none"; missing means "default" */
  projects: Record<string, { root: string; pick: string }>;
  importedLeaderMode?: boolean;
}

const storePath = join(kmqHome, "orchestration.json");
const NOTE_TAG = "kmq-orchestration";

/** The old leader-mode plugin's note becomes the first style, and the default, so agents behave as before. */
function importLeaderMode(d: StoreFile): void {
  d.importedLeaderMode = true;
  const path = join(paseoHome, "leader-mode.md");
  if (!existsSync(path)) return;
  const note = readFileSync(path, "utf8").trim();
  if (!note) return;
  const style: Style = { id: randomUUID(), name: "Leader + Codex vẽ", icon: "👑", target: "claude", note };
  d.styles.push(style);
  d.defaultStyle ??= style.id;
}

function read(): StoreFile {
  const raw = readJson<Partial<StoreFile>>(storePath, {});
  const d: StoreFile = {
    version: 1,
    styles: Array.isArray(raw.styles) ? raw.styles : [],
    defaultStyle: raw.defaultStyle ?? null,
    projects: raw.projects ?? {},
    importedLeaderMode: raw.importedLeaderMode,
  };
  if (!d.importedLeaderMode) {
    importLeaderMode(d);
    writeJson(storePath, d);
  }
  return d;
}

function overview(d = read()): OrchestrationOverview {
  return {
    styles: d.styles,
    defaultStyle: d.defaultStyle,
    projects: allProjects().map((p) => ({ ...p, pick: d.projects[normalize(p.path)]?.pick ?? "default" })),
  };
}

function update(fn: (d: StoreFile) => void): OrchestrationOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  return overview(d);
}

/** The style a new agent in cwd gets, if any. */
function styleFor(cwd: string, d: StoreFile): Style | undefined {
  const project = projectForCwd(cwd);
  const pick = (project && d.projects[normalize(project.path)]?.pick) || "default";
  const id = pick === "default" ? d.defaultStyle : pick === "none" ? null : pick;
  return id ? d.styles.find((s) => s.id === id) : undefined;
}

function injectStyle({ request }: { request: PluginBeforeRequests["agent.create"] }) {
  const config = { ...request.config };
  const family = providerFamily(String(config.provider));
  const style = styleFor(config.cwd, read());
  const applies = !!style && (style.target === "all" || style.target === family);
  // Always drop the old plugin's block, so an agent never gets two leader notes.
  const next = setPromptBlock(setPromptBlock(config.systemPrompt, "leader-mode", null), NOTE_TAG, applies ? style!.note : null);
  if (next === (config.systemPrompt ?? "")) return;
  config.systemPrompt = next;
  return { ...request, config };
}

export function contributeOrchestration(server: PluginServerContext): () => void {
  server.handle(orchOverviewRpc, () => overview());
  server.handle(orchSaveStyleRpc, ({ style }) => {
    const name = style.name.trim();
    const note = style.note.trim();
    if (!name) throw new Error("Đặt tên cho kiểu phối hợp.");
    if (!note) throw new Error("Viết hướng dẫn cho agent.");
    const clean: Style = { id: style.id || randomUUID(), name, icon: style.icon.trim() || "🤝", target: style.target, note };
    return update((d) => {
      const i = d.styles.findIndex((s) => s.id === clean.id);
      if (i >= 0) d.styles[i] = clean;
      else d.styles.push(clean);
    });
  });
  server.handle(orchDeleteStyleRpc, ({ id }) =>
    update((d) => {
      d.styles = d.styles.filter((s) => s.id !== id);
      if (d.defaultStyle === id) d.defaultStyle = null;
      for (const [key, p] of Object.entries(d.projects)) if (p.pick === id) delete d.projects[key];
    }),
  );
  server.handle(orchSetDefaultRpc, ({ id }) =>
    update((d) => {
      d.defaultStyle = id && d.styles.some((s) => s.id === id) ? id : null;
    }),
  );
  server.handle(orchSetProjectRpc, ({ projectRoot, pick }) =>
    update((d) => {
      const key = normalize(projectRoot);
      if (pick === "default") delete d.projects[key];
      else if (pick === "none" || d.styles.some((s) => s.id === pick)) d.projects[key] = { root: projectRoot, pick };
    }),
  );
  const stop = server.before("agent.create", injectStyle);
  return () => stop();
}
