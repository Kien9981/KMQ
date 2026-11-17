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
  agentColor,
  DEFAULT_TOOLS,
  labCreateRpc,
  labDeleteRpc,
  labOverviewRpc,
  labPreviewRpc,
  labPromoteRpc,
  labRevealRpc,
  labRunRpc,
  labSaveRpc,
  labSetProjectRpc,
  labMoveRpc,
  labScoreRpc,
  flowTo,
  inputOf,
  labAiRpc,
  outputsOf,
  parentsOf,
  skillRefs,
  type Lab,
  type LabOverview,
  type LabEdge,
  type LabRun,
  type LabStep,
  type StepHeat,
  type StepResult,
} from "../../shared/lab";
import type { Architecture, Node } from "../../shared/architecture";
import { addArchitecture } from "../architecture";
import { allProjects, extraAgentLabels, kmqHome, readJson, writeJson } from "../paseo";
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
/** Nơi chat chạy thử làm việc: project được gán, chưa gán thì thư mục mặc định của KMQ. */
const workDir = (lab: Lab) => (lab.project?.trim() && existsSync(lab.project.trim()) ? lab.project.trim() : DEFAULT_DIR);
/** Thư mục kết quả: tự chọn (custom), hoặc thư mục "output" ngay ở gốc project (tạo nếu chưa có, có rồi thì dùng luôn). */
const outDir = (lab: Lab) => (lab.dirMode === "custom" && lab.dir.trim() ? lab.dir.trim() : join(workDir(lab), "output"));
/** Tên thư mục con của một lượt: dễ đọc khi mở output (tên nhánh + mã lượt). */
const runFolder = (label: string, id: string) => `${label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "ket_qua"}_${id}`;
const PROVIDERS = ["claude-api/claude-opus", "claude-api/claude-sonnet", "claude/claude-opus-5-5"];

// ---------- store ----------

/** Bước kiểu cũ: có parent (cây), chưa có vị trí. */
type TreeStep = Omit<LabStep, "x" | "y"> & { parent: string | null; x?: number; y?: number };

const COL = 230;
const ROW = 100;
const inputBox = (): LabStep => ({ id: "input", kind: "input", x: 20, y: 20, title: "Đầu vào", agent: "Bạn", tools: [], mode: "fixed", how: "", retries: 0, review: false });

/** Cây (parent) → hộp + dây: thêm hộp Đầu vào nối vào các gốc, xếp cột theo độ sâu, mỗi lá một hàng. */
function fromTree(tree: TreeStep[]): { steps: LabStep[]; edges: LabEdge[] } {
  const input = inputBox();
  const kids = (id: string | null) => tree.filter((s) => s.parent === id);
  const pos = new Map<string, { x: number; y: number }>();
  let row = 0;
  const walk = (s: TreeStep, depth: number): number => {
    const k = kids(s.id);
    let y: number;
    if (k.length) {
      const ys = k.map((c) => walk(c, depth + 1));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    } else y = row++;
    pos.set(s.id, { x: 20 + (depth + 1) * COL, y: 20 + y * ROW });
    return y;
  };
  const ys = kids(null).map((r) => walk(r, 0));
  input.y = 20 + (ys.length ? ((ys[0] + ys[ys.length - 1]) / 2) * ROW : 0);
  const steps: LabStep[] = [input];
  const edges: LabEdge[] = [];
  for (const s of tree) {
    const { parent, ...rest } = s;
    steps.push({ ...rest, ...pos.get(s.id)! });
    edges.push({ from: parent ?? input.id, to: s.id });
  }
  return { steps, edges };
}

const AGENT_IDS: string[] = AGENTS.map((a) => a.id);
/** Danh sách "Ai làm" hiện tại: Claude, Codex, provider khác đang bật trong Paseo, rồi Bạn. */
function agentList(): { id: string; color: string; hint: string }[] {
  const base = AGENTS.filter((a) => a.id !== "Bạn").map((a) => ({ ...a }));
  const extra = extraAgentLabels()
    .filter((l) => !AGENT_IDS.includes(l))
    .map((id) => ({ id, color: agentColor(id), hint: `${id} điều khiển công cụ` }));
  const me = AGENTS.find((a) => a.id === "Bạn")!;
  return [...base, ...extra, { ...me }];
}
const agentIds = () => agentList().map((a) => a.id);

/** Dữ liệu cũ (làn công cụ, cây parent) → mẫu mới: agent + công cụ, hộp + dây, hộp đầu vào/đầu ra. */
function migrate(d: StoreFile): boolean {
  let changed = false;
  for (const lab of d.labs as (Lab & { lanes?: string[] })[]) {
    if (!Array.isArray(lab.tools)) {
      lab.tools = [...new Set([...DEFAULT_TOOLS, ...(lab.lanes ?? []).filter((l) => !AGENT_IDS.includes(l) && l !== "AI tự chọn" && l !== "Painter")])];
      changed = true;
    }
    delete lab.lanes;
    // Mẫu mới: concept hỏi trong chat thay cho đường dẫn gắn sẵn; thư mục cũ đã đặt thì giữ ở chế độ tự chọn.
    if (typeof (lab as Partial<Lab>).concept !== "boolean") {
      lab.concept = !!lab.input?.trim();
      lab.input = "";
      changed = true;
    }
    if (typeof (lab as Partial<Lab>).project !== "string") {
      lab.project = "";
      changed = true;
    }
    if ((lab as Partial<Lab>).dirMode !== "auto" && (lab as Partial<Lab>).dirMode !== "custom") {
      lab.dirMode = lab.dir?.trim() ? "custom" : "auto";
      changed = true;
    }
    for (const s of lab.steps as unknown as (TreeStep & { lane?: string })[]) {
      if (s.kind) continue;
      const lane = s.lane ?? "";
      s.kind = "step";
      s.agent = AGENT_IDS.includes(lane) ? lane : "Claude";
      s.tools = !lane || AGENT_IDS.includes(lane) || lane === "AI tự chọn" ? [] : [lane === "Painter" ? "Substance Painter" : lane];
      if (lane === "AI tự chọn") s.mode = "free";
      delete s.lane;
      changed = true;
    }
    if (!Array.isArray(lab.edges)) {
      const tree = lab.steps as unknown as TreeStep[];
      if (tree.length && !outputsOf(lab.steps).length) {
        for (const leaf of tree.filter((s) => !tree.some((c) => c.parent === s.id))) {
          const id = randomUUID().slice(0, 8);
          tree.push({ id, parent: leaf.id, kind: "output", title: `Kết quả: ${leaf.title}`, agent: "Claude", tools: [], mode: "fixed", how: "", retries: 0, review: false });
          for (const r of d.runs) if (r.labId === lab.id && r.leaf === leaf.id) r.leaf = id;
        }
      }
      Object.assign(lab, fromTree(tree));
      changed = true;
    }
    if (!inputOf(lab)) {
      lab.steps.unshift(inputBox());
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
  const scored = new Map<StepHeat, number>(); // số lượt có điểm, để lấy trung bình đúng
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
        const n = (scored.get(h) ?? 0) + 1;
        scored.set(h, n);
        h.score = h.score == null ? x.score : Math.round(((h.score * (n - 1) + x.score) / n) * 10) / 10;
      }
      if (!h.last || x.at >= h.last.at) h.last = x;
    }
  }
  return { labs: d.labs, runs: [...d.runs].reverse(), heat, results: res,
    providers: PROVIDERS,
    agents: agentList(),
    outDirs: Object.fromEntries(d.labs.map((l) => [l.id, outDir(l)])),
    projects: allProjects().map((p) => ({ name: p.name, path: p.path })),
  };
}

function update(fn: (d: StoreFile) => void): LabOverview {
  const d = read();
  fn(d);
  writeJson(storePath, d);
  return overview(d);
}

// ---------- prompt ----------

const who = (s: LabStep) => `${s.agent}${s.tools.length ? " + " + s.tools.join(", ") : ""}`;

function stepText(s: LabStep, n: number, log: string, reused: boolean, after: string): string {
  if (s.kind === "output")
    return `[${n}] ĐẦU RA: ${s.title}   — mã bước: ${s.id}${after}
   ${s.how ? `Cần giao: ${s.how}.` : "Gom kết quả cuối của nhánh."} Đặt file vào thư mục kết quả, kèm ảnh so sánh cạnh concept.
   Xong, nối 1 dòng vào ${log}: {"step":"${s.id}","status":"ok|fail","attempts":1,"score":<1-10>,"note":"<đạt/chưa đạt vì sao>","image":"<ảnh so sánh>","at":"<ISO time>"}`;
  const lines = [`[${n}] (${who(s)}) ${s.title}   — mã bước: ${s.id}${after}`];
  if (reused) {
    lines.push("   ĐÃ CÓ SẴN từ lượt trước (xem thư mục dùng lại ở trên). Không làm lại, chỉ mở file kết quả để dùng tiếp.");
    return lines.join("\n");
  }
  if (s.agent === "Bạn")
    lines.push(`   NGƯỜI DÙNG TỰ LÀM: ${s.how || s.title}${s.tools.length ? ` (trong ${s.tools.join(", ")})` : ""}. Nói rõ cần họ làm gì, đưa file nào, rồi DỪNG chờ họ báo xong. Không làm thay.`);
  else if (s.mode === "free")
    lines.push(`   TỰ DO: mục tiêu "${s.how || s.title}". ${s.agent} tự chọn cách và công cụ hợp nhất trong số đang có (MCP, skill, app)${s.tools.length ? `, gợi ý: ${s.tools.join(", ")}` : ""}. Ghi rõ đã chọn gì và vì sao vào note.`);
  else
    lines.push(`   CỐ ĐỊNH: ${s.how || s.title}. ${s.agent === "Codex" ? "Giao cho Codex làm (provider codex trong Paseo hoặc codex CLI), bạn kiểm kết quả. " : s.agent !== "Claude" ? `Giao cho ${s.agent} làm (provider ${s.agent} trong Paseo), bạn kiểm kết quả. ` : ""}${s.tools.length ? `Dùng ${s.tools.join(", ")}; không tự đổi công cụ. ` : ""}Không làm được thì ghi fail và nói lý do.`);
  const skills = skillRefs(s.how);
  if (skills.length && s.agent !== "Bạn") lines.push(`   GỌI SKILL: ${skills.map((k) => "/" + k).join(", ")} (dùng Skill tool, làm theo hướng dẫn của skill).`);
  if (s.retries > 0) lines.push(`   Tự kiểm kết quả, chưa ổn thì sửa, tối đa ${s.retries} lần.`);
  if (s.review) lines.push("   Xong bước này thì DỪNG, gửi ảnh + tóm tắt cho người dùng, chờ họ trả lời rồi mới đi tiếp.");
  lines.push(`   Xong bước, nối 1 dòng vào ${log}: {"step":"${s.id}","status":"ok|retry|fail","attempts":<số lần làm>,"score":<1-10 hoặc null>,"note":"<ngắn: làm gì, lỗi gì>","image":"<ảnh kết quả bước hoặc null>","at":"<ISO time>"}`);
  return lines.join("\n");
}

/** Dòng concept trong hướng dẫn: có concept gốc thì chat HỎI người dùng gửi ảnh, không gắn sẵn đường dẫn. */
function conceptLine(lab: Lab, given = ""): string {
  if (given.trim()) return given.trim();
  if (lab.concept)
    return "CÓ ẢNH CONCEPT GỐC. Việc ĐẦU TIÊN: hỏi người dùng gửi ảnh concept gốc ngay trong chat này (đường dẫn file hoặc kéo ảnh vào), rồi DỪNG chờ trả lời. Có ảnh rồi mới làm các bước, và dùng ảnh đó để so khớp/chấm điểm. Chép ảnh vào thư mục kết quả với tên concept.<đuôi>.";
  return "KHÔNG CÓ. Làm từ ý tưởng trong mục tiêu (bước tạo concept trong đồ thị, nếu có).";
}

function compile(lab: Lab, leaf: string, run: { id: string; dir: string; input: string; from: string | null; reuseDir: string | null }): string {
  const path = flowTo(lab, leaf);
  if (!path.length) throw new Error("Không thấy đầu ra.");
  const log = logOf(run.id);
  const num = new Map(path.map((s, i) => [s.id, i + 1]));
  // Chạy lại từ một hộp: hộp nào không phụ thuộc vào nó thì dùng lại kết quả cũ.
  const redo = run.from ? new Set(path.filter((s) => flowTo(lab, s.id).some((x) => x.id === run.from)).map((s) => s.id)) : null;
  const steps = path
    .map((s, i) => {
      const deps = parentsOf(lab, s.id).filter((p) => num.has(p));
      const prev = path[i - 1]?.id;
      const after =
        deps.length > 1
          ? `\n   CHỜ XONG CẢ: ${deps.map((p) => `[${num.get(p)}]`).join(", ")} (các bước đó độc lập, làm song song được), rồi dùng kết quả của chúng`
          : deps.length && deps[0] !== prev
            ? `\n   Làm tiếp từ kết quả bước [${num.get(deps[0])}]`
            : "";
      return stepText(s, i + 1, log, !!redo && !redo.has(s.id), after);
    })
    .join("\n\n");
  return `Bạn chạy THỬ NGHIỆM một workflow của KMQ: "${lab.icon} ${lab.name}", nhánh "${path[path.length - 1].title}".
Mục đích là xem workflow này có KHẢ THI không, chứ không phải cố cho qua. Làm trung thực: bước nào không đạt thì ghi đúng fail, nói lý do, đừng tự hạ tiêu chí.

Mục tiêu chung: ${lab.goal || "(chưa ghi)"}
Ảnh concept: ${conceptLine(lab, run.input)}
Thư mục kết quả của lượt này: ${run.dir}  (ảnh kết quả từng bước lưu ở ${join(run.dir, "steps")}/<mã bước>.png)
${run.reuseDir ? `Dùng lại kết quả lượt trước ở: ${run.reuseDir}\n` : ""}
Trạng thái mỗi bước: ok = đạt ngay, retry = đạt sau khi sửa, fail = không đạt. Điểm 1-10 là độ khớp concept của kết quả bước (null nếu bước không có hình). Có Codex (provider codex trong Paseo hoặc codex CLI) thì nhờ Codex chấm thêm và ghi cả hai điểm vào note, lấy điểm thấp hơn.

Các bước (theo thứ tự làm được; bước ghi "chờ xong cả" là điểm hợp của các việc song song):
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
  let failed: string | null = null;
  for (const leaf of input.leaves) {
    const tail = lab.steps.find((s) => s.id === leaf);
    if (!tail) continue;
    const id = randomUUID().slice(0, 8);
    const dir = join(outDir(lab), runFolder(tail.title, id));
    try {
      mkdirSync(join(dir, "steps"), { recursive: true });
      writeFileSync(logOf(id), "", "utf8");
    } catch (e) {
      failed = `${tail.title}: không tạo được thư mục kết quả ${dir} (${e instanceof Error ? e.message : String(e)}). Kiểm tra quyền ghi hoặc đổi thư mục kết quả.`;
      break;
    }
    const prompt = compile(lab, leaf, { id, dir, input: input.input, from: input.from, reuseDir: reuse?.dir ?? null });
    let agent: { id: string };
    try {
      agent = await paseo.agents.create({
      cwd: workDir(lab),
      title: `Thử: ${lab.name} · ${tail.title}`.slice(0, 80),
      config: { provider: input.provider.includes("/") ? input.provider : PROVIDERS[0] },
      prompt,
      });
    } catch (e) {
      failed = `${tail.title}: ${e instanceof Error ? e.message : String(e)}`;
      break;
    }
    made.push({
      id,
      labId: lab.id,
      leaf,
      agentId: agent.id,
      at: new Date().toISOString(),
      input: input.input,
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
  // Đã lưu các nhánh chạy được trước; báo lỗi nhánh hỏng để người dùng biết.
  if (failed) throw new Error(`${made.length ? `Đã chạy ${made.length} nhánh, ` : ""}không tạo được agent cho ${failed}`);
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
  const branches = outputsOf(lab.steps)
    .map((leaf, i) => {
      const path = flowTo(lab, leaf.id);
      return `### Nhánh ${i + 1}: ${leaf.title}\n${path.map((s, k) => `${k + 1}. (${s.kind === "output" ? "đầu ra" : who(s)}${s.mode === "free" ? ", tự do" : ""}) ${s.title}${s.how ? ` — ${s.how}` : ""}${s.retries ? ` [tự sửa ≤${s.retries}]` : ""}${s.review ? " [DỪNG cho người duyệt]" : ""}`).join("\n")}`;
    })
    .join("\n\n");
  writeSkill(
    owner,
    name,
    `Workflow thử nghiệm KMQ "${lab.name}" (${outputsOf(lab.steps).length} nhánh). Dùng khi người dùng gọi /${name} hoặc muốn làm asset theo workflow "${lab.name}".`,
    `# ${lab.icon} ${lab.name}

Workflow thử nghiệm từ KMQ (Paseo). Mục tiêu: ${lab.goal || "(chưa ghi)"}
Ảnh concept: ${lab.concept ? "có ảnh gốc: trước khi làm, hỏi người dùng gửi ảnh concept gốc trong chat rồi chờ" : "không có, làm từ ý tưởng"}
Thư mục kết quả: ${lab.dirMode === "custom" && lab.dir.trim() ? lab.dir.trim() : lab.project.trim() ? `${join(lab.project.trim(), "output")} (project được gán)` : 'thư mục "output" ngay ở GỐC project của chat này (thư mục cha lớn nhất, không lồng trong thư mục con); chưa có thì tạo, có rồi thì dùng luôn'}. Mỗi lần chạy một thư mục con <tên nhánh>_<mã ngắn>.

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
  const path = flowTo(lab, leaf);
  if (!path.length) throw new Error("Không thấy đầu ra.");
  const nid = () => randomUUID().slice(0, 8);
  const ids = new Map<string, string>();
  const inp = inputOf(lab);
  const first: Node = { id: nid(), type: "input.concept", label: "Concept", x: inp?.x ?? 20, y: inp?.y ?? 20, config: { note: lab.concept ? "Có ảnh concept gốc: hỏi người dùng gửi ảnh trong chat" : "Không có concept, làm từ ý tưởng" } };
  const nodes: Node[] = [first];
  if (inp) ids.set(inp.id, first.id);
  const edges: Architecture["edges"] = [];
  for (const s of path) {
    const n: Node =
      s.kind === "output"
        ? { id: nid(), type: "output.asset", label: s.title.slice(0, 40), x: s.x, y: s.y, config: { dir: lab.dir } }
        : { id: nid(), type: "agent.custom", label: s.title.slice(0, 40), x: s.x, y: s.y, config: { note: `${who(s)}. ${s.mode === "free" ? "Tự chọn cách. Mục tiêu: " : ""}${s.how || s.title}${s.retries ? ` (tự sửa tối đa ${s.retries} lần)` : ""}` } };
    nodes.push(n);
    for (const p of parentsOf(lab, s.id)) {
      const from = ids.get(p);
      if (from) edges.push({ from, to: n.id });
    }
    let tail = n.id;
    if (s.kind === "step" && s.review) {
      const r: Node = { id: nid(), type: "human.review", label: `Duyệt: ${s.title}`.slice(0, 40), x: s.x + 40, y: s.y + 70, config: { what: s.title } };
      nodes.push(r);
      edges.push({ from: n.id, to: r.id });
      tail = r.id;
    }
    ids.set(s.id, tail);
  }
  return addArchitecture({ name: name.trim() || `${lab.name} · ${path.at(-1)!.title}`, icon: "🏛️", nodes, edges });
}

// ---------- AI chỉnh đồ thị ----------

const AI_SHAPE = `{"reply":"<1-3 câu tiếng Việt: đã đổi gì>","steps":[{"id":"<giữ id cũ nếu là hộp cũ>","kind":"input|step|output","title":"...","agent":"<một trong danh sách agent>","tools":["Blender"],"mode":"fixed|free","how":"<cách làm, có thể gọi skill bằng /tên-skill>","retries":0,"review":false}],"edges":[{"from":"<id>","to":"<id>"}]}`;

/** Gọi Claude Code (claude -p) để tạo/sửa đồ thị theo prompt. Vị trí hộp mới do KMQ tự xếp. */
async function aiEdit(lab: Lab, prompt: string): Promise<{ lab: Lab; reply: string }> {
  const brief = {
    goal: lab.goal,
    concept: lab.concept ? "có ảnh concept gốc (người dùng gửi trong chat khi chạy)" : null,
    tools: lab.tools,
    steps: lab.steps.map(({ x, y, ...s }) => s),
    edges: lab.edges,
  };
  const ask = `Bạn chỉnh một đồ thị workflow thử nghiệm làm asset game (KMQ). Đồ thị gồm hộp nối dây:
- Đúng 1 hộp kind "input" (id giữ nguyên "${inputOf(lab)?.id ?? "input"}"), chỉ có dây đi ra.
- Hộp "step" là một việc; agent là người chịu trách nhiệm (chọn trong: ${agentIds().join(", ")}; Bạn = người làm tay); tools là app agent điều khiển (chọn trong: ${lab.tools.join(", ")}, hoặc thêm mới).
- Hộp "output" chỉ có dây đi vào; MỖI hộp output là một kết quả sẽ chạy thử. Cuối mỗi nhánh phải có output.
- 1 hộp nối ra 2 hộp = rẽ nhánh (thử 2 cách). 2 hộp nối vào 1 hộp = 2 việc trước làm song song, xong cả hai mới làm hộp sau.
- Không tạo vòng. Hộp mới đặt id ngắn mới (vd "n1"). Giữ nguyên id của hộp không đổi.
- mode "free" = agent tự chọn cách, how là mục tiêu; "fixed" = làm đúng how.

Đồ thị hiện tại (JSON):
${JSON.stringify(brief)}

Yêu cầu của người dùng: ${prompt}

Trả về DUY NHẤT một JSON (không markdown, không giải thích ngoài JSON) dạng:
${AI_SHAPE}`;
  const text = await new Promise<string>((resolve, reject) => {
    // Windows cần shell để tìm claude.cmd; Linux/macOS chạy thẳng để kill() dừng đúng tiến trình claude.
    const child = spawn("claude", ["-p", "--model", "sonnet", "--output-format", "text"], { shell: process.platform === "win32", windowsHide: true });
    child.stdin.on("error", () => {}); // claude thoát sớm (không có trên PATH) → EPIPE, lỗi thật báo qua close/error
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("AI trả lời quá 3 phút, thử lại với yêu cầu ngắn hơn."));
    }, 180_000);
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err += b));
    child.on("error", (e) => (clearTimeout(timer), reject(new Error(`Không chạy được claude CLI: ${e.message}`))));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude CLI lỗi (${code}): ${(err || out).slice(0, 300)}`));
    });
    child.stdin.end(ask);
  });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`AI không trả JSON: ${text.slice(0, 200)}`);
  let raw: { reply?: string; steps?: Partial<LabStep>[]; edges?: LabEdge[] };
  try {
    raw = JSON.parse(m[0]);
  } catch {
    throw new Error("AI trả JSON hỏng, thử lại.");
  }
  const old = new Map(lab.steps.map((s) => [s.id, s]));
  const agentsNow = agentIds();
  const steps: LabStep[] = (raw.steps ?? [])
    .filter((s) => s && typeof s.id === "string")
    .map((s) => {
      const o = old.get(s.id!);
      const kind = s.kind === "input" || s.kind === "output" ? s.kind : "step";
      return {
        id: s.id!,
        kind,
        x: o?.x ?? NaN,
        y: o?.y ?? NaN,
        title: String(s.title ?? o?.title ?? "Bước"),
        agent: agentsNow.includes(String(s.agent)) ? String(s.agent) : (o?.agent ?? "Claude"),
        tools: Array.isArray(s.tools) ? s.tools.map(String) : (o?.tools ?? []),
        mode: s.mode === "free" ? "free" : "fixed",
        how: String(s.how ?? o?.how ?? ""),
        retries: Math.max(0, Math.min(5, Number(s.retries) || 0)),
        review: !!s.review,
      };
    });
  if (!steps.some((s) => s.kind === "input")) steps.unshift(inputOf(lab) ?? inputBox());
  const ids = new Set(steps.map((s) => s.id));
  const edges = (raw.edges ?? []).filter((e) => e && ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  // Hộp mới: đặt bên phải hộp cha, xuống dưới nếu trùng chỗ.
  const placed = () => steps.filter((s) => !Number.isNaN(s.x));
  for (let pass = 0; pass < steps.length; pass++) {
    for (const s of steps) {
      if (!Number.isNaN(s.x)) continue;
      const ps = edges.filter((e) => e.to === s.id).map((e) => steps.find((x) => x.id === e.from)!).filter((p) => !Number.isNaN(p.x));
      if (!ps.length && pass < steps.length - 1) continue;
      let x = ps.length ? Math.max(...ps.map((p) => p.x)) + COL : 20;
      let y = ps.length ? Math.min(...ps.map((p) => p.y)) : 20;
      while (placed().some((q) => Math.abs(q.x - x) < 120 && Math.abs(q.y - y) < 80)) y += ROW;
      s.x = x;
      s.y = y;
    }
  }
  const tools = [...new Set([...lab.tools, ...steps.flatMap((s) => s.tools)])];
  return { lab: { ...lab, steps, edges, tools }, reply: String(raw.reply ?? "Đã cập nhật đồ thị.") };
}

// ---------- templates ----------

function blank(name: string): Lab {
  return { id: randomUUID().slice(0, 8), name, icon: "🧪", goal: "", input: "", concept: false, project: "", dirMode: "auto", dir: "", tools: [...DEFAULT_TOOLS], ...fromTree([]), skill: "" };
}

/** Mẫu trống: bước concept (có ảnh thì dùng, chưa có thì vẽ từ ý tưởng) → một hộp đầu ra. */
function starter(name: string): Lab {
  const lab = blank(name);
  const c = randomUUID().slice(0, 8);
  Object.assign(lab, fromTree([
    { id: c, parent: null, kind: "step", title: "Concept", agent: "Codex", tools: [], mode: "free", how: "Có ảnh concept thì dùng; chưa có thì vẽ concept từ mục tiêu", retries: 1, review: true },
    { id: randomUUID().slice(0, 8), parent: c, kind: "output", title: "Kết quả A", agent: "Claude", tools: [], mode: "fixed", how: "", retries: 0, review: false },
  ]));
  return lab;
}

/** Cây 3 option xe02 đã chạy, kèm kết quả thật để bản đồ điểm yếu có số liệu ngay. */
function xe02(name: string): { lab: Lab; runs: LabRun[]; logs: Record<string, object[]> } {
  const lab = blank(name || "Xe pháo xe02");
  lab.icon = "🚚";
  lab.goal = "Prop midpoly vẽ tay stylized khớp concept (khối, chi tiết, chất sơn mờ), bánh và nòng pháo tách riêng, pivot đúng, chạy được trong Unity.";
  lab.concept = true;
  const S = (id: string, parent: string | null, lane: string, title: string, how: string, retries = 0, review = false): TreeStep => ({
    id, parent, kind: "step", title, how, mode: "fixed", retries, review,
    agent: AGENT_IDS.includes(lane) ? lane : "Claude",
    tools: AGENT_IDS.includes(lane) ? [] : [lane === "Painter" ? "Substance Painter" : lane],
  });
  const O = (id: string, parent: string, title: string): TreeStep => ({ id, parent, kind: "output", title, how: "", agent: "Claude", tools: [], mode: "fixed", retries: 0, review: false });
  Object.assign(lab, fromTree([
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
  ]));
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
    const clean: Lab = { ...lab, name: lab.name.trim(), skill, edges: lab.edges.filter((e, i, a) => ids.has(e.from) && ids.has(e.to) && a.findIndex((x) => x.from === e.from && x.to === e.to) === i) };
    const ov = update((d) => {
      const i = d.labs.findIndex((x) => x.id === clean.id);
      // Lưu trễ (debounce/AI) tới sau khi đã xoá thì bỏ qua, không hồi sinh thử nghiệm đã xoá.
      if (i < 0) throw new Error("Thử nghiệm này đã bị xoá.");
      // project chỉ đổi qua labMoveRpc / labSetProjectRpc: giữ giá trị trên server, bản nháp cũ không ghi đè được.
      d.labs[i] = { ...clean, project: d.labs[i].project };
    });
    syncLabSkill(ov.labs.find((l) => l.id === clean.id) ?? clean);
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
  // Đổi project thì đổi luôn thư mục output ghi trong skill.
  const resync = (ov: LabOverview, ids?: Set<string>) => {
    for (const l of ov.labs) if (!ids || ids.has(l.id)) syncLabSkill(l);
    return ov;
  };
  server.handle(labMoveRpc, ({ labId, project }) =>
    resync(
      update((d) => {
        const l = d.labs.find((x) => x.id === labId);
        if (!l) throw new Error("Thử nghiệm này đã bị xoá.");
        l.project = project;
      }),
      new Set([labId]),
    ),
  );
  server.handle(labSetProjectRpc, ({ projectRoot, labIds }) => {
    const want = new Set(labIds);
    return resync(update((d) => {
      for (const l of d.labs) {
        if (want.has(l.id)) l.project = projectRoot;
        else if (l.project === projectRoot) l.project = "";
      }
    }));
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
    return { prompt: compile(lab, leaf, { id: "<mã-lượt>", dir: join(outDir(lab), runFolder("<nhánh>", "<mã-lượt>")), input: "", from: null, reuseDir: null }) };
  });
  server.handle(labScoreRpc, ({ runId, score, comment }) =>
    update((d) => {
      const r = d.runs.find((x) => x.id === runId);
      if (r) Object.assign(r, { score, comment });
    }),
  );
  server.handle(labAiRpc, ({ lab, prompt }) => aiEdit(lab, prompt));
  server.handle(labPromoteRpc, ({ labId, leaf, name }) => ({ archId: promote(labId, leaf, name) }));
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
    // Windows: Explorer chọn sẵn file; macOS: Finder; Linux: mở thư mục bằng trình quản lý file mặc định.
    const [cmd, args] = win ? ["explorer.exe", dir ? [p] : [`/select,${p}`]] : process.platform === "darwin" ? ["open", dir ? [p] : ["-R", p]] : ["xdg-open", [dir ? p : dirname(p)]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {}); // thiếu lệnh mở thư mục thì bỏ qua, không làm sập server
    child.unref();
    return { ok: true };
  });
  return () => {};
}
