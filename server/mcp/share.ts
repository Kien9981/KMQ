// MCP files to hand to someone else: export with secrets blanked, find received ones, install them.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, join } from "node:path";
import type { ImportServer, InboxFile } from "../../shared/mcp";
import { installNew, type InstallResult, type NewServer } from "./install";
import { catalog, describe, type ServerConfig } from "./sources";

const MARK = "<<ĐIỀN: ";
const SUFFIX = ".kmq-mcp.json";
const SECRET = /key|token|secret|password|passwd|auth|bearer|cookie|credential/i;

interface Bundle {
  kmq: "mcp";
  version: 1;
  exportedAt: string;
  from: string;
  /** Sender's own words for the receiver. */
  note?: string;
  servers: (NewServer & { about?: string | null; setup?: string[] })[];
}

const looksLocal = (s: string) => /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\");
const localUrl = (u: string) => /^\w+:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);
const pathsIn = (s: string) => s.match(/[A-Za-z]:[\\/][^"'\s;,]*/g) ?? [];

const APPS = /\b(blender|unity|substance|photoshop|illustrator|figma-desktop|houdini|maya|3ds ?max|unreal|godot|after ?effects|premiere|davinci)\b/i;

/** Why this server won't just run on another machine; empty means it will. */
export function setupReasons(c: ServerConfig): string[] {
  const out: string[] = [];
  if (c.type !== "stdio") {
    if (localUrl(c.url)) out.push(`Cần app chạy trên máy (${c.url})`);
    return out;
  }
  const paths = [c.command, ...(c.args ?? []), ...Object.values(c.env ?? {})].flatMap((v) => (looksLocal(v) ? [v] : pathsIn(v)));
  for (const p of [...new Set(paths)]) out.push(`Trỏ tới file trên máy: ${p}`);
  for (const v of [...(c.args ?? []), ...Object.values(c.env ?? {})]) if (localUrl(v)) out.push(`Cần app chạy trên máy (${v})`);
  // Bridges to a desktop app: the package installs itself, but the app and its add-on must be set up by hand.
  const app = APPS.exec([c.command, ...(c.args ?? [])].join(" "));
  if (app && !out.some((r) => r.startsWith("Trỏ tới"))) out.push(`Cần cài ${app[1]} và bật add-on MCP trong đó`);
  return [...new Set(out)];
}

/** Blank secrets passed as arguments: "--api-key xyz" and "--api-key=xyz". */
function blankArgs(name: string, args: string[] | undefined, out: string[]): string[] | undefined {
  if (!args) return args;
  const next = [...args];
  for (let i = 0; i < next.length; i++) {
    const a = next[i];
    const eq = /^(--?[\w-]+)=(.+)$/.exec(a);
    if (eq && SECRET.test(eq[1]) && !eq[2].startsWith(MARK)) {
      const k = eq[1].replace(/^-+/, "");
      next[i] = `${eq[1]}=${MARK}${k}>>`;
      out.push(`${name}.${k}`);
    } else if (/^--?[\w-]+$/.test(a) && SECRET.test(a) && i + 1 < next.length && !next[i + 1].startsWith("-") && !next[i + 1].startsWith(MARK)) {
      const k = a.replace(/^-+/, "");
      next[i + 1] = `${MARK}${k}>>`;
      out.push(`${name}.${k}`);
      i++;
    }
  }
  return next;
}

function blank(name: string, rec: Record<string, string> | undefined, out: string[]): Record<string, string> | undefined {
  if (!rec) return rec;
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (SECRET.test(k) && v && !v.startsWith(MARK)) {
      next[k] = `${MARK}${k}>>`;
      out.push(`${name}.${k}`);
    } else next[k] = v;
  }
  return next;
}

function downloads(): string {
  const d = join(homedir(), "Downloads");
  return existsSync(d) ? d : homedir();
}

export function exportServers(names: string[], about: (name: string) => string | null, note?: string): { file: string; json: string; blanked: string[] } {
  const blanked: string[] = [];
  const servers = catalog()
    .filter((e) => names.includes(e.name))
    .map((e) => {
      const c = e.config;
      const config: ServerConfig =
        c.type === "stdio" ? { ...c, args: blankArgs(e.name, c.args, blanked), env: blank(e.name, c.env, blanked) } : { ...c, headers: blank(e.name, c.headers, blanked) };
      return { name: e.name, config, startupTimeoutSec: e.startupTimeoutSec, about: about(e.name), setup: setupReasons(c) };
    });
  if (servers.length === 0) throw new Error("Không tìm thấy MCP nào để xuất.");
  const bundle: Bundle = { kmq: "mcp", version: 1, exportedAt: new Date().toISOString(), from: hostname(), note: note?.trim() || undefined, servers };
  const json = JSON.stringify(bundle, null, 2);
  const stem = servers.length === 1 ? servers[0].name : `${servers.length}-mcp`;
  const file = join(downloads(), `${stem.replace(/[^\w.-]+/g, "_")}${SUFFIX}`);
  mkdirSync(downloads(), { recursive: true });
  writeFileSync(file, json, "utf8");
  return { file, json, blanked };
}

function parse(text: string): Bundle {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("Không đọc được: nội dung không phải JSON.");
  }
  const b = raw as Partial<Bundle> & { mcpServers?: Record<string, Record<string, unknown>> };
  // Also take a plain Claude-style { "mcpServers": { … } } block, the usual way MCPs are shared online.
  if (!b.servers && b.mcpServers && typeof b.mcpServers === "object") {
    const servers = Object.entries(b.mcpServers).flatMap(([name, r]) => {
      if (typeof r?.url === "string") return [{ name, config: { type: r.type === "sse" ? "sse" : "http", url: r.url, headers: r.headers } as ServerConfig }];
      if (typeof r?.command === "string") return [{ name, config: { type: "stdio", command: r.command, args: r.args, env: r.env } as ServerConfig }];
      return [];
    });
    return { kmq: "mcp", version: 1, exportedAt: "", from: "", servers };
  }
  if (b.kmq !== "mcp" || !Array.isArray(b.servers)) throw new Error("Đây không phải file MCP của KMQ.");
  return b as Bundle;
}

function load(src: { file?: string; text?: string }): Bundle {
  if (src.text?.trim()) return parse(src.text);
  if (src.file) return parse(readFileSync(src.file, "utf8"));
  throw new Error("Chưa có file hay nội dung để cài.");
}


function warnings(c: ServerConfig): string[] {
  if (c.type !== "stdio") return [];
  const out: string[] = [];
  for (const p of [c.command, ...(c.args ?? [])]) {
    if (looksLocal(p) && !existsSync(p)) out.push(`Máy này chưa có ${p}`);
  }
  return out;
}

function needs(c: ServerConfig): string[] {
  const rec = c.type === "stdio" ? c.env : c.headers;
  const keys = Object.entries(rec ?? {})
    .filter(([, v]) => typeof v === "string" && v.startsWith(MARK))
    .map(([k]) => k);
  if (c.type === "stdio") for (const a of c.args ?? []) {
    const m = a.indexOf(MARK);
    if (m >= 0) keys.push(a.slice(m + MARK.length).replace(/>>$/, ""));
  }
  return keys;
}

/** Still needs setting up on this machine: a local file it lacks, or an app that must run here. */
function setupHere(s: Bundle["servers"][number]): string[] {
  return setupReasons(s.config).filter((r) => {
    const m = /^Trỏ tới file trên máy: (.+)$/.exec(r);
    return !m || !existsSync(m[1]);
  });
}

export function previewImport(src: { file?: string; text?: string }): { servers: ImportServer[]; from: string | null; note: string | null } {
  const b = load(src);
  const taken = new Set(catalog().map((e) => e.name));
  return {
    from: b.from || null,
    note: b.note ?? null,
    servers: b.servers.map((s) => ({
      name: s.name,
      transport: s.config.type,
      target: describe(s.config),
      about: s.about ?? null,
      exists: taken.has(s.name),
      needs: needs(s.config),
      warnings: warnings(s.config),
      setup: setupHere(s),
    })),
  };
}

function fillIn(name: string, rec: Record<string, string> | undefined, fill: Record<string, string>) {
  if (!rec) return rec;
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) next[k] = v.startsWith(MARK) ? (fill[`${name}.${k}`] ?? "").trim() : v;
  return next;
}

function fillArgs(name: string, args: string[] | undefined, fill: Record<string, string>) {
  return args?.map((a) => {
    const m = a.indexOf(MARK);
    if (m < 0) return a;
    const k = a.slice(m + MARK.length).replace(/>>$/, "");
    return a.slice(0, m) + (fill[`${name}.${k}`] ?? "").trim();
  });
}

export interface SetupJob {
  note: string | null;
  from: string | null;
  servers: { name: string; about: string | null; config: ServerConfig; reasons: string[] }[];
}

export function importServers(src: { file?: string; text?: string; names: string[]; fill: Record<string, string> }): InstallResult & { setup: SetupJob | null } {
  const b = load(src);
  const pick = b.servers
    .filter((s) => src.names.includes(s.name))
    .map((s) => {
      const c = s.config;
      const config: ServerConfig =
        c.type === "stdio" ? { ...c, args: fillArgs(s.name, c.args, src.fill), env: fillIn(s.name, c.env, src.fill) } : { ...c, headers: fillIn(s.name, c.headers, src.fill) };
      return { name: s.name, config, startupTimeoutSec: s.startupTimeoutSec, about: s.about ?? null, reasons: setupHere(s) };
    });
  if (pick.length === 0) throw new Error("Chưa chọn MCP nào để cài.");
  const result = installNew(pick.map(({ name, config, startupTimeoutSec }) => ({ name, config, startupTimeoutSec })));
  const todo = pick.filter((p) => p.reasons.length);
  const setup = todo.length
    ? { note: b.note ?? null, from: b.from || null, servers: todo.map(({ name, about, config, reasons }) => ({ name, about, config, reasons })) }
    : null;
  return { ...result, setup };
}

/** KMQ MCP files in Downloads and on the Desktop, newest first. */
export function inbox(): InboxFile[] {
  const dirs = [join(homedir(), "Downloads"), join(homedir(), "Desktop"), join(homedir(), "Documents", "Zalo Received Files")];
  const out: InboxFile[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.toLowerCase().endsWith(SUFFIX)) continue;
      const path = join(dir, n);
      try {
        const b = parse(readFileSync(path, "utf8"));
        out.push({ path, name: basename(path), servers: b.servers.map((s) => s.name), modifiedAt: statSync(path).mtime.toISOString() });
      } catch {
        // Not ours, or broken: leave it out.
      }
    }
  }
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 12);
}
