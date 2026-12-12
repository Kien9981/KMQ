// Work tree: đi từ con số 0 tới workflow tự động, từng mục tiêu một. Mọi việc làm trong chat;
// bảng cạnh chat để xem tổng thể, sửa vài hộp, bấm A/B ở hộp ⚖️ và 🔒 chốt. Tree đã chốt hết = workflow.
import type { PluginHookRequests, PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  AGENTS,
  agentColor,
  goalOf,
  goalsInOrder,
  goalState,
  isReady,
  KINDS,
  labBusyRpc,
  labCloneRpc,
  labDeleteRpc,
  labGateRpc,
  labHumanDoneRpc,
  labLinkedRpc,
  labLinkRpc,
  labLockRpc,
  labMoveRpc,
  labOverviewRpc,
  labRevealRpc,
  labRevertRpc,
  labRevsRpc,
  labRunRpc,
  labSaveRpc,
  labNotifyRpc,
  waitingItems,
  labSetProjectRpc,
  labStartRpc,
  labVoteRpc,
  labApproveRpc,
  labFollowRpc,
  lockedGoals,
  pendLines,
  applyPend,
  newBox,
  skillRefs,
  stageOf,
  verName,
  versionOf,
  WHO,
  type GateResult,
  type Lab,
  type LabOverview,
  type LabRule,
  type LabRun,
  type LabStep,
} from "../../shared/lab";
import { allProjects, extraAgentLabels, kmqHome, paseoHome, providerFamily, readJson, writeJson } from "../paseo";
import { catalog } from "../mcp/sources";
import { downServers } from "../mcp";
import { blenderExe, runGate } from "../gates";
import { applyOps, brief, tidyStage, TreeOp } from "./tree";

type PaseoApi = PluginHandlerContext["paseo"];

interface StoreFile {
  version: 2;
  labs: Lab[];
  runs: LabRun[];
  /** agentId → labId: chat gắn với tree. */
  links: Record<string, string>;
  /** Chat được giao một hộp (kmq_step_delegate): chỉ làm việc, không sửa tree. */
  delegates: Record<string, { labId: string; step: string; parent: string; at: string }>;
  /** false = tắt thông báo "tree đang chờ bạn". */
  notify?: boolean;
}

/** Một lần sửa, kèm bản lab TRƯỚC lần sửa để hoàn tác. */
interface HistEntry {
  at: string;
  by: string;
  summary: string;
  rev: number;
  before: Lab;
}

const storePath = join(kmqHome, "lab.json");
const DEFAULT_DIR = join(kmqHome, "lab-work");
const histDir = join(kmqHome, "lab-history");
const gatesLogDir = join(kmqHome, "lab-gates");
const PROVIDERS = ["claude-api/claude-opus", "claude-api/claude-sonnet", "claude/claude-opus-5-5"];

/** Nơi chat làm việc: project được gán, chưa gán thì thư mục mặc định của KMQ. */
const workDir = (lab: Lab) => (lab.project?.trim() && existsSync(lab.project.trim()) ? lab.project.trim() : DEFAULT_DIR);
/** Thư mục kết quả: "output" ở gốc project. */
const outDir = (lab: Lab) => join(workDir(lab), "output");

// ---------- lưu kèm project (để commit git) ----------

/** File tree trong project: <project>/.kmq/tree/<id>.json. */
const treeFile = (lab: Lab) => (lab.project?.trim() && existsSync(lab.project.trim()) ? join(lab.project.trim(), ".kmq", "tree", `${lab.id}.json`) : null);
const forDisk = (lab: Lab) => {
  const { project: _p, ...rest } = lab;
  return rest;
};

function writeTreeFiles(d: StoreFile) {
  for (const lab of d.labs) {
    const f = treeFile(lab);
    if (!f) continue;
    const body = JSON.stringify(forDisk(lab), null, 2) + "\n";
    try {
      if (existsSync(f) && readFileSync(f, "utf8") === body) continue;
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, body, "utf8");
    } catch (e) {
      console.error("kmq: không ghi được tree vào project", f, e);
    }
  }
}

function dropTreeFile(lab: Lab | undefined) {
  const f = lab && treeFile(lab);
  if (!f || !existsSync(f)) return;
  try {
    unlinkSync(f);
  } catch (e) {
    console.error("kmq: không xoá được file tree cũ", f, e);
  }
}

let lastScan = 0;
/** Bản trong project mới hơn (vd vừa git pull) thì lấy; tree có trong project mà chưa có ở đây thì thêm. */
function pullTreeFiles(d: StoreFile): boolean {
  let changed = false;
  const take = (file: string, project: string) => {
    const raw = readJson<Partial<Lab> | null>(file, null);
    if (!raw || typeof raw.id !== "string" || !Array.isArray(raw.steps)) return;
    const i = d.labs.findIndex((l) => l.id === raw.id);
    if (i >= 0 && (raw.rev ?? 0) <= (d.labs[i].rev ?? 0)) return;
    const lab = { ...(i >= 0 ? d.labs[i] : {}), ...raw, project } as Lab;
    if (i >= 0) d.labs[i] = lab;
    else d.labs.push(lab);
    changed = true;
  };
  for (const lab of [...d.labs]) {
    const f = treeFile(lab);
    if (f && existsSync(f)) take(f, lab.project);
  }
  if (Date.now() - lastScan > 30_000) {
    lastScan = Date.now();
    for (const p of allProjects()) {
      const dir = join(p.path, ".kmq", "tree");
      if (!existsSync(dir)) continue;
      try {
        for (const n of readdirSync(dir)) if (n.endsWith(".json") && !d.labs.some((l) => `${l.id}.json` === n)) take(join(dir, n), p.path);
      } catch {
        // Không đọc được thư mục: bỏ qua.
      }
    }
  }
  return changed;
}

// ---------- agent ----------

const AGENT_IDS: string[] = AGENTS.map((a) => a.id);
function agentList(): { id: string; color: string; hint: string }[] {
  const base = AGENTS.filter((a) => a.id !== "Bạn").map((a) => ({ ...a }));
  const extra = extraAgentLabels()
    .filter((l) => !AGENT_IDS.includes(l))
    .map((id) => ({ id, color: agentColor(id), hint: `${id} điều khiển công cụ` }));
  const me = AGENTS.find((a) => a.id === "Bạn")!;
  return [...base, ...extra, { ...me }];
}
const agentIds = () => agentList().map((a) => a.id);

// ---------- store ----------

/** Dữ liệu kiểu cũ (input/step/gate/judge/review/output) → 6 loại hộp mới; điền trường thiếu. */
function migrate(d: StoreFile): boolean {
  let changed = false;
  const OLD: Record<string, LabStep["kind"]> = { input: "lock", step: "try", gate: "check", judge: "compare", review: "compare", output: "lock" };
  for (const lab of d.labs as (Lab & Record<string, unknown>)[]) {
    for (const k of ["input", "concept", "dirMode", "dir", "tools", "skill", "done", "profiles"]) if (k in lab) (delete lab[k], (changed = true));
    if (typeof lab.goal !== "string") (lab.goal = ""), (changed = true);
    if (typeof lab.project !== "string") (lab.project = ""), (changed = true);
    if (typeof lab.rev !== "number") (lab.rev = 1), (changed = true);
    if (!Array.isArray(lab.rules)) (lab.rules = []), (changed = true);
    if (!Array.isArray(lab.edges)) (lab.edges = []), (changed = true);
    lab.steps = (lab.steps as unknown as Record<string, unknown>[]).map((raw) => {
      const kind = raw.kind as string;
      if (kind in KINDS && "done" in raw && "state" in raw) {
        const def = newBox("", kind as LabStep["kind"], "") as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(def)) if (!(k in raw)) ((raw[k] = structuredClone(v)), (changed = true));
        return raw as unknown as LabStep;
      }
      changed = true;
      const nk = kind in KINDS ? (kind as LabStep["kind"]) : (OLD[kind] ?? "try");
      const b = newBox(String(raw.id), nk, String(raw.title ?? KINDS[nk].label), Number(raw.x) || 0, Number(raw.y) || 0);
      for (const f of ["who", "agent", "how", "command", "done", "a", "b", "state", "file", "image", "note"] as const) if (typeof raw[f] === "string") (b as Record<string, unknown>)[f] = raw[f];
      if (Array.isArray(raw.tools)) b.tools = (raw.tools as unknown[]).map(String);
      if (typeof raw.retries === "number") b.retries = raw.retries;
      if (kind === "input") (b.title = "Đầu vào"), (b.state = "locked"), (b.note = "Concept + model mẫu");
      if (kind === "output") b.state = "proposed";
      if (b.who !== "ai" && b.who !== "both" && b.who !== "human") b.who = "ai";
      return b;
    });
    for (const r of lab.rules as (LabRule & Record<string, unknown>)[]) {
      if (r.status === ("note" as string)) (r.status = "trial"), (changed = true);
      if (!Array.isArray(r.steps)) (r.steps = []), (changed = true);
      if (typeof r.gate !== "string") (r.gate = ""), (changed = true);
      if ("profiles" in r) (delete r.profiles, (changed = true));
      if ("src" in r) (delete r.src, (changed = true));
    }
  }
  // Lượt kiểu cũ (chạy nhánh) không còn dùng.
  const before = d.runs.length;
  d.runs = d.runs.filter((r) => typeof r.label === "string" && typeof r.agentId === "string" && !("leaf" in r));
  if (d.runs.length !== before) changed = true;
  for (const r of d.runs as (LabRun & Record<string, unknown>)[]) {
    if (typeof r.input !== "string") (r.input = ""), (changed = true);
    if (typeof r.state !== "string") (r.state = "done"), (changed = true);
    if (!Array.isArray(r.stages)) (r.stages = []), (changed = true);
  }
  return changed;
}

function read(): StoreFile {
  const raw = readJson<Partial<StoreFile> & { version?: number }>(storePath, {});
  const d: StoreFile = {
    version: 2,
    labs: Array.isArray(raw.labs) ? raw.labs : [],
    runs: Array.isArray(raw.runs) ? raw.runs : [],
    links: raw.links && typeof raw.links === "object" ? raw.links : {},
    delegates: raw.delegates && typeof raw.delegates === "object" ? raw.delegates : {},
    ...(raw.notify === false ? { notify: false } : {}),
  };
  let m = migrate(d) || raw.version !== 2;
  if (pullTreeFiles(d)) (migrate(d), (m = true));
  if (m) writeJson(storePath, d);
  return d;
}

const histOf = (labId: string) => join(histDir, `${labId}.json`);
const readHist = (labId: string): HistEntry[] => readJson<HistEntry[]>(histOf(labId), []);

function overview(d = read()): LabOverview {
  const chats: Record<string, string[]> = {};
  for (const [a, l] of Object.entries(d.links)) (chats[l] ??= []).push(a);
  return {
    labs: d.labs,
    runs: [...d.runs].reverse(),
    agents: agentList(),
    projects: allProjects().map((p) => ({ name: p.name, path: p.path })),
    changes: Object.fromEntries(d.labs.map((l) => [l.id, readHist(l.id).slice(-15).reverse().map(({ before: _b, ...c }) => c)])),
    gates: Object.fromEntries(d.labs.map((l) => [l.id, gatesByStep(l.id)])),
    treeFiles: Object.fromEntries(d.labs.flatMap((l) => (treeFile(l) ? [[l.id, treeFile(l)!]] : []))),
    chats,
    notify: d.notify !== false,
  };
}

/** Ghi lab mới: tăng phiên bản, lưu bản trước vào lịch sử (gộp các lần sửa liên tiếp của bạn trong 90 giây). */
function commit(d: StoreFile, next: Lab, by: string, summary: string): Lab {
  const i = d.labs.findIndex((x) => x.id === next.id);
  if (i < 0) throw new Error("Tree này đã bị xoá.");
  const prev = d.labs[i];
  const saved: Lab = { ...next, project: prev.project, rev: (prev.rev ?? 0) + 1 };
  d.labs[i] = saved;
  const hist = readHist(saved.id);
  const last = hist.at(-1);
  const now = new Date();
  if (last && last.by === by && by === "Bạn" && now.getTime() - Date.parse(last.at) < 90_000) {
    last.at = now.toISOString();
    last.rev = saved.rev;
    if (summary && !last.summary.includes(summary)) last.summary = `${last.summary}; ${summary}`.slice(-300);
  } else hist.push({ at: now.toISOString(), by, summary: summary || "sửa", rev: saved.rev, before: prev });
  mkdirSync(histDir, { recursive: true });
  writeJson(histOf(saved.id), hist.slice(-40));
  if (by !== "Bạn") noticeWaiting(d, prev, saved);
  return saved;
}

// ---------- 🔔 báo khi tree chờ bạn ----------
let notifications: PluginServerContext["notifications"] | null = null;

/** Chat vừa sửa tree mà có thêm hộp chờ bạn (A/B, chốt, duyệt, tự làm, tắc): gửi thông báo, bấm vào mở chat chính của tree. */
function noticeWaiting(d: StoreFile, prev: Lab, next: Lab): void {
  if (!notifications || d.notify === false) return;
  const key = (w: { step: LabStep; label: string }) => `${w.step.id}:${w.label}`;
  const before = new Set(waitingItems(prev).map(key));
  const fresh = waitingItems(next).filter((w) => !before.has(key(w)));
  if (!fresh.length) return;
  const agentId = mainChat(d, next.id);
  const body = fresh
    .slice(0, 3)
    .map((w) => `${KINDS[w.step.kind].icon} ${w.label}: ${w.step.title.slice(0, 40)}`)
    .join("\n");
  notifications
    .send({
      title: `${next.icon} ${next.name.slice(0, 40)} đang chờ bạn`,
      body: fresh.length > 3 ? `${body}\n… và ${fresh.length - 3} việc nữa` : body,
      key: `kmq-tree-${next.id}-${fresh.map(key).join(",")}`.slice(0, 200),
      ...(agentId ? { open: { type: "agent" as const, agentId } } : {}),
    })
    .catch((e: unknown) => console.error("kmq: gửi thông báo tree", e));
}

/** Tóm tắt khác biệt khi bạn sửa trên bảng. */
function diffText(a: Lab, b: Lab): string {
  const out: string[] = [];
  const ida = new Map(a.steps.map((s) => [s.id, s]));
  const idb = new Map(b.steps.map((s) => [s.id, s]));
  for (const s of b.steps) if (!ida.has(s.id)) out.push(`thêm ${KINDS[s.kind].icon} "${s.title.slice(0, 30)}"`);
  for (const s of a.steps) if (!idb.has(s.id)) out.push(`xoá ${KINDS[s.kind].icon} "${s.title.slice(0, 30)}"`);
  for (const s of b.steps) {
    const o = ida.get(s.id);
    if (!o) continue;
    const { x, y, ...p } = s;
    const { x: ox, y: oy, ...q } = o;
    if (JSON.stringify(p) !== JSON.stringify(q)) out.push(`sửa "${s.title.slice(0, 30)}"`);
    else if (x !== ox || y !== oy) out.push("xếp lại");
  }
  if (JSON.stringify(a.edges) !== JSON.stringify(b.edges)) out.push("đổi dây");
  if (a.goal !== b.goal || a.name !== b.name || a.icon !== b.icon) out.push("sửa tên/mục đích");
  if (JSON.stringify(a.rules) !== JSON.stringify(b.rules)) out.push("sửa bài học");
  return [...new Set(out)].slice(0, 6).join(", ");
}

function update(fn: (d: StoreFile) => void): LabOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  writeTreeFiles(d);
  return overview(d);
}

/** Sửa một tree qua lệnh (chat) rồi lưu. */
function edit(labId: string, by: string, summary: string, fn: (lab: Lab) => Lab): Lab {
  let out: Lab | null = null;
  update((d) => {
    const lab = d.labs.find((l) => l.id === labId);
    if (!lab) throw new Error("Không thấy work tree.");
    out = commit(d, fn(structuredClone(lab)), by, summary);
  });
  return out!;
}

// ---------- 🚦 kiểm máy ----------

const gateLog = (labId: string) => join(gatesLogDir, `${labId}.jsonl`);
function readGates(labId: string): GateResult[] {
  try {
    return readFileSync(gateLog(labId), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as GateResult];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}
function gatesByStep(labId: string): Record<string, GateResult[]> {
  const out: Record<string, GateResult[]> = {};
  for (const g of readGates(labId).reverse()) {
    const a = (out[g.step] ??= []);
    if (a.length < 8) a.push(g);
  }
  return out;
}

/** Server chạy lệnh của 🚦, ghi kết quả. Đếm số lần trượt liên tiếp theo người gọi; quá số lần sửa thì bắt dừng báo người dùng. */
async function runLabGate(labId: string, stepId: string, file: string, by: string, force = false, box = "", v = 0): Promise<GateResult> {
  const lab = read().labs.find((l) => l.id === labId);
  if (!lab) throw new Error("Không thấy work tree.");
  const s = lab.steps.find((x) => x.id === stepId);
  if (!s) throw new Error(`Không thấy hộp "${stepId}". Gọi kmq_tree_read để xem id.`);
  if (s.kind !== "check") throw new Error(`"${s.title}" không phải 🚦 kiểm máy.`);
  if (!s.command.trim()) throw new Error(`🚦 "${s.title}" chưa có lệnh. Viết script trong project rồi gắn vào trường command (kmq_tree_update).`);
  const prev = readGates(labId).filter((g) => g.step === stepId && g.by === by);
  const lastPass = prev.map((g) => g.passed).lastIndexOf(true);
  const fails = prev.length - 1 - lastPass;
  const max = Math.max(1, s.retries + 1);
  if (!force && fails >= max)
    throw new Error(`🚦 "${s.title}" đã trượt ${fails}/${max} lần cho phép. DỪNG, báo người dùng kết quả đo và hỏi hướng xử lý (đánh số lựa chọn). Không tự hạ tiêu chí.`);
  let passed = false;
  let summary = "";
  let raw = "";
  try {
    ({ passed, summary, raw } = await runGate(s.command, { file, project: workDir(lab), out: outDir(lab) }));
  } catch (e) {
    summary = e instanceof Error ? e.message : String(e);
    raw = summary;
  }
  const res: GateResult = { step: stepId, passed, summary: summary.slice(0, 1500), attempt: fails + 1, file, by, at: new Date().toISOString(), raw, box, v };
  mkdirSync(gatesLogDir, { recursive: true });
  appendFileSync(gateLog(labId), JSON.stringify(res) + "\n", "utf8");
  return res;
}

const gateReply = (s: LabStep | undefined, r: GateResult) => {
  const max = Math.max(1, (s?.retries ?? 2) + 1);
  const head = r.passed ? `KIỂM QUA ✓ (${s?.title ?? r.step})` : `KIỂM TRƯỢT ✗ (${s?.title ?? r.step}, lần ${r.attempt}/${max})`;
  const next = r.passed ? "Đi tiếp." : r.attempt >= max ? "Hết số lần sửa: DỪNG, báo người dùng số đo và hỏi hướng xử lý." : "Sửa đúng chỗ trượt, lưu file, rồi gọi lại kmq_gate_run.";
  return `${head}\n${r.summary}\n${next}\n--- output ---\n${r.raw.slice(-1500)}`;
};

// ---------- kiểm công cụ ----------

/** Công cụ đang có: MCP server đã cài, provider đang bật, Blender. Trả từng thứ cần dùng: có / thiếu. */
function toolsCheck(needs: string[]): string {
  const mcps = catalog().filter((e) => !e.disabled).map((e) => e.name);
  const down = new Set(downServers());
  const provs = accountsLike().map((p) => p.label);
  const blender = blenderExe();
  const have = [...mcps.map((m) => `MCP ${m}${down.has(m) ? " (đang lỗi)" : ""}`), ...provs.map((p) => `agent ${p}`), ...(blender ? [`Blender (${blender})`] : [])];
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  const lines = needs.map((n) => {
    const k = norm(n);
    const hit = have.find((h) => norm(h).includes(k) || (k.length > 3 && k.includes(norm(h.replace(/^(MCP|agent) /, "").split(" ")[0]))));
    return hit ? `✅ ${n} — có: ${hit}` : `❌ ${n} — chưa thấy (cần cài/bật; KHÔNG tự cài, hỏi người dùng)`;
  });
  return `${lines.length ? lines.join("\n") + "\n\n" : ""}Đang có: ${have.join(", ") || "(không thấy gì)"}`;
}

// ---------- hướng dẫn chat ----------

const ruleLine = (r: LabRule, lab: Lab) => `- ${r.status === "trial" ? "🧪 (đang thử) " : "📜 "}${r.text}${r.steps.length ? `  [áp cho: ${r.steps.map((id) => lab.steps.find((s) => s.id === id)?.title.slice(0, 30) ?? id).join(", ")}]` : ""}`;
const rulesText = (lab: Lab) => {
  const rs = lab.rules.filter((r) => r.status === "trial" || r.status === "active");
  return rs.length ? `BÀI HỌC & LUẬT (bắt buộc theo):\n${rs.map((r) => ruleLine(r, lab)).join("\n")}\n` : "";
};

/** Cách chat làm việc với tree. Đi từng mục tiêu, chắc mới đi tiếp. */
const COMPANION = `CÁCH LÀM VIỆC VỚI WORK TREE — đi từ con số 0 tới workflow tự động, TỪNG MỤC TIÊU MỘT. Mọi việc diễn ra trong chat; bảng cạnh chat để người dùng xem, sửa hộp, bấm A/B và 🔒 chốt.

6 loại hộp (gọi đúng tên này khi nói với người dùng):
🎯 Mục tiêu (goal) — một câu ngắn người dùng nói + "đạt khi". Mỗi mục tiêu là một chặng.
🧪 Cách thử (try) — một phương án: ai làm (who), agent, công cụ (tools), cách làm (how), chi phí (cost).
🚦 Kiểm máy (check) — script đo bằng số, server chạy qua kmq_gate_run.
⚖️ So (compare) — 2 bản (a, b) cạnh concept cùng góc; AI ghi gợi ý (aiPick, aiWhy), NGƯỜI bấm A/B là quyết.
🔒 Đã chốt (lock) — bản tốt nhất + công thức (from = 🧪 thắng). Đầu vào của mục tiêu sau. CHỈ người chốt.
⛔ Tắc (stuck) — hết hạn mức (limit của 🎯) mà chưa đạt: lý do + đề xuất (thường: chuyển cho người làm 🤝/👤).
Dây (gọn, không lằng nhằng): 🎯 → các 🧪 (song song) · 🎯 → 🚦 → ⚖️ → 🔒 → 🎯 chặng sau. Dây A/B → ⚖️ bảng TỰ VẼ theo a/b, không connect. KHÔNG nối 🧪 → 🧪, KHÔNG nối 🧪 → 🚦 (server từ chối).
- Sửa tiếp CÙNG cách làm (v2, v3…) = PHIÊN BẢN trong chính hộp đó: kmq_box_result newVersion:true + change ("đổi sừng mái thành 1 mẫu nhân 4"). Chỉ thêm 🧪 mới khi đổi HẲN cách làm (nối từ 🎯).
- MỖI CHẶNG MỘT ⚖️: so vòng mới thì update_box ⚖️ đó với a/b mới (av/bv = phiên bản, A và B có thể là 2 phiên bản của cùng 🧪); vòng cũ tự cất vào lịch sử của ⚖️.
- 🚦 kiểm bản nào: kmq_gate_run với box (+ v) → bảng hiện huy hiệu 🚦 ✓/✗ trên 🧪 đó.
- Cách thử bỏ hẳn: update_box dropped:true (vẽ mờ). Thua ở ⚖️ hoặc không phải bản chốt thì tự mờ.
- 🔒 chỉ một dây vào (từ ⚖️). Người bấm chốt thì server tự gọn chặng.

QUY TRÌNH MỖI CHẶNG:
1. Mục tiêu: hỏi người dùng MỘT mục tiêu quan trọng nhất trước (ngắn, vd "ảnh concept đúng tỉ lệ, không méo chi tiết"). Bạn soạn nháp "đạt khi" (2-4 dòng kiểm được), họ gật hoặc sửa. Ghi 🎯. Chưa có đầu vào thì tạo 🔒 "Đầu vào" (concept, model mẫu…) state locked trước 🎯 đầu tiên. Không đoán trước cả chuỗi mục tiêu; với asset 3D có thể GỢI Ý thang: ảnh tham chiếu chuẩn → khối thô đúng tỉ lệ (blockout) → chi tiết từng module → lắp + hài hoà → sẵn sàng cho game.
2. Phương án: đề xuất 2-3 🧪 (đánh số), mỗi cách ghi rõ ai làm, công cụ, chi phí. GỌI kmq_tools_check với các công cụ cần, báo ✅ có / ❌ thiếu (không tự cài). Hỏi người dùng đồng ý.
3. Đồng ý thì vẽ hộp (kmq_tree_update): các 🧪 nối từ 🎯, 🚦 nếu đo được bằng máy, ⚖️ so, 🔒 nháp (state proposed). Rồi CHẠY: các 🧪 độc lập chạy song song (kmq_step_delegate cho từng cách, mỗi cách một chat; tool trả về ngay, bạn nhận tin "📦 …" khi xong — trong lúc chờ có thể kết thúc lượt). Mỗi 🧪 xong gọi kmq_box_result (status, file, image, note).
4. Kiểm: 🚦 qua kmq_gate_run (không tự kết luận). So: đặt 2 bản cạnh concept CÙNG GÓC (ghép 1 ảnh), ghi aiPick + aiWhy vào ⚖️, nhờ người dùng bấm A/B trên bảng (hoặc nói trong chat). Luôn so với 🔒 tốt nhất đang có nếu có — không chấm điểm tuyệt đối 1-10.
5. Chốt: bản thắng → cập nhật 🔒 (from = 🧪 thắng, fromV = phiên bản thắng, file, image, note = công thức ngắn), state proposed, mời người dùng bấm 🔒 Chốt. Người chốt rồi mới sang 🎯 sau (bạn sẽ nhận tin nhắn).
6. Hết hạn mức (số 🧪 của chặng > limit, hoặc 🚦 trượt quá số lần) mà chưa đạt: tạo ⛔ với lý do + đề xuất, dừng hỏi người dùng.

LUẬT:
- KHÔNG TỰ NỚI TIÊU CHÍ: "đạt khi", hạn mức (limit) của 🎯, lệnh / ngưỡng / số lần sửa của 🚦 đã có thì bạn chỉ ĐỀ XUẤT (update_box kèm why) — server giữ ở trạng thái chờ, người dùng bấm Đồng ý trên bảng. Không tự hạ ngưỡng, không tự "căn lại" ảnh cho qua 🚦, không tự nâng hạn mức. Người dùng nói rõ đồng ý trong chat thì gọi lại với approved:true.
- LỜI CHÊ = TIÊU CHÍ MỚI: mỗi lần người dùng chê hoặc nêu yêu cầu mới (vd "khối sừng chưa rõ", "4 góc phải giống nhau"), đề xuất thêm dòng "🆕 …" vào "đạt khi" của 🎯 (giữ các dòng cũ). Như vậy lần chạy tự động sau cũng kiểm điều đó.
- 🚦 PHẢI BẮT ĐƯỢC LỖI THẬT: 🚦 luôn qua mà người dùng vẫn chê = 🚦 đang đo sai thứ. Điều người dùng chê mà đo được bằng máy (kích thước, số chi tiết, các chi tiết lặp có giống nhau không, tris…) thì đề xuất thêm vào lệnh 🚦 (script trong project, vd library/gates/). Việc bạn vừa kiểm bằng tay (cắt ảnh so, đo) cũng biến thành lệnh 🚦. Có sẵn: so các chi tiết lặp trong 1 ảnh giống nhau không: {blender} -b --python {kmq}/image/parts_alike.py -- {file} '{"boxes":[[x0,y0,x1,y1],...],"thr":0.7,"mirror":true}' (toạ độ pixel, gốc trên-trái; nên dùng trên ảnh bảng chi tiết / nhìn thẳng).
- Mỗi lượt hỏi người dùng TỐI ĐA MỘT câu cần trả lời; lựa chọn đánh số 1, 2, 3. Có lựa chọn "chốt" thì ghi rõ "bấm 🔒 Chốt trên bảng".
- Chặng đã 🔒 không được lùi: không sửa/xoá hộp của nó; mỗi lần làm chặng sau, chạy lại 🚦 của các chặng đã chốt trên bản mới (kiểm hồi quy).
- Phần đã chốt là khối dùng lại: không dựng lại từ đầu.
- Hộp người làm (who human/both): viết checklist ngắn rồi DỪNG chờ họ bấm "Tôi làm xong" (bạn nhận tin nhắn). both: AI làm nháp trước, sau khi người chỉnh thì ghi vào note người đã sửa gì.
- Tốn credit/tiền (Tripo…): đọc giá thật trên nút trước, hỏi người dùng, không tự bấm.
- Điều đáng nhớ (lỗi lặp, mẹo, số đo tốt) → add_rule status "trial" kèm scope. Người dùng chốt thành luật trên bảng.
- Trả lời tiếng Việt, ngắn.
- Mọi 🎯 đã 🔒 = tree ngon: báo người dùng. Lần sau làm asset mới: tạo chat mới, bấm nút "Work tree", chọn tree này → "Đi theo".`;

function kickoffPrompt(lab: Lab, idea: string): string {
  return `Chat này là WORK TREE "${lab.name}" (mã ${lab.id}). Dùng kmq_tree_read / kmq_tree_update để đọc và vẽ tree; người dùng thấy tree ở bảng cạnh chat.

Ý tưởng: ${idea.trim() || "(chưa có)"}
Thư mục làm việc: ${workDir(lab)}

Lượt đầu: tóm tắt 2 dòng bạn hiểu (nếu có ý tưởng/ảnh), rồi hỏi người dùng MỤC TIÊU QUAN TRỌNG NHẤT đầu tiên (gợi ý 2-3 lựa chọn đánh số). Chưa vẽ cách thử khi chưa có mục tiêu.

${COMPANION}`;
}

function delegatePrompt(lab: Lab, s: LabStep, note: string): string {
  const g = goalOf(lab, s.id);
  const handoff = join(outDir(lab), "steps", `${s.id}.md`);
  const task =
    s.kind === "compare"
      ? `⚖️ SO 2 BẢN (bạn là người so độc lập, không phải người làm): A = ${lab.steps.find((x) => x.id === s.a)?.title ?? s.a}, B = ${lab.steps.find((x) => x.id === s.b)?.title ?? s.b}. Đặt cả hai cạnh concept CÙNG GÓC (ghép 1 ảnh), tiêu chí: ${s.how || "giống concept hơn, hài hoà hơn"}. Kết luận A / B / ngang nhau và vì sao (cụ thể, kèm số đo nếu có). Không chấm thang 1-10.`
      : `🧪 CÁCH THỬ "${s.title}": ${s.how || s.title}${s.tools.length ? `. Công cụ: ${s.tools.join(", ")}` : ""}.`;
  const skills = skillRefs(s.how);
  return `Bạn làm MỘT hộp trong work tree "${lab.icon} ${lab.name}". Chat chính giao việc này và đang chờ bàn giao.

Mục tiêu của chặng: ${g ? `${g.title}${g.done.trim() ? `\nĐạt khi:\n${g.done.trim()}` : ""}` : "(chưa rõ)"}
${task}
${skills.length ? `Gọi skill: ${skills.map((k) => "/" + k).join(", ")}.\n` : ""}${rulesText(lab)}
Thư mục làm việc: ${workDir(lab)} · kết quả để trong ${join(outDir(lab), "steps", s.id)}/
Từ chat chính: ${note || "(không có)"}

Xong (hoặc không làm được), viết BÀN GIAO vào ${handoff}: đã làm gì, file kết quả (đường dẫn tuyệt đối), ảnh so concept, vấn đề còn lại. Tin nhắn cuối của bạn = đúng nội dung bàn giao. Không hỏi người dùng trừ khi bắt buộc (tốn credit, thiếu file). Không sửa work tree.`;
}

/** Chat đi theo work tree: các chặng đã 🔒 làm đúng công thức cho asset mới, ghi kết quả vào lượt chạy (không đè tree). */
function followPrompt(lab: Lab, run: LabRun): string {
  const goals = lockedGoals(lab);
  const open = goalsInOrder(lab).filter((g) => goalState(lab, g.id) !== "locked");
  const stages = goals.map((g, i) => {
    const st = stageOf(lab, g.id);
    const lock = st.find((s) => s.kind === "lock" && s.state === "locked");
    const win = lock?.from ? lab.steps.find((s) => s.id === lock.from) : undefined;
    const fixes = win ? win.versions.slice(0, lock?.fromV || win.versions.length).filter((v) => v.change).map((v) => `v${v.n}: ${v.change}`) : [];
    const checks = st.filter((s) => s.kind === "check" && s.command.trim());
    return `CHẶNG ${i + 1} (mã ${g.id}): 🎯 ${g.title}
${g.done.trim() ? `   Đạt khi: ${g.done.trim().replace(/\n/g, "; ")}\n` : ""}   Cách làm đã chốt: ${win ? `${WHO[win.who].icon} ${win.who === "human" ? "NGƯỜI LÀM" : win.agent}${win.tools.length ? ` + ${win.tools.join(", ")}` : ""} — ${win.how || win.title}` : lock?.note || "(xem ghi chú bản chốt)"}
${fixes.length ? `   Các lần sửa đã cần để đạt (làm luôn từ đầu): ${fixes.join("; ")}\n` : ""}${lock?.note ? `   Ghi chú bản chốt: ${lock.note}\n` : ""}${lock?.file ? `   Bản chốt của asset cũ (tham khảo, để so chất lượng): ${lock.file}\n` : ""}${checks.map((c) => `   🚦 ${c.title}: kmq_gate_run {"step":"${c.id}","file":"<file vừa làm>"}`).join("\n")}${win?.who === "human" || win?.who === "both" ? "\n   Có phần NGƯỜI làm: viết checklist rồi DỪNG chờ người dùng." : ""}`;
  });
  return `Chat này ĐI THEO WORK TREE "${lab.icon} ${lab.name}" cho một asset MỚI (lượt chạy ${run.id}).
${lab.goal ? `Mục đích của tree: ${lab.goal}\n` : ""}Đầu vào: ${run.input.trim() || "chưa có — hỏi người dùng gửi đầu vào của asset mới (ảnh concept, model mẫu, yêu cầu riêng) rồi chờ."}
Thư mục làm việc: ${workDir(lab)} · để kết quả trong ${join(outDir(lab), "runs", run.id)}/

${rulesText(lab)}
${stages.join("\n\n")}

CÁCH ĐI THEO:
- Làm lần lượt từng chặng trên, ĐÚNG cách đã chốt, không tự đổi công cụ. Bắt đầu mỗi chặng gọi kmq_run_report {stage, status:"doing"}; xong gọi kmq_run_report với status pass/fail/stuck, file, image (ghép cạnh concept), note.
- 🚦 phải qua mới pass. Trượt quá số lần cho phép thì status fail, DỪNG hỏi người dùng (đánh số lựa chọn).
- Đang đi theo thì KHÔNG sửa tree (server chặn): kết quả nằm ở lượt chạy, tree giữ nguyên cho lần sau. Thấy cách làm tốt hơn / bước thừa / lỗi lặp thì gửi kèm kmq_run_report suggest: "…" — thành bài học chờ người dùng duyệt.
- Tốn credit thì hỏi trước.
- Xong chặng cuối: tóm tắt từng chặng (đạt/không, file) và chặng nào yếu nhất. ${open.length ? `Sau đó tree còn ${open.length} 🎯 CHƯA CHỐT (${open.map((g) => `"${g.title}"`).join(", ")}): bạn thành chat làm tiếp tree — gọi kmq_tree_read và làm chặng đó theo cách bên dưới.` : "Tree không còn chặng chưa chốt: hỏi người dùng có muốn thêm mục tiêu mới cho tree (làm tiếp theo cách bên dưới) hay dừng."}

${COMPANION}`;
}

// ---------- chat ↔ tree ----------

function pickLab(d: StoreFile, agentId: string, labId?: string): Lab {
  const id = labId ?? d.links[agentId];
  const lab = id ? d.labs.find((l) => l.id === id || l.name === id) : undefined;
  if (!lab)
    throw new Error(
      labId
        ? `Không thấy work tree "${labId}". Có: ${d.labs.map((l) => `${l.name} (${l.id})`).join(", ") || "chưa có"}.`
        : `Chat này chưa gắn work tree. Gọi kmq_tree_new (tạo mới) hoặc kmq_tree_link (gắn tree có sẵn). Có: ${d.labs.map((l) => `${l.name} (${l.id})`).join(", ") || "chưa có"}.`,
    );
  return lab;
}

/** Chat chính của tree (gắn gần nhất) để báo khi người bấm trên bảng. */
/** Lượt đang đi theo tree của một chat (đang ở các chặng đã chốt). */
const activeRun = (d: StoreFile, agentId: string) => d.runs.find((r) => r.agentId === agentId && r.state === "doing");
/** Chat chính của tree (nhận tin A/B, chốt, duyệt): chat gắn gần nhất mà không đang đi theo các chặng đã chốt. */
const mainChat = (d: StoreFile, labId: string) =>
  Object.entries(d.links)
    .filter(([a, l]) => l === labId && !activeRun(d, a))
    .map(([a]) => a)
    .at(-1);
/** Gắn chat vào tree, đưa lên cuối để thành chat chính mới nhất. */
const relink = (d: StoreFile, agentId: string, labId: string) => {
  delete d.links[agentId];
  d.links[agentId] = labId;
};

function blank(name: string, project: string): Lab {
  return { id: randomUUID().slice(0, 8), name: name.trim() || "Tree mới", icon: "🌱", goal: "", project: project.trim() && existsSync(project.trim()) ? project.trim() : "", steps: [], edges: [], rules: [], rev: 1 };
}

function accountsLike(): { id: string; label: string }[] {
  const cfg = readJson<{ agents?: { providers?: Record<string, { label?: string; enabled?: boolean }> } }>(join(paseoHome, "config.json"), {});
  const ps = cfg.agents?.providers ?? {};
  const out = [{ id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }].filter((x) => ps[x.id]?.enabled !== false);
  for (const [id, p] of Object.entries(ps)) if (p.enabled !== false && !out.some((x) => x.id === id)) out.push({ id, label: p.label ?? id });
  return out;
}

/** Chat KMQ tự mở chạy không cần bấm cấp quyền từng lệnh: Claude "auto", Codex "auto-review". */
function autoMode(provider: string): string | undefined {
  const fam = provider.split("/")[0];
  if (fam.startsWith("claude")) return "auto";
  if (fam.startsWith("codex")) return "auto-review";
  return undefined;
}

async function providerFor(paseo: PaseoApi, agentName: string): Promise<string> {
  if (agentName === "Claude" || agentName === "Bạn") return PROVIDERS[0];
  const want = agentName.toLowerCase();
  for (const p of accountsLike().filter((p) => p.label.toLowerCase() === want || p.id.toLowerCase() === want || providerFamily(p.id) === want)) {
    try {
      const r = (await paseo.providers.listModels(p.id as never)) as { models?: { id?: string; isSelectable?: boolean }[] };
      const m = (r.models ?? []).find((x) => typeof x.id === "string" && x.isSelectable !== false);
      if (m?.id) return `${p.id}/${m.id}`;
    } catch {
      /* thử provider kế */
    }
  }
  throw new Error(`Không thấy provider cho "${agentName}" trong Paseo. Bật provider đó, hoặc đổi agent của hộp.`);
}

async function newChat(paseo: PaseoApi, lab: Lab, title: string, prompt: string, provider = PROVIDERS[0]): Promise<string> {
  // Chat do tree mở được gắn tree ngay sau khi tạo, nhưng phiên mở trước đó: đánh dấu theo tên để có đủ tool.
  treeChatTitles.add(title.slice(0, 80));
  const agent = await paseo.agents.create({ cwd: workDir(lab), title: title.slice(0, 80), config: { provider, modeId: autoMode(provider) }, prompt });
  return agent.id;
}

/** Mở lại phiên chat (giữ lịch sử) để nạp lại tool; bỏ qua khi chat đang chạy. */
async function reloadIfIdle(paseo: PaseoApi, agentId: string): Promise<void> {
  try {
    const ref = paseo.agents.ref(agentId);
    const snap = ((await ref.refresh()) as unknown as { agent?: { status?: string } } | null)?.agent ?? null;
    if (snap?.status && snap.status !== "running" && snap.status !== "initializing") await ref.reload();
  } catch (e) {
    console.error("kmq: mở lại chat", e);
  }
}

/** Nhắn chat: đang chạy thì chèn vào lượt hiện tại (không ngắt việc đang làm). */
const notify = (paseo: PaseoApi, agentId: string, msg: string) =>
  paseo.agents
    .ref(agentId)
    .send(msg, { activeTurnBehavior: "steer" })
    .catch((e: unknown) => console.error("kmq: báo chat", e));

/** Chat được giao một hộp thì không sửa tree (chỉ chat chính sửa, tránh hai chat ghi đè nhau). */
function noDelegate(agentId: string): void {
  const d = read();
  const g = d.delegates[agentId];
  if (g) throw new Error(`Chat này chỉ được giao làm hộp "${g.step}". Không sửa work tree: viết BÀN GIAO rồi kết thúc, chat chính sẽ ghi kết quả.`);
  const r = activeRun(d, agentId);
  if (r) throw new Error(`Chat này đang ĐI THEO work tree (lượt ${r.id}): không sửa tree. Ghi kết quả bằng kmq_run_report; thấy cách tốt hơn thì kmq_run_report suggest.`);
}

const text = (v: unknown) => ({ text: typeof v === "string" ? v : JSON.stringify(v) });
const fail = (e: unknown) => ({ text: e instanceof Error ? e.message : String(e), isError: true });
const chatName = (agent: { id: string; title?: string | null }) => `chat: ${(agent.title ?? agent.id.slice(0, 8)).slice(0, 40)}`;

const treeTools = [
  defineAgentTool({
    name: "kmq_tree_read",
    title: "Đọc work tree",
    description: "Đọc work tree gắn với chat này: các chặng (🎯 mục tiêu và trạng thái), mọi hộp (id, loại, ai làm, kết quả), dây, bài học. Kèm hướng dẫn làm việc. Gọi trước khi sửa để có id.",
    input: z.object({ labId: z.string().optional().describe("Bỏ trống = tree gắn với chat này") }),
    execute: ({ labId }, { agent }) => {
      try {
        const lab = pickLab(read(), agent.id, labId);
        return text(`${JSON.stringify(brief(lab))}\n\n${COMPANION}`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_tree_update",
    title: "Sửa work tree",
    description:
      "Vẽ/sửa work tree gắn với chat này: thêm/sửa/xoá hộp (🎯 goal, 🧪 try, 🚦 check, ⚖️ compare, 🔒 lock, ⛔ stuck), nối dây, ghi bài học. Bảng cạnh chat đổi ngay; người dùng hoàn tác được. Chặng đã 🔒 thì không sửa được.",
    input: z.object({
      labId: z.string().optional(),
      summary: z.string().describe("1 câu tiếng Việt: sửa gì và vì sao"),
      ops: z.array(TreeOp).min(1),
    }),
    execute: ({ labId, summary, ops }, { agent }) => {
      try {
        noDelegate(agent.id);
      } catch (e) {
        return fail(e);
      }
      try {
        const lab0 = pickLab(read(), agent.id, labId);
        let did: string[] = [];
        const out = edit(lab0.id, chatName(agent), summary, (lab) => {
          const r = applyOps(lab, ops, chatName(agent), agentIds());
          did = r.did;
          return r.lab;
        });
        return text(`Đã cập nhật "${out.name}" (bản ${out.rev}): ${did.join("; ")}.\n${JSON.stringify(brief(out))}`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_box_result",
    title: "Ghi kết quả một hộp",
    description: "Ghi kết quả khi một 🧪 cách thử đang làm / xong / hỏng / chờ người (hoặc cập nhật file/ảnh của 🔒 nháp). Bảng tô hộp đang làm và hiện ảnh kết quả. Gọi khi BẮT ĐẦU (status doing) và khi XONG mỗi hộp.",
    input: z.object({
      box: z.string().describe("id hộp"),
      status: z.enum(["doing", "done", "fail", "wait"]).describe("doing = đang làm; done = xong; fail = không làm được; wait = chờ người làm/chỉnh"),
      file: z.string().default("").describe("File kết quả (đường dẫn tuyệt đối)"),
      image: z.string().default("").describe("Ảnh kết quả, tốt nhất ghép cạnh concept cùng góc"),
      note: z.string().default("").describe("Ngắn: làm gì, số đo, lỗi gì, người sửa gì"),
      newVersion: z.boolean().default(false).describe("true = SỬA TIẾP cùng cách làm (v2, v3…): thêm phiên bản vào chính hộp này thay vì thêm hộp 🧪 mới. Bản cũ vẫn giữ để so"),
      change: z.string().default("").describe("Với newVersion: bản này đổi gì so với bản trước, 1 câu"),
      labId: z.string().optional(),
    }),
    execute: ({ box, status, file, image, note, newVersion, change, labId }, { agent }) => {
      try {
        noDelegate(agent.id);
      } catch (e) {
        return fail(e);
      }
      try {
        const lab0 = pickLab(read(), agent.id, labId);
        const out = edit(lab0.id, chatName(agent), "", (lab) => {
          const s = lab.steps.find((x) => x.id === box);
          if (!s) throw new Error(`Không thấy hộp "${box}". Gọi kmq_tree_read để xem id.`);
          if (s.kind !== "try" && !(s.kind === "lock" && s.state !== "locked")) throw new Error(`Hộp ${KINDS[s.kind].icon} "${s.title}" không ghi kết quả bằng tool này (chỉ 🧪 và 🔒 nháp). ⚖️: kmq_tree_update aiPick/aiWhy; 🚦: kmq_gate_run.`);
          const g = goalOf(lab, s.id);
          if (g && goalState(lab, g.id) === "locked") throw new Error(`Chặng "${g.title}" đã 🔒 chốt, không ghi đè được.`);
          const now = new Date().toISOString();
          if (s.kind === "try" && newVersion) {
            if (!s.versions.length && (s.file || s.image || s.status)) s.versions.push({ n: 1, change: "", status: s.status, file: s.file, image: s.image, note: s.note, at: s.at });
            s.file = file;
            s.image = image;
            s.note = note.slice(0, 1200);
            s.versions.push({ n: s.versions.length + 1, change: change.slice(0, 300), status, file, image, note: s.note, at: now });
            s.dropped = false;
          } else {
            if (file) s.file = file;
            if (image) s.image = image;
            if (note) s.note = note.slice(0, 1200);
            const v = s.versions.at(-1);
            if (s.kind === "try" && v) Object.assign(v, { status, file: s.file, image: s.image, note: s.note, at: now });
          }
          if (s.kind === "try") s.status = status;
          s.at = now;
          return lab;
        });
        const s = out.steps.find((x) => x.id === box)!;
        const g = goalOf(out, s.id);
        const tries = g ? stageOf(out, g.id).filter((x) => x.kind === "try") : [];
        return text(`Đã ghi ${KINDS[s.kind].icon} "${verName(out, s.id)}": ${status}.${g && tries.length > g.limit ? ` Chặng đã có ${tries.length}/${g.limit} cách thử — vượt hạn mức: nếu chưa đạt thì tạo ⛔ hoặc ĐỀ XUẤT nâng hạn mức (update_box 🎯 limit + why, chờ người dùng duyệt). Không tự làm tiếp.` : ""}`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_run_report",
    title: "Ghi kết quả một chặng (đi theo tree)",
    description: "Chat đang đi theo work tree cho asset mới: ghi kết quả từng chặng đã 🔒 vào lượt chạy (không đè lên tree). Gọi khi bắt đầu (doing) và khi xong (pass/fail/stuck) mỗi chặng. suggest = cải tiến / bài học cho tree, chờ người dùng duyệt.",
    input: z.object({
      stage: z.string().describe("id 🎯 của chặng"),
      status: z.enum(["doing", "pass", "fail", "stuck"]).describe("pass chỉ khi 🚦 qua và đạt 'đạt khi'"),
      file: z.string().default(""),
      image: z.string().default("").describe("Ảnh kết quả, tốt nhất ghép cạnh concept"),
      note: z.string().default("").describe("Ngắn: làm gì, số đo, lỗi gì"),
      suggest: z.string().default("").describe("Cải tiến cho tree (cách làm tốt hơn, bước thừa, lỗi lặp) — thành bài học chờ duyệt"),
    }),
    execute: ({ stage, status, file, image, note, suggest }, { agent }) => {
      try {
        let reply = "";
        update((d) => {
          const run = activeRun(d, agent.id);
          if (!run) throw new Error("Chat này không đang đi theo work tree nào (hoặc lượt đã xong). Chặng chưa chốt thì làm bằng kmq_tree_update / kmq_box_result.");
          const lab = d.labs.find((l) => l.id === run.labId);
          if (!lab) throw new Error("Tree đã bị xoá.");
          const st = run.stages.find((x) => x.goal === stage);
          if (!st) throw new Error(`Chặng "${stage}" không thuộc lượt này. Các chặng: ${run.stages.map((x) => `${lab.steps.find((s) => s.id === x.goal)?.title ?? x.goal} (${x.goal})`).join(", ")}.`);
          Object.assign(st, { status, at: new Date().toISOString() }, file ? { file } : {}, image ? { image } : {}, note ? { note: note.slice(0, 1200) } : {});
          if (suggest.trim()) {
            const next = structuredClone(lab);
            next.rules.push({ id: randomUUID().slice(0, 8), text: `[lượt ${run.id}] ${suggest.trim()}`, at: new Date().toISOString(), by: chatName(agent), status: "trial", steps: [stage], gate: "" });
            commit(d, next, chatName(agent), "đề xuất cải tiến từ lượt chạy");
          }
          const left = run.stages.filter((x) => x.status !== "pass");
          if (status === "stuck") run.state = "fail";
          else if (!left.length) run.state = "done";
          const name = (id: string) => lab.steps.find((s) => s.id === id)?.title ?? id;
          reply =
            run.state === "done"
              ? `Đã ghi. Lượt ${run.id} XONG mọi chặng đã chốt. Tóm tắt cho người dùng. Từ giờ bạn là chat làm tiếp tree (kmq_tree_update dùng được): còn 🎯 chưa chốt thì làm tiếp, không thì hỏi người dùng có muốn thêm mục tiêu mới.`
              : status === "stuck"
                ? `Đã ghi ⛔. Lượt ${run.id} dừng ở chặng "${name(stage)}". Báo người dùng lý do + đề xuất (đánh số).`
                : status === "pass"
                  ? `Đã ghi ✓. Chặng tiếp: "${name(left[0].goal)}" (mã ${left[0].goal}).`
                  : `Đã ghi ${status}.`;
        });
        return text(reply);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_gate_run",
    title: "Chạy 🚦 kiểm máy",
    description: "Chạy hộp 🚦 kiểm máy của work tree trên một file: server chạy script, trả QUA/TRƯỢT kèm số đo và ghi log. Bắt buộc dùng, không tự kết luận. Lưu file trước khi gọi.",
    input: z.object({
      step: z.string().describe("id hộp 🚦"),
      box: z.string().default("").describe("id 🧪 đang được kiểm: kết quả hiện thành huy hiệu 🚦 trên hộp đó (không nối dây 🧪 → 🚦)"),
      v: z.number().default(0).describe("Phiên bản của 🧪 (0 = mới nhất)"),
      file: z.string().default("").describe("File cần kiểm (.blend, .glb…). Rỗng = file của phiên bản box"),
      labId: z.string().optional(),
    }),
    execute: async ({ step, box, v, file, labId }, { agent }) => {
      try {
        const lab = pickLab(read(), agent.id, labId);
        const b = box ? lab.steps.find((x) => x.id === box) : undefined;
        if (box && !b) throw new Error(`Không thấy hộp "${box}".`);
        const ver = b ? v || b.versions.length : 0;
        const f = file || (b ? versionOf(b, v).file || versionOf(b, v).image : "");
        const res = await runLabGate(lab.id, step, f, chatName(agent), false, box, ver);
        return { text: gateReply(lab.steps.find((x) => x.id === step), res), isError: !res.passed };
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_tools_check",
    title: "Kiểm công cụ",
    description: "Trước khi chạy các 🧪 cách thử: kiểm máy đã có đủ công cụ chưa (MCP server, agent Claude/Codex…, Blender). Trả ✅ có / ❌ thiếu cho từng thứ cần. Không tự cài thứ thiếu.",
    input: z.object({ needs: z.array(z.string()).default([]).describe("Công cụ các cách thử cần, vd [\"Blender\",\"Tripo\",\"Codex\"]") }),
    execute: ({ needs }) => text(toolsCheck(needs)),
  }),
  defineAgentTool({
    name: "kmq_step_delegate",
    title: "Giao một hộp cho chat riêng",
    description:
      "Mở chat riêng cho agent của hộp (🧪 cách thử, hoặc ⚖️ so bởi người ngoài) và TRẢ VỀ NGAY (không chặn). Khi chat đó xong, bạn nhận tin nhắn kèm BÀN GIAO. Gọi nhiều lần để chạy các cách thử song song; trong lúc chờ làm việc khác hoặc kết thúc lượt. Chat được giao không sửa được tree.",
    input: z.object({
      step: z.string().describe("id hộp 🧪 hoặc ⚖️"),
      brief: z.string().default("").describe("Đầu vào cụ thể: file từ chặng trước, điều cần lưu ý, điều cần sửa (vd 'làm phiên bản mới: …')"),
      labId: z.string().optional(),
    }),
    execute: async ({ step, brief: note, labId }, { agent: me, paseo }) => {
      try {
        noDelegate(me.id);
        const lab = pickLab(read(), me.id, labId);
        const s = lab.steps.find((x) => x.id === step);
        if (!s) throw new Error(`Không thấy hộp "${step}".`);
        if (s.kind !== "try" && s.kind !== "compare") throw new Error(`"${s.title}" không giao được (chỉ 🧪 và ⚖️).`);
        if (s.who === "human") throw new Error(`"${s.title}" do người làm: viết checklist rồi chờ họ bấm "Tôi làm xong".`);
        const busy = Object.entries(read().delegates).find(([, g]) => g.labId === lab.id && g.step === s.id);
        if (busy) throw new Error(`Hộp "${s.title}" đang được chat ${busy[0].slice(0, 8)} làm. Chờ tin nhắn bàn giao.`);
        mkdirSync(join(outDir(lab), "steps", s.id), { recursive: true });
        const handoff = join(outDir(lab), "steps", `${s.id}.md`);
        if (existsSync(handoff)) unlinkSync(handoff);
        const provider = await providerFor(paseo, s.agent);
        const id = await newChat(paseo, lab, `${KINDS[s.kind].icon} ${s.title} · ${lab.name}`, delegatePrompt(lab, s, note), provider);
        update((d) => void (d.delegates[id] = { labId: lab.id, step: s.id, parent: me.id, at: new Date().toISOString() }));
        if (s.kind === "try") edit(lab.id, chatName(me), "", (l) => (((l.steps.find((x) => x.id === s.id) ?? s).status = "doing"), l));
        // Chờ ở nền: xong thì nhắn chat chính kèm bàn giao (chat chính không bị chặn, không bị hết giờ tool).
        void (async () => {
          let head = "";
          let last = "";
          try {
            const res = await paseo.agents.ref(id).waitForFinish(3 * 60 * 60_000);
            last = res.lastMessage ?? "";
            head = res.status === "idle" ? "đã xong" : res.status === "permission" ? "đang CHỜ NGƯỜI DÙNG cấp quyền — nhắc họ mở chat đó" : res.status === "timeout" ? "chưa xong sau 3 giờ" : `lỗi: ${res.error ?? ""}`;
          } catch (e) {
            head = `không theo dõi được (${e instanceof Error ? e.message : String(e)})`;
          }
          const file = existsSync(handoff) ? readFileSync(handoff, "utf8").slice(0, 6000) : "";
          update((d) => void delete d.delegates[id]);
          await notify(paseo, me.id, `📦 Chat ${s.agent} (${id.slice(0, 8)}) làm hộp ${KINDS[s.kind].icon} "${s.title}" (mã ${s.id}) ${head}.\nBÀN GIAO:\n${file || last || "(trống)"}\n\nXem kết quả, ghi bằng kmq_box_result (sửa tiếp cùng cách thì newVersion:true), rồi làm tiếp.`);
        })();
        return text(`Đã giao ${KINDS[s.kind].icon} "${s.title}" cho chat ${s.agent} (${id.slice(0, 8)}). KHÔNG chờ: bạn sẽ nhận tin nhắn "📦 …" kèm bàn giao khi chat đó xong. Giao tiếp các hộp khác nếu cần, rồi báo người dùng đang chạy gì và kết thúc lượt.`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_tree_new",
    title: "Tạo work tree mới",
    description: "Người dùng muốn bắt đầu một work tree / workflow mới (vd \"tạo work tree cho xe tăng\"). Tạo tree trống, gắn vào chat này, trả hướng dẫn làm việc.",
    input: z.object({
      name: z.string().default(""),
      idea: z.string().default(""),
      project: z.string().default("").describe("Gốc project; bỏ trống = thư mục làm việc của chat"),
    }),
    execute: ({ name, idea, project }, { agent }) => {
      try {
        noDelegate(agent.id);
      } catch (e) {
        return fail(e);
      }
      try {
        const lab = blank(name || idea.slice(0, 40), project || ((agent as { cwd?: string | null }).cwd ?? ""));
        update((d) => {
          d.labs.push(lab);
          d.links[agent.id] = lab.id;
        });
        reloadAfterTurn.add(agent.id);
        return text(`Đã tạo work tree "${lab.name}" (mã ${lab.id}) và gắn vào chat này.\n\n${NEXT_TURN}\n\nLÀM THEO HƯỚNG DẪN SAU:\n${kickoffPrompt(lab, idea)}`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
  defineAgentTool({
    name: "kmq_tree_link",
    title: "Gắn chat vào work tree",
    description: "Gắn chat này vào một work tree theo tên hoặc id khi người dùng bảo. Gọi không có labId để xem danh sách.",
    input: z.object({ labId: z.string().optional() }),
    execute: ({ labId }, { agent }) => {
      try {
        noDelegate(agent.id);
      } catch (e) {
        return fail(e);
      }
      try {
        const d = read();
        if (!labId) return text(d.labs.map((l) => `${l.icon} ${l.name} — id ${l.id}`).join("\n") || "Chưa có work tree nào.");
        const lab = pickLab(d, agent.id, labId);
        update((x) => void (x.links[agent.id] = lab.id));
        reloadAfterTurn.add(agent.id);
        return text(`Đã gắn chat vào work tree "${lab.name}".\n\n${NEXT_TURN} Tóm tắt cho người dùng tree này đang ở đâu (gọi lại sau) rồi hỏi làm tiếp gì.\n\n${COMPANION}`);
      } catch (e) {
        return fail(e);
      }
    },
  }),
];

/** Chat chưa gắn tree chỉ cần 2 tool này; đủ bộ chỉ nạp khi chat đã gắn tree (bớt chữ cho mọi chat khác). */
const ENTRY_TOOLS = new Set(["kmq_tree_new", "kmq_tree_link"]);
/** Tên các chat tree vừa mở (newChat), để phiên đầu tiên của chúng có đủ tool. */
const treeChatTitles = new Set<string>();
/** Chat vừa tự gắn tree bằng tool: mở lại phiên khi xong lượt để có đủ tool từ tin nhắn sau. */
const reloadAfterTurn = new Set<string>();
const NEXT_TURN = "Các tool work tree còn lại (kmq_tree_read, kmq_tree_update…) có từ TIN NHẮN SAU của người dùng (KMQ tự mở lại phiên khi xong lượt này, lịch sử giữ nguyên). Lượt này chỉ trò chuyện: hỏi người dùng theo hướng dẫn, không gọi tool tree khác.";

function wantsAllTreeTools(agentId: string, title: string | null): boolean {
  const d = read();
  if (d.links[agentId] && d.labs.some((l) => l.id === d.links[agentId])) return true;
  if (d.delegates[agentId]) return true;
  if (title && treeChatTitles.delete(title)) return true;
  return false;
}

/** Mọi chat có tool tạo/gắn tree; chat đã gắn tree mới có đủ bộ. */
function injectTreeTools({ request }: { request: PluginHookRequests["agent.open.before"] }) {
  if (request.purpose !== "interactive") return;
  const have = new Set(request.tools.map((t) => t.name));
  const full = wantsAllTreeTools(request.agentId, request.title);
  const add = treeTools.filter((t) => !have.has(t.name) && (full || ENTRY_TOOLS.has(t.name)));
  if (!add.length) return;
  return { ...request, tools: [...request.tools, ...add] };
}

// ---------- wiring ----------

export const STALE = "Work tree vừa được chat sửa, đã tải bản mới. Sửa lại thay đổi vừa rồi nếu cần.";

export function contributeLab(server: PluginServerContext): () => void {
  notifications = server.notifications;
  server.handle(labOverviewRpc, () => overview());
  server.handle(labNotifyRpc, ({ on }) =>
    update((d) => {
      if (on) delete d.notify;
      else d.notify = false;
    }),
  );
  server.handle(labSaveRpc, ({ lab }) => {
    if (!lab.name.trim()) throw new Error("Đặt tên cho tree.");
    const ids = new Set(lab.steps.map((s) => s.id));
    const clean: Lab = { ...lab, name: lab.name.trim(), edges: lab.edges.filter((e, i, a) => ids.has(e.from) && ids.has(e.to) && a.findIndex((x) => x.from === e.from && x.to === e.to) === i) };
    return update((d) => {
      const i = d.labs.findIndex((x) => x.id === clean.id);
      if (i < 0) throw new Error("Tree này đã bị xoá.");
      if ((clean.rev ?? 0) < (d.labs[i].rev ?? 0)) throw new Error(STALE);
      const summary = diffText(d.labs[i], clean);
      if (summary) commit(d, clean, "Bạn", summary);
    });
  });
  server.handle(labMoveRpc, ({ labId, project }) =>
    update((d) => {
      const l = d.labs.find((x) => x.id === labId);
      if (!l) throw new Error("Tree này đã bị xoá.");
      if (l.project !== project) dropTreeFile(l);
      l.project = project;
    }),
  );
  server.handle(labSetProjectRpc, ({ projectRoot, labIds }) => {
    const want = new Set(labIds);
    return update((d) => {
      for (const l of d.labs) {
        if (want.has(l.id)) {
          if (l.project !== projectRoot) dropTreeFile(l);
          l.project = projectRoot;
        } else if (l.project === projectRoot) {
          dropTreeFile(l);
          l.project = "";
        }
      }
    });
  });
  server.handle(labDeleteRpc, ({ id }) =>
    update((d) => {
      dropTreeFile(d.labs.find((l) => l.id === id));
      d.labs = d.labs.filter((l) => l.id !== id);
      d.runs = d.runs.filter((r) => r.labId !== id);
      for (const [a, l] of Object.entries(d.links)) if (l === id) delete d.links[a];
    }),
  );
  server.handle(labBusyRpc, async ({ agentIds: ids }, { paseo }) => {
    const busy: Record<string, boolean> = {};
    await Promise.all(
      ids.slice(0, 12).map(async (id) => {
        try {
          const r = (await paseo.agents.ref(id).refresh()) as unknown as { agent?: { status?: string }; status?: string } | null;
          const st = r?.agent?.status ?? r?.status;
          busy[id] = st === "running" || st === "initializing";
        } catch {
          busy[id] = false;
        }
      }),
    );
    return { busy };
  });
  server.handle(labStartRpc, async ({ agentId, idea, cwd, labId }, { paseo }) => {
    // Có sẵn tree (từ tab Work tree): mở chat mới gắn vào tree đó.
    const have = labId ? read().labs.find((l) => l.id === labId) : undefined;
    if (labId && !have) throw new Error("Không thấy work tree.");
    if (agentId) {
      const ref = paseo.agents.ref(agentId);
      let snap: { title?: string | null; cwd?: string | null } | null = null;
      try {
        // refresh() trả { agent, project }: thông tin chat nằm trong .agent (trước đây đọc nhầm nên tree mất thư mục của chat).
        const r = (await ref.refresh()) as unknown as { agent?: { title?: string | null; cwd?: string | null } } | null;
        snap = r?.agent ?? null;
      } catch {
        // Không đọc được chat: vẫn tạo tree.
      }
      const title = snap?.title?.trim() && !/^(new chat|chat mới|hello)$/i.test(snap.title.trim()) ? snap.title.trim() : "";
      const lab = have ?? blank(title || idea.trim().slice(0, 40), snap?.cwd ?? cwd);
      update((d) => {
        if (!have) d.labs.push(lab);
        relink(d, agentId, lab.id);
      });
      // Chat mở trước khi gắn tree chỉ có 2 tool: mở lại phiên (giữ lịch sử) để có đủ bộ.
      await reloadIfIdle(paseo, agentId);
      await ref.send(have ? `Chat này giờ gắn với work tree "${lab.name}". Gọi kmq_tree_read rồi làm tiếp chặng đang mở.` : kickoffPrompt(lab, idea));
      return { id: lab.id, agentId, overview: overview() };
    }
    const lab = have ?? blank(idea.trim().slice(0, 40), cwd);
    if (!have) update((d) => void d.labs.push(lab));
    const id = await newChat(paseo, lab, `🌱 ${lab.name}`, have ? `Chat này là work tree "${lab.name}" (mã ${lab.id}). Gọi kmq_tree_read, tóm tắt chặng đang mở cho người dùng rồi hỏi làm tiếp gì.\n\n${COMPANION}` : kickoffPrompt(lab, idea));
    return { id: lab.id, agentId: id, overview: update((d) => void (d.links[id] = lab.id)) };
  });
  server.handle(labHumanDoneRpc, async ({ labId, stepId, note }, { paseo }) => {
    const d = read();
    const lab = d.labs.find((l) => l.id === labId);
    const s = lab?.steps.find((x) => x.id === stepId);
    if (!lab || !s) throw new Error("Không thấy hộp.");
    const chat = mainChat(d, labId);
    if (!chat) throw new Error("Tree chưa gắn chat nào. Mở chat của tree rồi nhắn trong đó.");
    await notify(paseo, chat, `✅ Tôi đã làm xong hộp "${s.title}" (mã ${s.id}).${note.trim() ? `\nGhi chú: ${note.trim()}` : ""}\nKiểm kết quả, ghi bằng kmq_box_result rồi làm tiếp.`);
    return { ok: true };
  });
  server.handle(labVoteRpc, async ({ labId, stepId, pick, why }, { paseo }) => {
    let msg = "";
    const ov = update((d) => {
      const lab = d.labs.find((l) => l.id === labId);
      const s = lab?.steps.find((x) => x.id === stepId);
      if (!lab || !s || s.kind !== "compare") throw new Error("Không thấy hộp ⚖️.");
      const next = structuredClone(lab);
      const t = next.steps.find((x) => x.id === stepId)!;
      t.pick = pick;
      t.pickBy = pick ? "Bạn (trên bảng)" : "";
      if (pick) t.at = new Date().toISOString();
      const chosen = pick === "a" ? `A — ${verName(lab, s.a, s.av, 60)}` : pick === "b" ? `B — ${verName(lab, s.b, s.bv, 60)}` : pick === "tie" ? "ngang nhau" : "";
      commit(d, next, "Bạn", pick ? `⚖️ chọn ${chosen}` : "⚖️ bỏ chọn");
      msg = pick ? `⚖️ Tôi chọn ${chosen} ở hộp so "${s.title}" (mã ${s.id}).${why.trim() ? ` Lý do: ${why.trim()}` : ""}\nCập nhật 🔒 theo bản thắng (đề xuất chốt) hoặc nói tôi biết nếu cần thử thêm.${why.trim() ? ` Nếu lý do của tôi là một yêu cầu mới chưa có trong "đạt khi" thì đề xuất thêm dòng "🆕 …" vào 🎯 (sẽ chờ tôi duyệt).` : ""}` : "";
    });
    const chat = mainChat(read(), labId);
    if (msg && chat) await notify(paseo, chat, msg);
    return ov;
  });
  server.handle(labApproveRpc, async ({ labId, stepId, ok, why }, { paseo }) => {
    let msg = "";
    const ov = update((d) => {
      const lab = d.labs.find((l) => l.id === labId);
      const s = lab?.steps.find((x) => x.id === stepId);
      if (!lab || !s?.pend) throw new Error("Không có đề xuất nào đang chờ ở hộp này.");
      const lines = pendLines(s).map((l) => `${l.field}: ${l.to.replace(/\n/g, " / ").slice(0, 200)}`).join("; ");
      const next = structuredClone(lab);
      const t = next.steps.find((x) => x.id === stepId)!;
      if (ok) applyPend(t);
      else t.pend = null;
      commit(d, next, "Bạn", `${ok ? "✅ duyệt" : "✗ không duyệt"} đề xuất đổi tiêu chí "${s.title.slice(0, 40)}"`);
      msg = ok
        ? `✅ Tôi ĐỒNG Ý đổi tiêu chí ở ${KINDS[s.kind].icon} "${s.title}" (mã ${s.id}): ${lines}. Đã áp. Làm tiếp.`
        : `✗ Tôi KHÔNG đồng ý đổi tiêu chí ở ${KINDS[s.kind].icon} "${s.title}" (mã ${s.id}).${why.trim() ? ` Lý do: ${why.trim()}.` : ""} Giữ tiêu chí cũ: sửa bản làm cho đạt, hoặc đề xuất cách khác / ⛔.`;
    });
    const chat = mainChat(read(), labId);
    if (chat) await notify(paseo, chat, msg);
    return ov;
  });
  server.handle(labLockRpc, async ({ labId, stepId, lock }, { paseo }) => {
    let msg = "";
    const ov = update((d) => {
      const lab = d.labs.find((l) => l.id === labId);
      const s = lab?.steps.find((x) => x.id === stepId);
      if (!lab || !s || s.kind !== "lock") throw new Error("Không thấy hộp 🔒.");
      const next = structuredClone(lab);
      const t = next.steps.find((x) => x.id === stepId)!;
      t.state = lock ? "locked" : "proposed";
      if (lock) t.at = new Date().toISOString();
      const g = goalOf(lab, s.id);
      const tidy = lock ? tidyStage(next, t.id) : [];
      commit(d, next, "Bạn", `${lock ? "🔒 chốt" : "🔓 mở khoá"} "${s.title.slice(0, 40)}"${tidy.length ? ` · gọn: ${tidy.join(", ")}` : ""}`);
      msg = lock
        ? `🔒 Tôi đã CHỐT "${s.title}"${g ? ` — xong mục tiêu "${g.title}"` : ""}. Ghi bài học nếu có, rồi hỏi tôi mục tiêu tiếp theo (gợi ý 2-3 lựa chọn).${isReady(next) ? " Mọi mục tiêu đã chốt: tree ngon — lần sau chat mới bấm Work tree → Đi theo để làm asset mới." : ""}`
        : `🔓 Tôi đã MỞ KHOÁ "${s.title}" để sửa lại chặng${g ? ` "${g.title}"` : ""}. Hỏi tôi muốn đổi gì.`;
    });
    const chat = mainChat(read(), labId);
    if (chat) await notify(paseo, chat, msg);
    return ov;
  });
  /** Bắt đầu một lượt đi theo tree: chat có sẵn (agentId) hoặc chat mới. */
  const follow = async (paseo: PaseoApi, labId: string, agentId: string, input: string) => {
    const lab = read().labs.find((l) => l.id === labId);
    if (!lab) throw new Error("Không thấy work tree.");
    const goals = lockedGoals(lab);
    if (!goals.length) throw new Error("Tree chưa có chặng nào 🔒 chốt: không có gì để đi theo. Gắn chat để làm tiếp tree.");
    const run: LabRun = { id: randomUUID().slice(0, 8), labId, agentId, at: new Date().toISOString(), label: `▶ ${lab.name}`, input, state: "doing", stages: goals.map((g) => ({ goal: g.id, status: "", file: "", image: "", note: "", at: "" })) };
    let id = agentId;
    if (!id) id = await newChat(paseo, lab, `▶ ${lab.name}`, followPrompt(lab, run));
    run.agentId = id;
    const ov = update((d) => {
      for (const r of d.runs) if (r.agentId === id && r.state === "doing") r.state = "stopped";
      d.runs.push(run);
      d.runs = d.runs.slice(-300);
      relink(d, id, labId);
    });
    if (agentId) {
      const ref = paseo.agents.ref(agentId);
      try {
        const snap = ((await ref.refresh()) as unknown as { agent?: { status?: string } } | null)?.agent ?? null;
        // Chat mở trước khi plugin nạp tool: mở lại phiên (giữ lịch sử) để có tool work tree.
        if (snap?.status && snap.status !== "running" && snap.status !== "initializing") await ref.reload();
      } catch (e) {
        console.error("kmq: mở lại chat", e);
      }
      await notify(paseo, agentId, followPrompt(lab, run));
    }
    return { runId: run.id, agentId: id, overview: ov };
  };
  server.handle(labFollowRpc, async ({ agentId, labId, input }, { paseo }) => {
    const r = await follow(paseo, labId, agentId, input);
    return { runId: r.runId, overview: r.overview };
  });
  server.handle(labRunRpc, async ({ labId, input }, { paseo }) => {
    const r = await follow(paseo, labId, "", input);
    return { agentId: r.agentId, overview: r.overview };
  });
  server.handle(labCloneRpc, ({ labId, name }) => {
    const src = read().labs.find((l) => l.id === labId);
    if (!src) throw new Error("Không thấy work tree.");
    const lab: Lab = { ...structuredClone(src), id: randomUUID().slice(0, 8), name: name.trim() || `${src.name} (bản sao)`, rev: 1 };
    lab.rules = lab.rules.filter((r) => r.status !== "retired");
    return { id: lab.id, overview: update((d) => void d.labs.push(lab)) };
  });
  // Bạn bấm chạy thử trên bảng: không tính vào số lần của chat nào.
  server.handle(labGateRpc, async ({ labId, stepId, file }) => ({ result: await runLabGate(labId, stepId, file, "Bạn", true), overview: overview() }));
  server.handle(labRevsRpc, () => ({ revs: Object.fromEntries(read().labs.map((l) => [l.id, l.rev ?? 0])) }));
  server.handle(labLinkedRpc, ({ agentId }) => {
    const d = read();
    const id = d.links[agentId];
    const r = d.runs.filter((x) => x.agentId === agentId && x.labId === id && x.state !== "stopped").at(-1);
    return { labId: id && d.labs.some((l) => l.id === id) ? id : null, runId: r?.id ?? null };
  });
  server.handle(labLinkRpc, async ({ agentId, labId }, { paseo }) => {
    update((d) => {
      for (const r of d.runs) if (r.agentId === agentId && r.state === "doing" && r.labId !== labId) r.state = "stopped";
      if (labId) relink(d, agentId, labId);
      else delete d.links[agentId];
    });
    // Chat đang rảnh thì mở lại phiên để có tool work tree (giữ nguyên lịch sử chat).
    try {
      const ref = paseo.agents.ref(agentId);
      const snap = ((await ref.refresh()) as unknown as { agent?: { status?: string } } | null)?.agent ?? null;
      if (snap?.status && snap.status !== "running" && snap.status !== "initializing") void ref.reload().catch((e: unknown) => console.error("kmq: reload chat", e));
    } catch (e) {
      console.error("kmq: không mở lại được chat sau khi gắn tree", e);
    }
    return { labId };
  });
  server.handle(labRevertRpc, ({ labId, rev }) => {
    const h = readHist(labId).find((x) => x.rev === rev);
    if (!h) throw new Error("Không còn bản để hoàn tác.");
    return update((d) => {
      const cur = d.labs.find((l) => l.id === labId);
      if (!cur) throw new Error("Tree này đã bị xoá.");
      commit(d, { ...h.before, project: cur.project }, "Bạn (hoàn tác)", `về bản trước "${h.summary.slice(0, 60)}"`);
    });
  });
  server.handle(labRevealRpc, ({ path }) => {
    const win = process.platform === "win32";
    let p = win ? path.trim().replace(/\//g, "\\") : path.trim();
    if (!p) throw new Error("Chưa có đường dẫn.");
    if (!existsSync(p)) {
      const up = dirname(p);
      if (!existsSync(up)) throw new Error(`Không thấy ${path}`);
      p = up;
    }
    let dir = false;
    try {
      dir = statSync(p).isDirectory();
    } catch {
      throw new Error(`Không đọc được ${path}`);
    }
    const [cmd, args] = win ? ["explorer.exe", dir ? [p] : [`/select,${p}`]] : process.platform === "darwin" ? ["open", dir ? [p] : ["-R", p]] : ["xdg-open", [dir ? p : dirname(p)]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return { ok: true };
  });
  const stopTools = server.addHook("agent.open.before", async (p) => injectTreeTools(p));
  const stopTurn = server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    if (!reloadAfterTurn.delete(agent.id)) return;
    // Lượt vừa xong: mở lại luôn (như nối lại MCP), không chờ trạng thái chuyển sang rảnh.
    await paseo.agents.ref(agent.id).reload().catch((e: unknown) => console.error("kmq: mở lại chat sau khi gắn tree", e));
  });
  return () => {
    notifications = null;
    stopTools();
    stopTurn();
  };
}

