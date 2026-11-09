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
  servers: (NewServer & { about?: string | null })[];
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

export function exportServers(names: string[], about: (name: string) => string | null): { file: string; json: string; blanked: string[] } {
  const blanked: string[] = [];
  const servers = catalog()
    .filter((e) => names.includes(e.name))
    .map((e) => {
      const c = e.config;
      const config: ServerConfig =
        c.type === "stdio" ? { ...c, env: blank(e.name, c.env, blanked) } : { ...c, headers: blank(e.name, c.headers, blanked) };
      return { name: e.name, config, startupTimeoutSec: e.startupTimeoutSec, about: about(e.name) };
    });
  if (servers.length === 0) throw new Error("Không tìm thấy MCP nào để xuất.");
  const bundle: Bundle = { kmq: "mcp", version: 1, exportedAt: new Date().toISOString(), from: hostname(), servers };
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

const looksLocal = (s: string) => /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\");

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
  return Object.entries(rec ?? {})
    .filter(([, v]) => typeof v === "string" && v.startsWith(MARK))
    .map(([k]) => k);
}

export function previewImport(src: { file?: string; text?: string }): { servers: ImportServer[]; from: string | null } {
  const b = load(src);
  const taken = new Set(catalog().map((e) => e.name));
  return {
    from: b.from || null,
    servers: b.servers.map((s) => ({
      name: s.name,
      transport: s.config.type,
      target: describe(s.config),
      about: s.about ?? null,
      exists: taken.has(s.name),
      needs: needs(s.config),
      warnings: warnings(s.config),
    })),
  };
}

function fillIn(name: string, rec: Record<string, string> | undefined, fill: Record<string, string>) {
  if (!rec) return rec;
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) next[k] = v.startsWith(MARK) ? (fill[`${name}.${k}`] ?? "").trim() : v;
  return next;
}

export function importServers(src: { file?: string; text?: string; names: string[]; fill: Record<string, string> }): InstallResult {
  const b = load(src);
  const pick = b.servers
    .filter((s) => src.names.includes(s.name))
    .map((s) => {
      const c = s.config;
      const config: ServerConfig =
        c.type === "stdio" ? { ...c, env: fillIn(s.name, c.env, src.fill) } : { ...c, headers: fillIn(s.name, c.headers, src.fill) };
      return { name: s.name, config, startupTimeoutSec: s.startupTimeoutSec };
    });
  if (pick.length === 0) throw new Error("Chưa chọn MCP nào để cài.");
  return installNew(pick);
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
