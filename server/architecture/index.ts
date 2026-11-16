// Kiến trúc: pipelines drawn as blocks + wires, with gates that check each step's output.
// A run compiles the drawing into one leader chat that walks the steps in order, runs every gate
// after its step, retries on fail and stops at human blocks. Gate results come back as JSON lines,
// which feed each block's trust count.
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  archCreateRpc,
  archDeleteRpc,
  archHumanFixRpc,
  archOverviewRpc,
  archPreviewRpc,
  archRunRpc,
  archSaveRpc,
  archSetProjectRpc,
  archTestGateRpc,
  blockDef,
  type ArchOverview,
  type Architecture,
  type GateReport,
  type Issue,
  type Node,
  type Trust,
} from "../../shared/architecture";
import type { PluginBeforeRequests } from "@getpaseo/plugin/server";
import { removeSkills, skillTaken, writeSkill } from "../skillExport";
import { allProjects, kmqHome, normalize, paseoHome, projectForCwd, readJson, setPromptBlock, writeJson } from "../paseo";

type PaseoApi = PluginHandlerContext["paseo"];

interface RunRec {
  id: string;
  archId: string;
  agentId: string;
  at: string;
  input: string;
}
interface StoreFile {
  version: 1;
  architectures: Architecture[];
  runs: RunRec[];
  /** archId → nodeId → times the person fixed what this block let through */
  humanFixes: Record<string, Record<string, number>>;
  /** normalized project root → attached architecture */
  projects: Record<string, { root: string; arch: string }>;
}

const storePath = join(kmqHome, "architecture.json");
const runsDir = join(kmqHome, "arch-runs");
const testLog = join(kmqHome, "arch-tests.jsonl");
const workDir = join(kmqHome, "arch-work");
const DEFAULT_PROVIDER = "claude-api/claude-opus";

// ---------- gate scripts and Blender ----------

/** The plugin's gates/ folder: walk up from this file until it shows up (works bundled or not). */
function gatesDir(): string | null {
  // Paseo runs a bundled copy, so first ask its config where the plugin folder is.
  const cfg = readJson<{ plugins?: Record<string, { path?: string }> }>(join(paseoHome, "config.json"), {});
  const own = cfg.plugins?.kmq?.path;
  if (own && existsSync(join(own, "gates", "blender", "mesh_lint.py"))) return join(own, "gates");
  let dir: string;
  try {
    dir = dirname(fileURLToPath(import.meta.url));
  } catch {
    dir = process.cwd();
  }
  for (let i = 0; i < 6; i++) {
    const g = join(dir, "gates");
    if (existsSync(join(g, "blender", "mesh_lint.py"))) return g;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** BLENDER_PATH, else the newest Blender under Program Files. */
function blenderExe(): string | null {
  const env = process.env.BLENDER_PATH;
  if (env && existsSync(env)) return env;
  const root = "C:/Program Files/Blender Foundation";
  try {
    const versions = readdirSync(root)
      .map((d) => ({ d, v: parseFloat(d.replace(/[^0-9.]/g, "")) || 0 }))
      .sort((a, b) => b.v - a.v);
    for (const { d } of versions) {
      const exe = join(root, d, "blender.exe");
      if (existsSync(exe)) return exe;
    }
  } catch {
    // No Blender here.
  }
  return null;
}

function profilePath(name: string): string | null {
  const g = gatesDir();
  if (!g) return null;
  const p = name.endsWith(".json") ? name : join(g, "profiles", `${name || "midpoly_handpaint"}.json`);
  return existsSync(p) ? p : null;
}

function lintCommand(node: Node, file: string): string | null {
  const g = gatesDir();
  const exe = blenderExe();
  const profile = profilePath(node.config.profile ?? "");
  if (!g || !exe || !profile) return null;
  return `"${exe}" -b "${file}" --python "${join(g, "blender", "mesh_lint.py")}" -- "${profile}"`;
}

function runCommand(cmd: string, timeoutMs = 300_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, windowsHide: true });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    const t = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: 1, out: String(e) });
    });
  });
}

async function testGate(node: Node, file: string): Promise<GateReport> {
  if (node.type === "gate.mesh_lint") {
    if (!existsSync(file)) throw new Error(`Không thấy file: ${file}`);
    const cmd = lintCommand(node, file);
    if (!cmd) throw new Error("Thiếu Blender hoặc script lint (gates/blender/mesh_lint.py) hoặc bộ ngưỡng.");
    const { out } = await runCommand(cmd);
    const line = out.split(/\r?\n/).find((l) => l.startsWith("KMQ_LINT"));
    if (!line) return { passed: false, summary: "Script lint không trả kết quả", issues: [], raw: out.slice(-2000) };
    const r = JSON.parse(line.slice("KMQ_LINT".length));
    return {
      passed: r.passed,
      summary: `${r.passed ? "Đạt" : "Không đạt"} · ${r.total_tris} tam giác · ${r.errors} lỗi · ${r.warnings} cảnh báo`,
      issues: r.issues,
      raw: line,
    };
  }
  if (node.type === "gate.command") {
    const cmd = (node.config.command ?? "").replaceAll("{file}", file);
    if (!cmd.trim()) throw new Error("Khối chưa có lệnh.");
    const { code, out } = await runCommand(cmd);
    return { passed: code === 0, summary: `Mã thoát ${code}`, issues: [], raw: out.slice(-2000) };
  }
  throw new Error("Khối này chỉ chạy được trong lúc chạy cả kiến trúc (cần agent).");
}

// ---------- store ----------

function read(): StoreFile {
  const raw = readJson<Partial<StoreFile>>(storePath, {});
  return {
    version: 1,
    architectures: Array.isArray(raw.architectures) ? raw.architectures : [],
    runs: Array.isArray(raw.runs) ? raw.runs : [],
    humanFixes: raw.humanFixes ?? {},
    projects: raw.projects ?? {},
  };
}

function readLines(file: string): { arch?: string; node?: string; passed?: boolean }[] {
  try {
    return readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return {};
        }
      });
  } catch {
    return [];
  }
}

function trust(d: StoreFile): ArchOverview["trust"] {
  const t: ArchOverview["trust"] = {};
  const bump = (arch: string, node: string, passed: boolean) => {
    const a = (t[arch] ??= {});
    const n = (a[node] ??= { passed: 0, failed: 0, humanFixes: 0 } as Trust);
    if (passed) n.passed++;
    else n.failed++;
  };
  for (const l of readLines(testLog)) if (l.arch && l.node) bump(l.arch, l.node, !!l.passed);
  for (const r of d.runs) for (const l of readLines(join(runsDir, `${r.id}.jsonl`))) if (l.node) bump(r.archId, l.node, !!l.passed);
  for (const [arch, nodes] of Object.entries(d.humanFixes))
    for (const [node, n] of Object.entries(nodes)) ((t[arch] ??= {})[node] ??= { passed: 0, failed: 0, humanFixes: 0 }).humanFixes = n;
  return t;
}

function overview(d = read()): ArchOverview {
  const issues: ArchOverview["issues"] = {};
  for (const a of d.architectures) issues[a.id] = validate(a);
  const projects = allProjects().map((p) => {
    const arch = d.projects[normalize(p.path)]?.arch ?? null;
    return { ...p, arch: arch && d.architectures.some((a) => a.id === arch) ? arch : null };
  });
  return { architectures: d.architectures, trust: trust(d), issues, runs: d.runs.slice(-20).reverse(), blender: blenderExe(), projects };
}

function update(fn: (d: StoreFile) => void): ArchOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  return overview(d);
}

// ---------- validation ----------

/** Kahn order; null when the wires loop. */
function order(a: Architecture): Node[][] | null {
  const indeg = new Map(a.nodes.map((n) => [n.id, 0]));
  for (const e of a.edges) if (indeg.has(e.to) && indeg.has(e.from)) indeg.set(e.to, indeg.get(e.to)! + 1);
  const levels: Node[][] = [];
  let ready = a.nodes.filter((n) => indeg.get(n.id) === 0);
  let seen = 0;
  while (ready.length) {
    levels.push(ready);
    seen += ready.length;
    const next: Node[] = [];
    for (const n of ready)
      for (const e of a.edges.filter((x) => x.from === n.id)) {
        const k = indeg.get(e.to);
        if (k == null) continue;
        indeg.set(e.to, k - 1);
        if (k - 1 === 0) next.push(a.nodes.find((x) => x.id === e.to)!);
      }
    ready = next;
  }
  return seen === a.nodes.length ? levels : null;
}

function upstream(a: Architecture, id: string): Set<string> {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of a.edges) if (e.to === cur && !out.has(e.from)) out.add(e.from), stack.push(e.from);
  }
  return out;
}

/** At most this many agent steps may pass before a gate or human checks their work. */
const MAX_UNCHECKED = 2;

/** True when a gate or human block follows id within MAX_UNCHECKED further agent steps. */
function checkedSoon(a: Architecture, id: string): boolean {
  let frontier = [id];
  for (let depth = 0; depth <= MAX_UNCHECKED && frontier.length; depth++) {
    const next: string[] = [];
    for (const cur of frontier)
      for (const e of a.edges.filter((x) => x.from === cur)) {
        const k = blockDef(a.nodes.find((x) => x.id === e.to)?.type ?? "")?.kind;
        if (k === "gate" || k === "human") return true;
        if (k === "agent") next.push(e.to);
      }
    frontier = next;
  }
  return false;
}

export function validate(a: Architecture): Issue[] {
  const issues: Issue[] = [];
  const kind = (n: Node) => blockDef(n.type)?.kind;
  if (!a.nodes.length) return [{ level: "warn", node: null, message: "Chưa có khối nào. Thêm khối từ bảng bên dưới." }];
  if (!a.nodes.some((n) => kind(n) === "input")) issues.push({ level: "error", node: null, message: "Thiếu khối đầu vào (Concept)." });
  if (!a.nodes.some((n) => kind(n) === "output")) issues.push({ level: "warn", node: null, message: "Chưa có khối Asset hoàn thành." });
  if (!order(a)) issues.push({ level: "error", node: null, message: "Dây nối tạo vòng lặp. Vòng sửa lỗi đã có sẵn trong cổng kiểm, không cần nối ngược." });
  for (const n of a.nodes) {
    const def = blockDef(n.type);
    if (!def) {
      issues.push({ level: "error", node: n.id, message: `Khối lạ "${n.type}".` });
      continue;
    }
    const ins = a.edges.filter((e) => e.to === n.id).length;
    const outs = a.edges.filter((e) => e.from === n.id);
    if (a.nodes.length > 1 && !ins && !outs.length) issues.push({ level: "warn", node: n.id, message: `"${n.label}" chưa nối với khối nào.` });
    if (def.kind !== "input" && def.kind !== "kit" && !ins) issues.push({ level: "warn", node: n.id, message: `"${n.label}" chưa có đầu vào.` });
    if (def.kind === "agent" && !checkedSoon(a, n.id))
      issues.push({ level: "warn", node: n.id, message: `"${n.label}" chưa có cổng kiểm trong ${MAX_UNCHECKED + 1} bước kế tiếp. Không có cổng thì lỗi trôi xuống người duyệt.` });
    if (def.kind === "gate" && !a.edges.some((e) => e.to === n.id && kind(a.nodes.find((x) => x.id === e.from)!) === "agent"))
      issues.push({ level: "warn", node: n.id, message: `Cổng "${n.label}" không đứng sau bước nào để kiểm.` });
    if (def.stage) {
      const up = upstream(a, n.id);
      const before = a.nodes.filter((m) => !up.has(m.id) && m.id !== n.id && (blockDef(m.type)?.stage ?? 0) > 0 && blockDef(m.type)!.stage! < def.stage!);
      for (const m of before)
        if (upstream(a, m.id).has(n.id))
          issues.push({ level: "error", node: n.id, message: `"${n.label}" đang chạy trước "${m.label}". Thứ tự đúng: ${m.label} → ${n.label}.` });
    }
    if (n.type === "gate.mesh_lint" && !profilePath(n.config.profile ?? "")) issues.push({ level: "error", node: n.id, message: `Không thấy bộ ngưỡng "${n.config.profile}".` });
    if (n.type === "gate.command" && !n.config.command?.trim()) issues.push({ level: "error", node: n.id, message: `"${n.label}" chưa có lệnh.` });
  }
  if (!blenderExe() && a.nodes.some((n) => n.type === "gate.mesh_lint")) issues.push({ level: "error", node: null, message: "Không tìm thấy Blender (đặt BLENDER_PATH)." });
  return issues;
}

// ---------- templates ----------

function node(type: string, x: number, y: number, label?: string, config: Record<string, string> = {}): Node {
  const def = blockDef(type)!;
  return { id: randomUUID().slice(0, 8), type, label: label ?? def.label, x, y, config: { ...(def.defaults ?? {}), ...config } };
}

function template(id: string | null): Pick<Architecture, "nodes" | "edges"> {
  if (id !== "midpoly_handpaint") return { nodes: [], edges: [] };
  const col = (i: number) => 20 + i * 175;
  const n = {
    concept: node("input.concept", col(0), 40),
    kit: node("kit.library", col(0), 160),
    // Steps run left to right along the top; each gate hangs under the step it checks.
    split: node("agent.split", col(1), 40),
    review1: node("human.review", col(2), 40, "Duyệt bộ phận", { what: "Danh sách bộ phận và cái nào lấy từ thư viện" }),
    model: node("agent.model", col(3), 40),
    assemble: node("agent.assemble", col(4), 40),
    uv: node("agent.uv", col(5), 40),
    lint: node("gate.mesh_lint", col(5), 160),
    bake: node("agent.bake", col(6), 160),
    paint: node("agent.paint", col(7), 160),
    render: node("gate.render", col(7), 280),
    unity: node("agent.unity", col(8), 280),
    ucheck: node("gate.unity", col(8), 400),
    review2: node("human.review", col(9), 400, "Duyệt cuối", { what: "Ảnh Game View cạnh concept" }),
    out: node("output.asset", col(10), 400),
  };
  const w = (a: Node, b: Node) => ({ from: a.id, to: b.id });
  return {
    nodes: Object.values(n),
    edges: [
      w(n.concept, n.split), w(n.kit, n.split), w(n.split, n.review1), w(n.review1, n.model),
      w(n.model, n.assemble), w(n.kit, n.assemble), w(n.assemble, n.uv), w(n.uv, n.lint),
      w(n.lint, n.bake), w(n.bake, n.paint), w(n.paint, n.render), w(n.render, n.unity),
      w(n.unity, n.ucheck), w(n.ucheck, n.review2), w(n.review2, n.out),
    ],
  };
}

// ---------- compile to a run prompt ----------

function describe(a: Architecture, n: Node, runLog: string, archId: string, nodeIds: Map<string, string>): string {
  const def = blockDef(n.type)!;
  const from = a.edges.filter((e) => e.to === n.id).map((e) => nodeIds.get(e.from)).filter(Boolean);
  const head = `[${nodeIds.get(n.id)}] ${def.icon} ${n.label}${from.length ? ` (sau ${from.join(", ")})` : ""}`;
  const extra = Object.entries(n.config)
    .filter(([k, v]) => v && k !== "retries")
    .map(([k, v]) => `   - ${def.fields.find((f) => f.key === k)?.label ?? k}: ${v}`);
  const log = (passed: string) => `{"arch":"${archId}","node":"${n.id}","passed":${passed},"attempt":<lần thử>}`;
  const lines = [head, `   ${def.does}`, ...extra];
  if (def.kind === "gate") {
    const retries = n.config.retries || "3";
    if (n.type === "gate.mesh_lint") {
      const cmd = lintCommand(n, "<file .blend vừa lưu>");
      lines.push(`   Cách kiểm: lưu file .blend rồi chạy: ${cmd ?? "(thiếu Blender hoặc script lint)"}`);
      lines.push("   Đọc dòng KMQ_LINT{json}: passed=true là đạt; mỗi issue level=error phải sửa, warn chỉ cần ghi nhận.");
    }
    if (n.type === "gate.command") lines.push(`   Cách kiểm: chạy \`${n.config.command}\` ({file} = file vừa làm), mã thoát 0 là đạt.`);
    lines.push(`   Không đạt: sửa ở bước ngay trước rồi kiểm lại, tối đa ${retries} lần. Vẫn không đạt thì DỪNG, báo người dùng lỗi cụ thể.`);
    lines.push(`   Sau MỖI lần kiểm, nối một dòng vào ${runLog}: ${log("true|false")}`);
  }
  if (def.kind === "human") lines.push("   DỪNG ở đây. Gửi ảnh/tóm tắt, chờ người dùng trả lời. Người dùng sửa hay góp ý gì thì làm theo rồi mới đi tiếp.");
  return lines.join("\n");
}

function compile(a: Architecture, input: string, runId: string): string {
  const levels = order(a);
  if (!levels) throw new Error("Kiến trúc có vòng lặp, sửa dây nối trước khi chạy.");
  const runLog = join(runsDir, `${runId}.jsonl`);
  const ids = new Map<string, string>();
  levels.flat().forEach((n, i) => ids.set(n.id, String(i + 1)));
  const steps = levels
    .map((lv, i) => {
      const body = lv.map((n) => describe(a, n, runLog, a.id, ids)).join("\n\n");
      const agents = lv.filter((n) => blockDef(n.type)?.kind === "agent").length;
      return `## Nhóm ${i + 1}${agents > 1 ? " (các bước này độc lập, làm song song bằng sub-agent được)" : ""}\n${body}`;
    })
    .join("\n\n");
  return `Bạn chạy kiến trúc "${a.icon} ${a.name}" của KMQ (plugin Paseo): một quy trình làm asset 3D gồm các bước và cổng kiểm.

Đầu vào: ${input || "(người dùng sẽ đưa)"}
Thư mục làm việc: ${workDir}

Nguyên tắc:
- Làm đúng thứ tự dưới đây. Một bước chỉ bắt đầu khi mọi bước trước nó đã xong và cổng kiểm sau chúng đã đạt.
- Cổng kiểm là luật: không bỏ qua, không tự cho đạt. Tự sửa và kiểm lại trong số lần cho phép.
- Gặp khối Người duyệt thì dừng chờ. Ngoài các khối đó, đừng hỏi người dùng trừ khi bị chặn thật sự (thiếu file, app chưa mở, MCP lỗi).
- Trước khi tải hay cài phần mềm thì hỏi.
- Người dùng hay dùng iPhone: câu hỏi nào cũng đánh số lựa chọn. Trả lời tiếng Việt, ngắn.
- Cuối cùng báo: file kết quả, mỗi cổng đạt sau mấy lần thử, chỗ nào đáng thêm luật kiểm mới.

${steps}`;
}

async function run(paseo: PaseoApi, archId: string, input: string, provider?: string) {
  const d = read();
  const a = d.architectures.find((x) => x.id === archId);
  if (!a) throw new Error("Không thấy kiến trúc.");
  const errors = validate(a).filter((i) => i.level === "error");
  if (errors.length) throw new Error("Sửa lỗi trước khi chạy: " + errors.map((e) => e.message).join(" "));
  const runId = randomUUID().slice(0, 8);
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const agent = await paseo.agents.create({
    cwd: workDir,
    title: `Kiến trúc: ${a.name}`.slice(0, 80),
    config: { provider: provider && provider.includes("/") ? provider : DEFAULT_PROVIDER },
    prompt: compile(a, input, runId),
  });
  update((x) => {
    x.runs.push({ id: runId, archId, agentId: agent.id, at: new Date().toISOString(), input });
    x.runs = x.runs.slice(-200);
  });
  return { agentId: agent.id };
}

// ---------- project attachment ----------

const NOTE_TAG = "kmq-architecture";

/**
 * A new agent in a project with an architecture gets the whole pipeline as instructions, so asking
 * it for an asset walks the same steps and gates as the Chạy button. Each agent counts as its own run.
 */
function injectArchitecture({ request }: { request: PluginBeforeRequests["agent.create"] }) {
  const config = { ...request.config };
  const project = projectForCwd(config.cwd);
  const d = read();
  const id = project ? d.projects[normalize(project.path)]?.arch : undefined;
  const a = id ? d.architectures.find((x) => x.id === id) : undefined;
  let body: string | null = null;
  if (a && !validate(a).some((i) => i.level === "error")) {
    const runId = randomUUID().slice(0, 8);
    mkdirSync(runsDir, { recursive: true });
    body =
      `Project này gắn kiến trúc "${a.icon} ${a.name}" trong KMQ. Khi người dùng giao việc làm asset, đi theo đúng quy trình dưới đây; việc khác thì làm bình thường.\n\n` +
      compile(a, "(người dùng đưa trong chat)", runId);
    update((x) => {
      x.runs.push({ id: runId, archId: a.id, agentId: "", at: new Date().toISOString(), input: `Agent mới trong ${project!.name}` });
      x.runs = x.runs.slice(-200);
    });
  }
  const next = setPromptBlock(config.systemPrompt, NOTE_TAG, body);
  if (next === (config.systemPrompt ?? "")) return;
  config.systemPrompt = next;
  return { ...request, config };
}

// ---------- skill ----------

/** Kiến trúc bật "gọi như skill": SKILL.md mang cả quy trình, gọi bằng /tên trong mọi chat. */
function syncArchSkill(a: Architecture): void {
  const owner = `arch:${a.id}`;
  const name = a.skill?.trim() ?? "";
  if (!name || validate(a).some((i) => i.level === "error")) {
    removeSkills(owner, "");
    return;
  }
  removeSkills(owner, name);
  const runId = `skill-${a.id}`;
  const d = read();
  if (!d.runs.some((r) => r.id === runId))
    update((x) => {
      x.runs.push({ id: runId, archId: a.id, agentId: "", at: new Date().toISOString(), input: "Gọi bằng skill" });
    });
  writeSkill(
    owner,
    name,
    `Kiến trúc KMQ "${a.name}": quy trình làm asset 3D có cổng kiểm. Dùng khi người dùng gọi /${name} hoặc nhờ làm asset theo kiến trúc "${a.name}".`,
    compile(a, "(người dùng đưa trong chat; nếu chưa có thì hỏi đường dẫn concept)", runId),
  );
}

/** Thêm một kiến trúc dựng sẵn (từ nhánh thử nghiệm). */
export function addArchitecture(a: Omit<Architecture, "id">): string {
  const id = randomUUID().slice(0, 8);
  update((d) => {
    d.architectures.push({ ...a, id });
  });
  return id;
}

// ---------- wiring ----------

export function contributeArchitecture(server: PluginServerContext): () => void {
  server.handle(archOverviewRpc, () => overview());
  server.handle(archSaveRpc, ({ arch }) => {
    if (!arch.name.trim()) throw new Error("Đặt tên cho kiến trúc.");
    if (arch.skill?.trim() && skillTaken(`arch:${arch.id}`, arch.skill.trim())) throw new Error(`Đã có skill tên "${arch.skill}". Chọn tên khác.`);
    const ids = new Set(arch.nodes.map((n) => n.id));
    const clean: Architecture = {
      ...arch,
      name: arch.name.trim(),
      icon: arch.icon.trim() || "🏛️",
      edges: arch.edges.filter((e, i, all) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to && all.findIndex((x) => x.from === e.from && x.to === e.to) === i),
    };
    const ov = update((d) => {
      const i = d.architectures.findIndex((x) => x.id === clean.id);
      if (i >= 0) d.architectures[i] = clean;
      else d.architectures.push(clean);
    });
    syncArchSkill(clean);
    return ov;
  });
  server.handle(archCreateRpc, ({ name, template: t }) => {
    const id = randomUUID().slice(0, 8);
    const ov = update((d) => {
      d.architectures.push({ id, name: name.trim() || "Kiến trúc mới", icon: t === "midpoly_handpaint" ? "🎯" : "🏗️", ...template(t) });
    });
    return { id, overview: ov };
  });
  server.handle(archDeleteRpc, ({ id }) => {
    removeSkills(`arch:${id}`);
    return update((d) => {
      d.architectures = d.architectures.filter((a) => a.id !== id);
      delete d.humanFixes[id];
      for (const [key, p] of Object.entries(d.projects)) if (p.arch === id) delete d.projects[key];
    });
  });
  server.handle(archTestGateRpc, async ({ archId, nodeId, file }) => {
    const a = read().architectures.find((x) => x.id === archId);
    const n = a?.nodes.find((x) => x.id === nodeId);
    if (!n) throw new Error("Không thấy khối.");
    const r = await testGate(n, file.trim().replace(/^"(.*)"$/, "$1"));
    mkdirSync(kmqHome, { recursive: true });
    appendFileSync(testLog, JSON.stringify({ arch: archId, node: nodeId, passed: r.passed, file, at: new Date().toISOString() }) + "\n");
    return r;
  });
  server.handle(archPreviewRpc, ({ archId, input }) => {
    const a = read().architectures.find((x) => x.id === archId);
    if (!a) throw new Error("Không thấy kiến trúc.");
    return { prompt: compile(a, input, "<mã-lượt-chạy>") };
  });
  server.handle(archRunRpc, ({ archId, input, provider }, ctx) => run(ctx.paseo, archId, input, provider));
  server.handle(archHumanFixRpc, ({ archId, nodeId }) =>
    update((d) => {
      const a = (d.humanFixes[archId] ??= {});
      a[nodeId] = (a[nodeId] ?? 0) + 1;
    }),
  );
  server.handle(archSetProjectRpc, ({ projectRoot, archId }) =>
    update((d) => {
      const key = normalize(projectRoot);
      if (archId && d.architectures.some((a) => a.id === archId)) d.projects[key] = { root: projectRoot, arch: archId };
      else delete d.projects[key];
    }),
  );
  const stop = server.before("agent.create", injectArchitecture);
  return () => stop();
}
