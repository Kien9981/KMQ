// Thử nghiệm: cây workflow để tìm cách làm khả thi trước khi xây kiến trúc.
// Mỗi lá của cây là một workflow. Chạy song song nhiều lá, mỗi lá một chat; agent ghi kết quả từng
// bước thành dòng JSON, KMQ gom lại tô màu cây (bản đồ điểm yếu). Nhánh gần đạt → kiến trúc.
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  AGENTS,
  DEFAULT_TOOLS,
  labCreateRpc,
  labDeleteRpc,
  labOverviewRpc,
  labPreviewRpc,
  labPromoteRpc,
  labRevealRpc,
  labRunRpc,
  labSaveRpc,
  labScoreRpc,
  leavesOf,
  outputsOf,
  pathTo,
  type Lab,
  type LabOverview,
  type LabRun,
  type LabStep,
  type StepHeat,
  type StepResult,
} from "../../shared/lab";
import type { Architecture, Node } from "../../shared/architecture";
import { addArchitecture } from "../architecture";
import { kmqHome, readJson, writeJson } from "../paseo";
import { removeSkills, skillTaken, writeSkill } from "../skillExport";

type PaseoApi = PluginHandlerContext["paseo"];

interface StoreFile {
  version: 1;
  labs: Lab[];
  runs: LabRun[];
}

const storePath = join(kmqHome, "lab.json");
const runsDir = join(kmqHome, "lab-runs");
const DEFAULT_DIR = join(kmqHome, "lab-work");
const PROVIDERS = ["claude-api/claude-opus", "claude-api/claude-sonnet", "claude/claude-opus-5-5"];

// ---------- store ----------

const AGENT_IDS: string[] = AGENTS.map((a) => a.id);

/** Dữ liệu cũ (làn công cụ, chưa có hộp đầu ra) → mẫu mới: agent + công cụ, đầu ra cuối mỗi nhánh. */
function migrate(d: StoreFile): boolean {
  let changed = false;
  for (const lab of d.labs as (Lab & { lanes?: string[] })[]) {
    if (!Array.isArray(lab.tools)) {
      lab.tools = [...new Set([...DEFAULT_TOOLS, ...(lab.lanes ?? []).filter((l) => !AGENT_IDS.includes(l) && l !== "AI tự chọn" && l !== "Painter")])];
      changed = true;
    }
    delete lab.lanes;
    for (const s of lab.steps as (LabStep & { lane?: string })[]) {
      if (s.kind) continue;
      const lane = s.lane ?? "";
      s.kind = "step";
      s.agent = AGENT_IDS.includes(lane) ? lane : "Claude";
      s.tools = !lane || AGENT_IDS.includes(lane) || lane === "AI tự chọn" ? [] : [lane === "Painter" ? "Substance Painter" : lane];
      if (lane === "AI tự chọn") s.mode = "free";
      delete s.lane;
      changed = true;
    }
    if (lab.steps.length && !outputsOf(lab.steps).length) {
      for (const leaf of leavesOf(lab.steps)) {
        const out: LabStep = { id: randomUUID().slice(0, 8), parent: leaf.id, kind: "output", title: `Kết quả: ${leaf.title}`, agent: "Claude", tools: [], mode: "fixed", how: "", retries: 0, review: false };
        lab.steps.push(out);
        for (const r of d.runs) if (r.labId === lab.id && r.leaf === leaf.id) r.leaf = out.id;
      }
      changed = true;
    }
  }
  return changed;
}

function read(): StoreFile {
  const raw = readJson<Partial<StoreFile>>(storePath, {});
  const d: StoreFile = { version: 1, labs: Array.isArray(raw.labs) ? raw.labs : [], runs: Array.isArray(raw.runs) ? raw.runs : [] };
  if (migrate(d)) writeJson(storePath, d);
  return d;
}

const logOf = (runId: string) => join(runsDir, `${runId}.jsonl`);

function results(runId: string): StepResult[] {
  let text = "";
  try {
    text = readFileSync(logOf(runId), "utf8");
  } catch {
    return [];
  }
  const out: StepResult[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (typeof r.step !== "string") continue;
      const status = ["ok", "retry", "fail", "skip"].includes(r.status) ? r.status : "fail";
      out.push({
        run: runId,
        step: r.step,
        status,
        attempts: Number(r.attempts) || 1,
        score: typeof r.score === "number" ? r.score : null,
        note: String(r.note ?? ""),
        image: typeof r.image === "string" && r.image ? r.image : null,
        at: String(r.at ?? ""),
      });
    } catch {
      // Dòng hỏng: bỏ qua.
    }
  }
  return out;
}

function overview(d = read()): LabOverview {
  const res: LabOverview["results"] = {};
  const heat: LabOverview["heat"] = {};
  for (const r of d.runs) {
    const rs = results(r.id);
    res[r.id] = rs;
    // Một bước có thể ghi nhiều dòng (mỗi lần thử); lấy dòng cuối làm kết quả của lượt này.
    const last = new Map<string, StepResult>();
    for (const x of rs) last.set(x.step, x);
    for (const x of last.values()) {
      if (x.status === "skip") continue;
      const h = ((heat[r.labId] ??= {})[x.step] ??= { ok: 0, retry: 0, fail: 0, attempts: 0, score: null, last: null } as StepHeat);
      h[x.status]++;
      h.attempts += x.attempts;
      if (x.score != null) {
        const n = h.ok + h.retry + h.fail;
        h.score = h.score == null ? x.score : Math.round(((h.score * (n - 1) + x.score) / n) * 10) / 10;
      }
      if (!h.last || x.at >= h.last.at) h.last = x;
    }
  }
  return { labs: d.labs, runs: [...d.runs].reverse(), heat, results: res, providers: PROVIDERS };
}

function update(fn: (d: StoreFile) => void): LabOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  return overview(d);
}

// ---------- prompt ----------

const who = (s: LabStep) => `${s.agent}${s.tools.length ? " + " + s.tools.join(", ") : ""}`;

function stepText(s: LabStep, n: number, log: string, reused: boolean): string {
  if (s.kind === "output")
    return `[${n}] ĐẦU RA: ${s.title}   — mã bước: ${s.id}
   ${s.how ? `Cần giao: ${s.how}.` : "Gom kết quả cuối của nhánh."} Đặt file vào thư mục kết quả, kèm ảnh so sánh cạnh concept.
   Xong, nối 1 dòng vào ${log}: {"step":"${s.id}","status":"ok|fail","attempts":1,"score":<1-10>,"note":"<đạt/chưa đạt vì sao>","image":"<ảnh so sánh>","at":"<ISO time>"}`;
  const lines = [`[${n}] (${who(s)}) ${s.title}   — mã bước: ${s.id}`];
  if (reused) {
    lines.push("   ĐÃ CÓ SẴN từ lượt trước (xem thư mục dùng lại ở trên). Không làm lại, chỉ mở file kết quả để dùng tiếp.");
    return lines.join("\n");
  }
  if (s.agent === "Bạn")
    lines.push(`   NGƯỜI DÙNG TỰ LÀM: ${s.how || s.title}${s.tools.length ? ` (trong ${s.tools.join(", ")})` : ""}. Nói rõ cần họ làm gì, đưa file nào, rồi DỪNG chờ họ báo xong. Không làm thay.`);
  else if (s.mode === "free")
    lines.push(`   TỰ DO: mục tiêu "${s.how || s.title}". ${s.agent} tự chọn cách và công cụ hợp nhất trong số đang có (MCP, skill, app)${s.tools.length ? `, gợi ý: ${s.tools.join(", ")}` : ""}. Ghi rõ đã chọn gì và vì sao vào note.`);
  else
    lines.push(`   CỐ ĐỊNH: ${s.how || s.title}. ${s.agent === "Codex" ? "Giao cho Codex làm (provider codex trong Paseo hoặc codex CLI), bạn kiểm kết quả. " : ""}${s.tools.length ? `Dùng ${s.tools.join(", ")}; không tự đổi công cụ. ` : ""}Không làm được thì ghi fail và nói lý do.`);
  if (s.retries > 0) lines.push(`   Tự kiểm kết quả, chưa ổn thì sửa, tối đa ${s.retries} lần.`);
  if (s.review) lines.push("   Xong bước này thì DỪNG, gửi ảnh + tóm tắt cho người dùng, chờ họ trả lời rồi mới đi tiếp.");
  lines.push(`   Xong bước, nối 1 dòng vào ${log}: {"step":"${s.id}","status":"ok|retry|fail","attempts":<số lần làm>,"score":<1-10 hoặc null>,"note":"<ngắn: làm gì, lỗi gì>","image":"<ảnh kết quả bước hoặc null>","at":"<ISO time>"}`);
  return lines.join("\n");
}

function compile(lab: Lab, leaf: string, run: { id: string; dir: string; input: string; from: string | null; reuseDir: string | null }): string {
  const path = pathTo(lab.steps, leaf);
  if (!path.length) throw new Error("Không thấy nhánh.");
  const log = logOf(run.id);
  const fromIdx = run.from ? path.findIndex((s) => s.id === run.from) : -1;
  const steps = path.map((s, i) => stepText(s, i + 1, log, fromIdx > 0 && i < fromIdx)).join("\n\n");
  return `Bạn chạy THỬ NGHIỆM một workflow của KMQ: "${lab.icon} ${lab.name}", nhánh "${path[path.length - 1].title}".
Mục đích là xem workflow này có KHẢ THI không, chứ không phải cố cho qua. Làm trung thực: bước nào không đạt thì ghi đúng fail, nói lý do, đừng tự hạ tiêu chí.

Mục tiêu chung: ${lab.goal || "(chưa ghi)"}
Ảnh concept: ${run.input || lab.input || "CHƯA CÓ. Làm từ ý tưởng trong mục tiêu (bước tạo concept trong cây, nếu có)."}
Thư mục kết quả của lượt này: ${run.dir}  (ảnh kết quả từng bước lưu ở ${join(run.dir, "steps")}/<mã bước>.png)
${run.reuseDir ? `Dùng lại kết quả lượt trước ở: ${run.reuseDir}\n` : ""}
Trạng thái mỗi bước: ok = đạt ngay, retry = đạt sau khi sửa, fail = không đạt. Điểm 1-10 là độ khớp concept của kết quả bước (null nếu bước không có hình). Có Codex (provider codex trong Paseo hoặc codex CLI) thì nhờ Codex chấm thêm và ghi cả hai điểm vào note, lấy điểm thấp hơn.

Các bước:
${steps}

Nguyên tắc:
- Một bước fail mà không sửa được trong số lần cho phép thì DỪNG cả workflow, báo người dùng.
- Không tốn credit dịch vụ ngoài (Tripo…) quá 1 lần mỗi bước nếu chưa hỏi người dùng.
- Trước khi tải hay cài phần mềm thì hỏi.
- Trả lời tiếng Việt, ngắn; câu hỏi nào cũng đánh số lựa chọn.
- Cuối cùng: ảnh kết quả cuối đặt cạnh concept (lưu ${join(run.dir, "final.png")}), điểm tổng 1-10, bước yếu nhất và vì sao, công cụ nào nên thay.`;
}

// ---------- run ----------

async function run(paseo: PaseoApi, input: { labId: string; leaves: string[]; input: string; provider: string; from: string | null; reuse: string | null }) {
  const d = read();
  const lab = d.labs.find((l) => l.id === input.labId);
  if (!lab) throw new Error("Không thấy thử nghiệm.");
  if (!input.leaves.length) throw new Error("Chọn ít nhất một nhánh.");
  const reuse = input.reuse ? d.runs.find((r) => r.id === input.reuse) : undefined;
  mkdirSync(runsDir, { recursive: true });
  const made: LabRun[] = [];
  for (const leaf of input.leaves) {
    const tail = pathTo(lab.steps, leaf).at(-1);
    if (!tail) continue;
    const id = randomUUID().slice(0, 8);
    const dir = join(lab.dir || DEFAULT_DIR, id);
    mkdirSync(join(dir, "steps"), { recursive: true });
    writeFileSync(logOf(id), "", "utf8");
    const prompt = compile(lab, leaf, { id, dir, input: input.input, from: input.from, reuseDir: reuse?.dir ?? null });
    const agent = await paseo.agents.create({
      cwd: lab.dir || DEFAULT_DIR,
      title: `Thử: ${lab.name} · ${tail.title}`.slice(0, 80),
      config: { provider: input.provider.includes("/") ? input.provider : PROVIDERS[0] },
      prompt,
    });
    made.push({
      id,
      labId: lab.id,
      leaf,
      agentId: agent.id,
      at: new Date().toISOString(),
      input: input.input || lab.input,
      from: input.from,
      reuse: reuse?.id ?? null,
      score: null,
      comment: "",
      dir,
      label: tail.title,
    });
  }
  const ov = update((x) => {
    x.runs.push(...made);
    x.runs = x.runs.slice(-300);
  });
  return { agentIds: made.map((m) => m.agentId), overview: ov };
}

// ---------- skill ----------

/** Thử nghiệm bật "gọi như skill": SKILL.md liệt kê mọi nhánh, người dùng chọn nhánh khi gọi. */
function syncLabSkill(lab: Lab): void {
  const owner = `lab:${lab.id}`;
  const name = lab.skill.trim();
  if (!name || !lab.steps.length) {
    removeSkills(owner);
    return;
  }
  removeSkills(owner, name);
  const branches = leavesOf(lab.steps)
    .map((leaf, i) => {
      const path = pathTo(lab.steps, leaf.id);
      return `### Nhánh ${i + 1}: ${leaf.title}\n${path.map((s, k) => `${k + 1}. (${s.kind === "output" ? "đầu ra" : who(s)}${s.mode === "free" ? ", tự do" : ""}) ${s.title}${s.how ? ` — ${s.how}` : ""}${s.retries ? ` [tự sửa ≤${s.retries}]` : ""}${s.review ? " [DỪNG cho người duyệt]" : ""}`).join("\n")}`;
    })
    .join("\n\n");
  writeSkill(
    owner,
    name,
    `Workflow thử nghiệm KMQ "${lab.name}" (${leavesOf(lab.steps).length} nhánh). Dùng khi người dùng gọi /${name} hoặc muốn làm asset theo workflow "${lab.name}".`,
    `# ${lab.icon} ${lab.name}

Workflow thử nghiệm từ KMQ (Paseo). Mục tiêu: ${lab.goal || "(chưa ghi)"}
Ảnh concept: ${lab.input || "chưa có, làm từ ý tưởng"}

Khi được gọi: nếu người dùng chưa nói nhánh nào thì liệt kê các nhánh dưới đây (đánh số) và hỏi. Sau đó làm đúng các bước của nhánh đó theo thứ tự.
- Bước "tự do": tự chọn cách/công cụ hợp nhất, ghi lại đã chọn gì.
- Bước "cố định": làm đúng cách ghi, không đổi công cụ.
- Làm trung thực: bước không đạt thì nói rõ, không tự hạ tiêu chí.
- Mỗi bước xong, nối một dòng JSON vào ${join(runsDir, "skill-" + lab.id + ".jsonl")}: {"step":"<tên bước>","status":"ok|retry|fail","attempts":n,"score":<1-10|null>,"note":"...","image":null,"at":"<ISO>"}
- Cuối cùng báo kết quả cạnh concept, bước yếu nhất.

${branches}`,
  );
}

// ---------- promote ----------

function promote(labId: string, leaf: string, name: string): string {
  const lab = read().labs.find((l) => l.id === labId);
  if (!lab) throw new Error("Không thấy thử nghiệm.");
  const path = pathTo(lab.steps, leaf);
  if (!path.length) throw new Error("Không thấy nhánh.");
  const nid = () => randomUUID().slice(0, 8);
  const row = (agent: string) => Math.max(0, AGENT_IDS.indexOf(agent)) * 80 + 20;
  const nodes: Node[] = [{ id: nid(), type: "input.concept", label: "Concept", x: 20, y: row("Bạn"), config: { note: lab.input } }];
  const edges: Architecture["edges"] = [];
  let x = 20;
  let prev = nodes[0];
  const push = (n: Node) => {
    nodes.push(n);
    edges.push({ from: prev.id, to: n.id });
    prev = n;
  };
  for (const s of path.filter((p) => p.kind === "step")) {
    x += 175;
    push({
      id: nid(),
      type: "agent.custom",
      label: s.title.slice(0, 40),
      x,
      y: row(s.agent),
      config: { note: `${who(s)}. ${s.mode === "free" ? "Tự chọn cách. Mục tiêu: " : ""}${s.how || s.title}${s.retries ? ` (tự sửa tối đa ${s.retries} lần)` : ""}` },
    });
    if (s.review) {
      x += 175;
      push({ id: nid(), type: "human.review", label: `Duyệt: ${s.title}`.slice(0, 40), x, y: row("Bạn"), config: { what: s.title } });
    }
  }
  x += 175;
  push({ id: nid(), type: "output.asset", label: (path.at(-1)?.kind === "output" ? path.at(-1)!.title : "Asset hoàn thành").slice(0, 40), x, y: row("Bạn"), config: { dir: lab.dir } });
  return addArchitecture({ name: name.trim() || `${lab.name} · ${path.at(-1)!.title}`, icon: "🏛️", nodes, edges });
}

// ---------- templates ----------

function blank(name: string): Lab {
  return { id: randomUUID().slice(0, 8), name, icon: "🧪", goal: "", input: "", dir: "", tools: [...DEFAULT_TOOLS], steps: [], skill: "" };
}

/** Mẫu trống: bước concept (có ảnh thì dùng, chưa có thì vẽ từ ý tưởng) → một hộp đầu ra. */
function starter(name: string): Lab {
  const lab = blank(name);
  const c = randomUUID().slice(0, 8);
  lab.steps = [
    { id: c, parent: null, kind: "step", title: "Concept", agent: "Codex", tools: [], mode: "free", how: "Có ảnh concept thì dùng; chưa có thì vẽ concept từ mục tiêu", retries: 1, review: true },
    { id: randomUUID().slice(0, 8), parent: c, kind: "output", title: "Kết quả A", agent: "Claude", tools: [], mode: "fixed", how: "", retries: 0, review: false },
  ];
  return lab;
}

/** Cây 3 option xe02 đã chạy, kèm kết quả thật để bản đồ điểm yếu có số liệu ngay. */
function xe02(name: string): { lab: Lab; runs: LabRun[]; logs: Record<string, object[]> } {
  const lab = blank(name || "Xe pháo xe02");
  lab.icon = "🚚";
  lab.goal = "Prop midpoly vẽ tay stylized khớp concept (khối, chi tiết, chất sơn mờ), bánh và nòng pháo tách riêng, pivot đúng, chạy được trong Unity.";
  lab.input = "E:/AI_nghiencuu/KMQ_KienTruc/concept/xe02_hop_scifi.png";
  lab.dir = "E:/AI_nghiencuu/KMQ_KienTruc/lab";
  const S = (id: string, parent: string | null, lane: string, title: string, how: string, retries = 0, review = false): LabStep => ({
    id, parent, kind: "step", title, how, mode: "fixed", retries, review,
    agent: AGENT_IDS.includes(lane) ? lane : "Claude",
    tools: AGENT_IDS.includes(lane) ? [] : [lane === "Painter" ? "Substance Painter" : lane],
  });
  const O = (id: string, parent: string, title: string): LabStep => ({ id, parent, kind: "output", title, how: "", agent: "Claude", tools: [], mode: "fixed", retries: 0, review: false });
  lab.steps = [
    S("split", null, "Claude", "Tách bộ phận", "Liệt kê bộ phận, đối xứng, bộ phận chuyển động", 0, true),
    S("o1_mesh", "split", "Blender", "Dựng tay bằng script", "Script Blender ghép khối theo concept", 2),
    S("o1_uv", "o1_mesh", "Blender", "UV", "Unwrap trong Blender, lint midpoly_handpaint", 2),
    S("o1_bake", "o1_uv", "Painter", "Bake", "Bake normal/AO/curvature trong Painter"),
    S("o1_paint", "o1_bake", "Painter", "Tô màu bằng script", "Màu phẳng theo ID + AO/curvature (Painter 8.1 không có API layer)", 2),
    S("o1_unity", "o1_paint", "Unity", "Đưa vào Unity", "Import, material, Game View", 2, true),
    S("o2_tripo", "split", "Tripo", "Tripo từ 1 ảnh concept", "Đưa thẳng concept lên Tripo làm bản high"),
    S("o2_low", "o2_tripo", "Blender", "Dựng low theo khối Tripo", "Dựng lại low, tách bánh/pháo", 2),
    S("o2_bake", "o2_low", "Painter", "Bake high→low", "Bake trong Painter"),
    S("o2_paint", "o2_bake", "Painter", "Tô màu bằng script", "Màu ID + độ sâu từ bake high", 2),
    S("o3_views", "split", "Codex", "Render 4 góc cho Tripo", "Skill renanhfortripo: trước/sau/trái/phải đồng nhất", 1),
    S("o3_tripo", "o3_views", "Tripo", "Tripo multiview Smart Mesh", "Gắn 4 ảnh, chế độ Smart Mesh, 1 lần tạo"),
    S("o3_fix", "o3_tripo", "Blender", "Sửa lưới game-ready", "Skill game-ready-mesh: tách bánh/pháo, pivot", 2),
    S("o3_uv", "o3_fix", "Blender", "UV tối ưu", "Seam hợp lý, TD đều, không UV (0,0)", 2),
    S("o3_bake", "o3_uv", "Painter", "Bake", "Bake trong Painter"),
    S("o3_paint", "o3_bake", "Blender", "Chiếu 4 ảnh lên UV", "Chiếu ảnh view lên UV mới + AO/curvature", 2, true),
    O("out1", "o1_unity", "Option 1"),
    O("out2", "o2_paint", "Option 2"),
    O("out3", "o3_paint", "Option 3"),
  ];
  const at = new Date().toISOString();
  const R = (step: string, status: string, attempts: number, score: number | null, note: string, image: string | null = null) => ({ step, status, attempts, score, note, image, at });
  const base = "E:/AI_nghiencuu/KMQ_KienTruc";
  const runs: LabRun[] = [
    { id: randomUUID().slice(0, 8), labId: lab.id, leaf: "out1", agentId: "7d04db4b-300e-4c38-9adf-1a064e749342", at, input: lab.input, from: null, reuse: null, score: null, comment: "Option 1: mép cứng, thiếu chi tiết, texture phẳng", dir: `${base}/output/xe02_hop_scifi`, label: "Option 1" },
    { id: randomUUID().slice(0, 8), labId: lab.id, leaf: "out2", agentId: "3e473866-d50f-4c02-b0e7-e605b2b1362c", at, input: lab.input, from: null, reuse: null, score: null, comment: "Option 2: nhiều chi tiết hơn nhưng texture loang, bánh sai chỗ", dir: `${base}/work_opt2`, label: "Option 2" },
    { id: randomUUID().slice(0, 8), labId: lab.id, leaf: "out3", agentId: "9d120867-e299-497b-82a3-bf7dcf534427", at, input: lab.input, from: null, reuse: null, score: null, comment: "Option 3: đúng bố cục nhất, bề mặt bóng như crôm, cột nhọn, bánh nhỏ", dir: `${base}/work_opt3`, label: "Option 3" },
  ];
  const logs: Record<string, object[]> = {
    [runs[0].id]: [
      R("split", "ok", 1, null, "12 bộ phận, người dùng duyệt"),
      R("o1_mesh", "retry", 3, 7.5, "So hình khối đạt lần 3 (4 → 6 → 7.5). Mép cứng, thiếu chi tiết", `${base}/output/xe02_hop_scifi/review/a3_sheet.png`),
      R("o1_uv", "ok", 1, null, "Lint 0 lỗi, 6396 tris; lọt lỗi UV (0,0) do bevel sau UV", `${base}/output/xe02_hop_scifi/review/xe02_uv_layout.png`),
      R("o1_bake", "ok", 1, null, "Bake 6 map 1024"),
      R("o1_paint", "fail", 1, 6, "Không dùng được smart material (Painter 8.1 không có API layer); tô script nên phẳng. Agent tự chấm 7.5, người dùng: chưa đạt", `${base}/output/xe02_hop_scifi/review/t1_sheet.png`),
      R("o1_unity", "ok", 1, null, "Console sạch, Game View đúng hướng", `${base}/output/xe02_hop_scifi/review/xe02_final_review.png`),
    ],
    [runs[1].id]: [
      R("split", "ok", 1, null, "Dùng lại danh sách bộ phận option 1"),
      R("o2_tripo", "ok", 1, null, "1 lần tạo, 55 credit. Tripo tự đoán mặt hông/sau nên bánh sai chỗ"),
      R("o2_low", "retry", 3, 7, "So hình khối Codex 6 → 6 → 7 (agent tự hạ ngưỡng xuống 7). Lint sai TD 2 lần", `${base}/work_opt2/renders/low2_q34.png`),
      R("o2_bake", "ok", 1, null, "Bake qua alg.baking"),
      R("o2_paint", "fail", 3, 4, "Codex 6/6/4, 7/6/4, 6/6/4: texture loang, vệt tam giác, bánh đè băng rôn, chi tiết chưa tinh", `${base}/work_opt2/renders/tex_q34.png`),
    ],
    [runs[2].id]: [
      R("split", "ok", 1, null, "Dùng lại danh sách bộ phận"),
      R("o3_views", "ok", 1, null, "4 ảnh đồng nhất, bánh hai hông, pháo sau"),
      R("o3_tripo", "ok", 1, null, "Multiview Smart Mesh, 1 lần tạo"),
      R("o3_fix", "retry", 2, 7, "Đầu cột quá nhọn, bánh nhỏ (lỗi từ mesh Tripo)"),
      R("o3_uv", "ok", 1, null, "UV mới"),
      R("o3_bake", "retry", 2, null, "Painter crash 1 lần khi bake, làm lại"),
      R("o3_paint", "fail", 2, 6, "Bóng như crôm, trắng cháy, cam loang, logo nhòe. Agent tự chấm 8/7/7, Codex chê; người dùng: chưa đạt", `${base}/output/xe02_hop_scifi_opt3/compare_concept_opt1_opt2_opt3.png`),
    ],
  };
  return { lab, runs, logs };
}

// ---------- wiring ----------

export function contributeLab(server: PluginServerContext): () => void {
  server.handle(labOverviewRpc, () => overview());
  server.handle(labSaveRpc, ({ lab }) => {
    if (!lab.name.trim()) throw new Error("Đặt tên cho thử nghiệm.");
    const skill = lab.skill.trim();
    if (skill && skillTaken(`lab:${lab.id}`, skill)) throw new Error(`Đã có skill tên "${skill}". Chọn tên khác.`);
    const ids = new Set(lab.steps.map((s) => s.id));
    const clean: Lab = { ...lab, name: lab.name.trim(), skill, steps: lab.steps.map((s) => (s.parent && !ids.has(s.parent) ? { ...s, parent: null } : s)) };
    const ov = update((d) => {
      const i = d.labs.findIndex((x) => x.id === clean.id);
      if (i >= 0) d.labs[i] = clean;
      else d.labs.push(clean);
    });
    syncLabSkill(clean);
    return ov;
  });
  server.handle(labCreateRpc, ({ name, template }) => {
    mkdirSync(runsDir, { recursive: true });
    if (template === "xe02") {
      const t = xe02(name.trim());
      for (const [id, lines] of Object.entries(t.logs)) writeFileSync(logOf(id), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
      const ov = update((d) => {
        d.labs.push(t.lab);
        d.runs.push(...t.runs);
      });
      return { id: t.lab.id, overview: ov };
    }
    const lab = starter(name.trim() || "Thử nghiệm mới");
    return { id: lab.id, overview: update((d) => void d.labs.push(lab)) };
  });
  server.handle(labDeleteRpc, ({ id }) => {
    removeSkills(`lab:${id}`);
    return update((d) => {
      d.labs = d.labs.filter((l) => l.id !== id);
      d.runs = d.runs.filter((r) => r.labId !== id);
    });
  });
  server.handle(labRunRpc, (input, ctx) => run(ctx.paseo, input));
  server.handle(labPreviewRpc, ({ labId, leaf }) => {
    const lab = read().labs.find((l) => l.id === labId);
    if (!lab) throw new Error("Không thấy thử nghiệm.");
    return { prompt: compile(lab, leaf, { id: "<mã-lượt>", dir: join(lab.dir || DEFAULT_DIR, "<mã-lượt>"), input: lab.input, from: null, reuseDir: null }) };
  });
  server.handle(labScoreRpc, ({ runId, score, comment }) =>
    update((d) => {
      const r = d.runs.find((x) => x.id === runId);
      if (r) Object.assign(r, { score, comment });
    }),
  );
  server.handle(labPromoteRpc, ({ labId, leaf, name }) => ({ archId: promote(labId, leaf, name) }));
  server.handle(labRevealRpc, ({ path }) => {
    let p = path.trim().replace(/\//g, "\\");
    if (!p) throw new Error("Chưa có đường dẫn.");
    if (!existsSync(p)) {
      const up = dirname(p);
      if (!existsSync(up)) throw new Error(`Không thấy ${path}`);
      p = up;
    }
    spawn("explorer.exe", statSync(p).isDirectory() ? [p] : [`/select,${p}`], { detached: true, stdio: "ignore" }).unref();
    return { ok: true };
  });
  return () => {};
}
