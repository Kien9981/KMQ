// Making an MCP config travel between machines: find the paths and commands it leans on, say where the MCP comes
// from, carry a hand-written MCP's own source along, and on the receiving side point it at this machine.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, join, relative, resolve, sep } from "node:path";
import { kmqHome } from "../paseo";
import type { ServerConfig } from "./sources";

export const osLabel = (p: string = process.platform) => ({ win32: "Windows", darwin: "macOS", linux: "Linux" })[p as "win32"] ?? p;

// ---- Paths in a config, whatever OS wrote them ----

const WIN = /^[A-Za-z]:[\\/](?![\\/])|^\\\\/;
/** Two segments at least, so "/c" or "/?" (cmd switches) don't count. */
const POSIX = /^(~[\\/]|\/[^\s/]+\/)/;
export const isPath = (s: string) => WIN.test(s) || POSIX.test(s);
export const localUrl = (u: string) => /^\w+:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);

/** Paths in a value: the whole value, or ones inside it ("--root=/home/x", "C:\x;D:\y"). */
export function pathsIn(s: string): string[] {
  if (isPath(s)) return [s];
  const out: string[] = [...(s.match(/(?<![\w])[A-Za-z]:[\\/](?![\\/])[^"'\s;,]*/g) ?? [])];
  for (const m of s.matchAll(/(?:^|[=\s"',;])((?:~|\/[^\s/"',;:]+)\/[^\s"',;]*)/g)) out.push(m[1]);
  return out;
}

export const expandHome = (p: string) => (/^~[\\/]/.test(p) ? join(homedir(), p.slice(2)) : p);
const segments = (p: string) => p.split(/[\\/]+/).filter(Boolean);
const base = (p: string) => segments(p).pop() ?? p;

/** Every value of a stdio config that may hold a path, with where it sits. */
function values(c: ServerConfig): string[] {
  if (c.type !== "stdio") return [];
  return [c.command, ...(c.args ?? []), ...Object.values(c.env ?? {})];
}

export function allPaths(c: ServerConfig): string[] {
  return [...new Set(values(c).flatMap(pathsIn))];
}

// ---- Commands ----

/** Is this command runnable here: an existing file, or a name on PATH. */
export function onPath(cmd: string): boolean {
  if (isPath(cmd)) return existsSync(expandHome(cmd));
  if (/[\\/]/.test(cmd)) return existsSync(resolve(cmd));
  const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").map((e) => e.toLowerCase())] : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const e of exts) if (existsSync(join(dir, cmd + e))) return true;
  }
  return false;
}

const RUNTIMES: Record<string, { names: string[]; install: string }> = {
  python: { names: process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"], install: "Python 3 (python.org)" },
  node: { names: ["node"], install: "Node.js LTS (nodejs.org)" },
  npx: { names: ["npx"], install: "Node.js LTS (nodejs.org), có sẵn npx" },
  bunx: { names: ["bunx"], install: "Bun (bun.sh)" },
  uvx: { names: ["uvx"], install: "uv (docs.astral.sh/uv)" },
  uv: { names: ["uv"], install: "uv (docs.astral.sh/uv)" },
  pipx: { names: ["pipx"], install: "pipx (pipx.pypa.io)" },
  docker: { names: ["docker"], install: "Docker Desktop" },
  deno: { names: ["deno"], install: "Deno (deno.com)" },
  bun: { names: ["bun"], install: "Bun (bun.sh)" },
};

/** "python3.11.exe" → "python", "npx.cmd" → "npx". */
function runtimeOf(cmd: string): string | null {
  const b = base(cmd).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  if (/^python(\d+(\.\d+)?)?$/.test(b) || b === "py") return "python";
  return RUNTIMES[b] ? b : null;
}

/** A command the sender gave as a full path this machine lacks: the same runtime or program by name, if it is on PATH. */
function portableCommand(cmd: string): string | null {
  if (!isPath(cmd) || existsSync(expandHome(cmd))) return null;
  const rt = runtimeOf(cmd);
  if (rt) return RUNTIMES[rt].names.find(onPath) ?? null;
  const name = base(cmd).replace(/\.exe$/i, "");
  return onPath(name) ? name : null;
}

/** What to tell someone whose machine lacks this command. */
export function missingCommand(cmd: string): string {
  const rt = runtimeOf(cmd);
  return rt ? `Máy này chưa có ${base(cmd)}: cần cài ${RUNTIMES[rt].install}` : `Máy này chưa có lệnh ${cmd}`;
}

// ---- Where an MCP comes from ----

export interface Origin {
  kind: "npm" | "pypi" | "docker" | "git" | "local" | "program" | "remote";
  /** Package, image or program name. */
  name?: string;
  /** git: clone URL (credentials stripped) and the commit the sender runs. */
  repo?: string;
  commit?: string;
  /** git: the script's path inside the repo; local: the script's path on the sender's machine. */
  path?: string;
}

export function originText(o: Origin | undefined): string | null {
  if (!o) return null;
  switch (o.kind) {
    case "npm":
      return `Gói npm ${o.name} (tự tải khi chạy bằng npx, hoặc npm i -g ${o.name})`;
    case "pypi":
      return `Gói Python ${o.name} trên PyPI (uvx/pipx tự tải, hoặc pip install ${o.name})`;
    case "docker":
      return `Docker image ${o.name}`;
    case "git":
      return `Mã nguồn trong git ${o.repo}${o.commit ? ` (commit ${o.commit.slice(0, 10)})` : ""}, file ${o.path}`;
    case "local":
      return `MCP tự viết, không có trên mạng: ${o.path}`;
    case "program":
      return `Chương trình cài trên máy người gửi: ${o.name}`;
    case "remote":
      return "Dịch vụ trên mạng, không cần cài gì";
  }
}

function firstPositional(args: string[], withValue: string[] = []): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-")) {
      if (withValue.includes(a)) i++;
      continue;
    }
    return a;
  }
}

function valueOf(args: string[], ...flags: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    for (const f of flags) {
      if (args[i] === f) return args[i + 1];
      if (args[i].startsWith(f + "=")) return args[i].slice(f.length + 1);
    }
  }
}

const pkgName = (spec: string) => spec.replace(/(?<=.)@[^/]*$/, "").replace(/[=<>~!].*$/, "");

/** The npm/PyPI package a path sits in: ".../node_modules/@scope/name/build/index.js" → "@scope/name". */
function packageInPath(p: string): Origin | null {
  const seg = segments(p);
  const nm = seg.lastIndexOf("node_modules");
  if (nm >= 0 && seg[nm + 1]) return { kind: "npm", name: seg[nm + 1].startsWith("@") ? `${seg[nm + 1]}/${seg[nm + 2] ?? ""}` : seg[nm + 1] };
  const sp = seg.findIndex((s) => s === "site-packages" || s === "dist-packages");
  if (sp >= 0 && seg[sp + 1]) return { kind: "pypi", name: seg[sp + 1].replace(/\.py$/, "").replace(/-[\d.]+\.dist-info$/, "") };
  return null;
}

/** git repo holding this path: its root, origin URL (no credentials) and current commit. */
function gitInfo(path: string): { root: string; repo?: string; commit?: string } | null {
  let dir = dirname(path);
  for (let i = 0; i < 30; i++) {
    const g = join(dir, ".git");
    if (existsSync(g)) {
      let gitDir = g;
      try {
        if (statSync(g).isFile()) gitDir = resolve(dir, readFileSync(g, "utf8").replace(/^gitdir:\s*/, "").trim());
      } catch {
        return { root: dir };
      }
      const read = (f: string) => {
        try {
          return readFileSync(join(gitDir, f), "utf8");
        } catch {
          return "";
        }
      };
      const conf = read("config") || read("../../config"); // worktrees keep the config in the main .git
      const url = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(conf)?.[1];
      const head = read("HEAD").trim();
      const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
      let commit = ref ? read(ref).trim() : head;
      if (ref && !commit) commit = new RegExp(`^([0-9a-f]{40}) ${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").exec(read("packed-refs"))?.[1] ?? "";
      return { root: dir, repo: url?.replace(/\/\/[^/@]+@/, "//"), commit: /^[0-9a-f]{40}$/.test(commit) ? commit : undefined };
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

const SCRIPT = /\.(py|js|mjs|cjs|ts|mts)$/i;

/** The sender-side script file this config runs, if any. */
function scriptOf(c: ServerConfig): string | null {
  if (c.type !== "stdio") return null;
  for (const v of [c.command, ...(c.args ?? [])]) {
    for (const p of pathsIn(v)) {
      const full = expandHome(p);
      if (SCRIPT.test(p) && existsSync(full)) return full;
    }
  }
  // uv run --directory <dir> …: the project folder is the source.
  const d = valueOf(c.args ?? [], "--directory", "--project");
  if (d && existsSync(expandHome(d))) return join(expandHome(d), "pyproject.toml");
  return null;
}

/** Sender side: where this MCP comes from, so the receiver needn't guess. */
export function originOf(c: ServerConfig): Origin | undefined {
  if (c.type !== "stdio") return localUrl(c.url) ? undefined : { kind: "remote" };
  const args = c.args ?? [];
  const rt = runtimeOf(c.command);
  if (rt === "npx" || rt === "bunx") {
    const spec = valueOf(args, "-p", "--package") ?? firstPositional(args);
    if (spec) return { kind: "npm", name: pkgName(spec) };
  }
  if (/^(pnpm|yarn)$/.test(base(c.command).toLowerCase().replace(/\.(exe|cmd)$/, "")) && args.includes("dlx")) {
    const spec = firstPositional(args.slice(args.indexOf("dlx") + 1));
    if (spec) return { kind: "npm", name: pkgName(spec) };
  }
  if (rt === "uvx" || (rt === "pipx" && args[0] === "run")) {
    const spec = valueOf(args, "--from") ?? firstPositional(rt === "pipx" ? args.slice(1) : args, ["--python", "--with"]);
    if (spec && !isPath(spec)) return { kind: "pypi", name: pkgName(spec) };
  }
  if (rt === "docker" && args.includes("run")) {
    const image = firstPositional(args.slice(args.indexOf("run") + 1), ["-e", "--env", "-v", "--volume", "-p", "--publish", "--name", "--network", "-w", "--workdir", "--mount", "--env-file", "--entrypoint", "-u", "--user"]);
    if (image) return { kind: "docker", name: image };
  }
  for (const p of values(c).flatMap(pathsIn)) {
    const pkg = packageInPath(p);
    if (pkg) return pkg;
  }
  const script = scriptOf(c);
  if (script) {
    const git = gitInfo(script);
    if (git?.repo) return { kind: "git", repo: git.repo, commit: git.commit, path: relative(git.root, script).split(sep).join("/") };
    return { kind: "local", path: script };
  }
  if (!rt) return { kind: "program", name: base(c.command).replace(/\.exe$/i, "") };
  return undefined;
}

// ---- Carrying a hand-written MCP's source ----

export interface Pack {
  /** The folder on the sender's machine; config values pointing inside it get re-pointed on the receiver. */
  dir: string;
  /** Relative path ("/" separators) → text content. */
  files: Record<string, string>;
}

const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "env", "dist", "build", ".mypy_cache", ".pytest_cache", ".idea", ".vscode", "target", ".next"]);
const SECRET_FILE = /^\.env|\.(pem|key|p12|pfx|crt|keystore|jks|sqlite|db)$|^id_(rsa|ed25519|ecdsa)|secret|credential|token/i;
const SECRET_TEXT = /\b(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})\b/;
const MAX_FILE = 256 * 1024;
const MAX_TOTAL = 768 * 1024;
const MAX_FILES = 80;

/** Folders never packed whole: home, root, Desktop/Downloads, bin folders. */
function tooBroad(dir: string): boolean {
  const d = resolve(dir);
  const home = resolve(homedir());
  if (d === home || dirname(d) === d || segments(d).length < 3) return true;
  if (resolve(d, "..") === home) return /^(desktop|downloads|documents|projects?|code|src|dev)$/i.test(basename(d));
  return /^(bin|sbin|scripts)$/i.test(basename(d)) || /[\\/](node_modules|site-packages|dist-packages)[\\/]/i.test(d);
}

const packCache = new Map<string, { at: number; pack: { pack: Pack; skipped: string[] } | null }>();

/** Sender side: the script's own folder as text files, if it is small and safe to send. */
export function packOf(c: ServerConfig): { pack: Pack; skipped: string[] } | null {
  const script = scriptOf(c);
  if (!script) return null;
  const dir = dirname(script);
  const hit = packCache.get(dir);
  if (hit && Date.now() - hit.at < 30_000) return hit.pack;
  const result = readPack(dir);
  packCache.set(dir, { at: Date.now(), pack: result });
  return result;
}

function readPack(dir: string): { pack: Pack; skipped: string[] } | null {
  if (tooBroad(dir)) return null;
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  let total = 0;
  const walk = (d: string): boolean => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return true;
    }
    for (const n of names) {
      const full = join(d, n);
      const rel = relative(dir, full).split(sep).join("/");
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(n) || n.startsWith(".")) continue;
        if (!walk(full)) return false;
        continue;
      }
      if (!st.isFile()) continue;
      if (SECRET_FILE.test(n)) {
        skipped.push(`${rel} (có thể chứa khoá)`);
        continue;
      }
      if (/\.(pyc|pyo|so|dll|dylib|exe|bin|png|jpe?g|gif|webp|zip|gz|7z|blend\d*|log)$/i.test(n)) continue;
      if (st.size > MAX_FILE) return false;
      const text = readFileSync(full, "utf8");
      if (text.includes("\0")) continue;
      if (SECRET_TEXT.test(text)) {
        skipped.push(`${rel} (có chuỗi giống khoá API)`);
        continue;
      }
      total += st.size;
      files[rel] = text;
      if (total > MAX_TOTAL || Object.keys(files).length > MAX_FILES) return false;
    }
    return true;
  };
  if (!walk(dir) || Object.keys(files).length === 0) return null;
  return { pack: { dir, files }, skipped };
}

/** Sender side, for showing before export: what the receiver will still have to do by hand (or by the setup chat). */
export function senderNeeds(c: ServerConfig, apps: RegExp): string[] {
  const out: string[] = [];
  if (c.type !== "stdio") {
    if (localUrl(c.url)) out.push(`Cần app chạy trên máy (${c.url})`);
    return out;
  }
  const pack = packOf(c)?.pack;
  const inPack = (p: string) => !!pack && resolve(expandHome(p)).startsWith(pack.dir + sep);
  for (const p of allPaths(c)) {
    if (inPack(p)) continue;
    if (p === c.command && runtimeOf(p)) continue; // the receiver's own python/node is used instead
    const pkg = packageInPath(p);
    if (pkg) out.push(`Cần cài ${pkg.kind === "npm" ? "gói npm" : "gói Python"} ${pkg.name}`);
    else out.push(`Trỏ tới file trên máy: ${p}`);
  }
  for (const v of [...(c.args ?? []), ...Object.values(c.env ?? {})]) if (localUrl(v)) out.push(`Cần app chạy trên máy (${v})`);
  const app = apps.exec([c.command, ...(c.args ?? [])].join(" "));
  if (app) out.push(`Cần cài ${app[1]} (và add-on/plugin MCP của nó nếu MCP này cần)`);
  return [...new Set(out)];
}

// ---- Receiver side ----

export const filesDir = (name: string) => join(kmqHome, "mcp-files", name.replace(/[^\w.-]+/g, "_"));

/** Replace every "<from>/rest" in a value with this machine's "<to>/rest", fixing the separators. */
function repoint(v: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\\|\//g, "[\\\\/]");
  return v.replace(new RegExp(`${esc}((?:[\\\\/][^\\s"';,]*)?)`, "g"), (_m, rest: string) => join(to, ...segments(rest)));
}

export interface Localized {
  config: ServerConfig;
  /** What KMQ changed to fit this machine. */
  changes: string[];
  /** What is still missing here; the setup chat handles these. */
  reasons: string[];
}

/** Receiver side: unpack the source (when write), re-point paths and runtimes at this machine, list what is still missing. */
export function localize(name: string, c: ServerConfig, pack: Pack | undefined, apps: RegExp, write: boolean): Localized {
  const changes: string[] = [];
  if (c.type !== "stdio") {
    return { config: c, changes, reasons: localUrl(c.url) ? [`Cần app chạy trên máy (${c.url})`] : [] };
  }
  let config = { ...c, args: c.args ? [...c.args] : undefined, env: c.env ? { ...c.env } : undefined };
  const target = filesDir(name);
  if (pack && Object.keys(pack.files).length) {
    if (write) {
      for (const [rel, text] of Object.entries(pack.files)) {
        const out = join(target, ...segments(rel));
        if (!resolve(out).startsWith(resolve(target) + sep)) continue; // never write outside the folder
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, text, "utf8");
      }
    }
    const fix = (v: string) => repoint(v, pack.dir, target);
    config = {
      ...config,
      command: fix(config.command),
      args: config.args?.map(fix),
      env: config.env ? Object.fromEntries(Object.entries(config.env).map(([k, v]) => [k, fix(v)])) : undefined,
    };
    changes.push(`Chép ${Object.keys(pack.files).length} file mã nguồn người gửi kèm vào ${target}`);
  }
  // node <sender>/node_modules/<pkg>/…/index.js that this machine lacks: run the same package through npx instead.
  const script = config.args?.findIndex((a) => isPath(a) && !existsSync(expandHome(a)));
  if (runtimeOf(config.command) === "node" && script !== undefined && script >= 0) {
    const pkg = packageInPath(config.args![script]);
    if (pkg?.kind === "npm" && pkg.name) {
      changes.push(`Chạy gói npm ${pkg.name} bằng npx thay cho file trên máy người gửi`);
      config = { ...config, command: "npx", args: ["-y", pkg.name, ...config.args!.slice(script + 1)] };
    }
  }
  const cmd = portableCommand(config.command);
  if (cmd) {
    changes.push(`Đổi lệnh ${config.command} → ${cmd} (bản có trên máy này)`);
    config = { ...config, command: cmd };
  }
  const packed = (p: string) => !!pack && resolve(p).startsWith(resolve(target) + sep) && Object.keys(pack.files).some((f) => resolve(join(target, ...segments(f))) === resolve(p));
  const has = (p: string) => existsSync(expandHome(p)) || (!write && packed(expandHome(p)));
  const reasons: string[] = [];
  if (!onPath(config.command) && !(isPath(config.command) && has(config.command))) reasons.push(missingCommand(config.command));
  for (const p of allPaths(config)) {
    if (p === config.command) continue;
    if (!has(p)) reasons.push(`Trỏ tới file/thư mục máy này không có: ${p}`);
  }
  for (const v of [...(config.args ?? []), ...Object.values(config.env ?? {})]) if (localUrl(v)) reasons.push(`Cần app chạy trên máy (${v})`);
  const app = apps.exec([config.command, ...(config.args ?? [])].join(" "));
  if (app) reasons.push(`Cần cài ${app[1]} (và add-on/plugin MCP của nó nếu MCP này cần)`);
  return { config, changes, reasons: [...new Set(reasons)] };
}
