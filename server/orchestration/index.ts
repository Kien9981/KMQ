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
import { accounts, allProjects, kmqHome, normalize, paseoHome, projectForCwd, providerFamily, readJson, setPromptBlock, writeJson } from "../paseo";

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

/**
 * A note that hands work to the `codex` CLI gets the list of Codex accounts, so when one hits its
 * usage limit the leader reruns on the next account instead of stopping. Built per agent from
 * Paseo's config, so a newly added account is picked up without editing the note.
 */
function codexAccountsNote(note: string): string {
  if (!/codex/i.test(note)) return "";
  const list = accounts().filter((a) => a.family === "codex" && existsSync(join(a.configDir, "auth.json")));
  if (list.length < 2) return "";
  const lines = list.map((a, i) => `  ${i + 1}. ${a.label}: CODEX_HOME="${a.configDir}"`);
  return [
    "",
    "",
    "Tài khoản Codex (KMQ tự cập nhật):",
    ...lines,
    "- Mặc định `codex` dùng tài khoản 1. Nếu Codex báo hết giới hạn (usage limit / rate limit / quota, \"You've hit your usage limit\"...), chạy lại đúng lệnh đó với tài khoản kế tiếp bằng cách đặt biến môi trường trước lệnh, ví dụ: `CODEX_HOME=\"<thư mục>\" codex exec ...` (Bash) hoặc `$env:CODEX_HOME=\"<thư mục>\"; codex exec ...` (PowerShell).",
    "- Thử lần lượt đến hết danh sách. Báo người dùng đã chuyển sang tài khoản nào. Chỉ dừng khi mọi tài khoản đều hết giới hạn, kèm lỗi cụ thể.",
  ].join("\n");
}

function injectStyle({ request }: { request: PluginBeforeRequests["agent.create"] }) {
  const config = { ...request.config };
  const family = providerFamily(String(config.provider));
  const style = styleFor(config.cwd, read());
  const applies = !!style && (style.target === "all" || style.target === family);
  // Always drop the old plugin's block, so an agent never gets two leader notes.
  const body = applies ? style!.note + codexAccountsNote(style!.note) : null;
  const next = setPromptBlock(setPromptBlock(config.systemPrompt, "leader-mode", null), NOTE_TAG, body);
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
