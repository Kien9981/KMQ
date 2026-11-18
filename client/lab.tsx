// Thử nghiệm: canvas hộp + dây kiểu Figma, AI chỉnh bằng prompt, bản đồ điểm yếu, hộp đầu ra = số kết quả cần thử.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, Text, TextInput, View } from "react-native";
import {
  AGENTS,
  agentColor,
  flowTo,
  LAB_TEMPLATES,
  labAiRpc,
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
  labRevsRpc,
  labRevertRpc,
  isCheck,
  KINDS,
  maturity,
  outputsOf,
  skillRefs,
  skillSlug,
  type Lab,
  type LabOverview,
  type LabRun,
  type LabStep,
  type StepHeat,
  type StepResult,
} from "../shared/lab";
import { skillsOverviewRpc } from "../shared/skills";
import { COLOR, GraphEditor, IN, OUT, TOOL, uid } from "./labgraph";
import { useStyles, tint, type Styles } from "./styles";
import { IconButton, ModalActions, Pill, Section, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];
const KEY = ["kmq", "lab"];

const STATUS = {
  ok: { color: "#10B981", label: "Đạt ngay", mark: "✓" },
  retry: { color: "#F59E0B", label: "Đạt sau khi sửa", mark: "↻" },
  fail: { color: "#EF4444", label: "Không đạt", mark: "✗" },
  skip: { color: "#94A3B8", label: "Dùng lại", mark: "↷" },
} as const;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Màu bản đồ điểm yếu: đỏ = hay hỏng, vàng = phải sửa nhiều, xanh = ổn, xám = chưa chạy. */
function heatOf(h: StepHeat | undefined): { color: string; text: string; weak: number } {
  if (!h) return { color: "#94A3B8", text: "chưa chạy", weak: -1 };
  const n = h.ok + h.retry + h.fail;
  if (!n) return { color: "#94A3B8", text: "chưa chạy", weak: -1 };
  const weak = (h.fail * 2 + h.retry) / (n * 2);
  const color = h.fail / n >= 0.5 ? STATUS.fail.color : h.fail || h.retry / n >= 0.5 ? STATUS.retry.color : STATUS.ok.color;
  const parts = [h.ok ? `✓${h.ok}` : "", h.retry ? `↻${h.retry}` : "", h.fail ? `✗${h.fail}` : ""].filter(Boolean);
  return { color, text: `${parts.join(" ")}${h.score != null ? ` · ${h.score}đ` : ""}`, weak };
}

const fileUri = (p: string) => (p.startsWith("http") ? p : "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, ""));

function Thumb({ path, size = 64 }: { path: string | null; size?: number }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [path]);
  if (!path || bad) return null;
  return <Image source={{ uri: fileUri(path) }} onError={() => setBad(true)} style={{ width: size * 1.6, height: size, borderRadius: 6 }} resizeMode="contain" />;
}

// ---------- data ----------

export function useLab() {
  const overview = useRpc(labOverviewRpc);
  const revsRpc = useRpc(labRevsRpc);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => overview({}), refetchInterval: 15_000 });
  // Hỏi phiên bản mỗi 2 giây (rẻ): chat vừa sửa tree thì tải lại ngay để bảng thấy realtime.
  const revs = useQuery({ queryKey: [...KEY, "revs"], queryFn: () => revsRpc({}), refetchInterval: 2_000 });
  useEffect(() => {
    const r = revs.data?.revs;
    const labs = q.data?.labs;
    if (!r || !labs || q.isFetching) return;
    if (labs.length !== Object.keys(r).length || labs.some((l) => (r[l.id] ?? -1) !== l.rev)) void qc.invalidateQueries({ queryKey: KEY, exact: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revs.data]);
  return q;
}

const STALE_PREFIX = "Test tree vừa được chat sửa";

/**
 * Bản nháp của một tree: sửa trên bảng lưu trễ, lưu tuần tự (không chồng lần lưu), có hoàn tác.
 * Chat sửa tree (phiên bản server mới hơn) mà bảng không có thay đổi chờ lưu → nhận bản mới ngay.
 */
export function useLabDraft(current: Lab | null) {
  const qc = useQueryClient();
  const toast = useToast();
  const saveRpc = useRpc(labSaveRpc);
  const [draft, setDraft] = useState<Lab | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef(false);
  const dirty = useRef(false);
  const [saving, setSaving] = useState(false);
  /** Lịch sử hoàn tác của tree đang mở (tối đa 100 bước). */
  const hist = useRef<{ undo: Lab[]; redo: Lab[]; at: number }>({ undo: [], redo: [], at: 0 });
  const [remoteAt, setRemoteAt] = useState<number>(0);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    dirty.current = false;
    setDraft(current ? structuredClone(current) : null);
    hist.current = { undo: [], redo: [], at: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);

  // Project có thể được gán ở bảng Project; phiên bản mới từ chat: nhận về khi bảng không có gì chờ lưu.
  useEffect(() => {
    if (!current) return;
    const dr = draftRef.current;
    if (!dr || dr.id !== current.id) return;
    if (current.rev > dr.rev && !timer.current && !inflight.current) {
      hist.current.undo = [...hist.current.undo.slice(-99), dr];
      hist.current.redo = [];
      const next = structuredClone(current);
      draftRef.current = next;
      setDraft(next);
      setRemoteAt(Date.now());
    } else if (dr.project !== current.project) setDraft({ ...dr, project: current.project });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.rev, current?.project]);

  const flush = () => {
    timer.current = null;
    const l = draftRef.current;
    if (!l) return;
    if (inflight.current) {
      dirty.current = true;
      return;
    }
    inflight.current = true;
    setSaving(true);
    saveRpc({ lab: l })
      .then((r) => {
        qc.setQueryData(KEY, r);
        const srv = r.labs.find((x) => x.id === l.id);
        if (srv && draftRef.current?.id === srv.id) {
          const next = { ...draftRef.current, rev: srv.rev };
          draftRef.current = next;
          setDraft(next);
        }
      })
      .catch((e) => {
        const m = errText(e);
        dirty.current = false;
        if (m.startsWith(STALE_PREFIX)) {
          toast.show(m, { variant: "info" });
          void qc.invalidateQueries({ queryKey: KEY, exact: true });
        } else toast.error(m);
      })
      .finally(() => {
        inflight.current = false;
        setSaving(false);
        if (dirty.current) {
          dirty.current = false;
          flush();
        }
      });
  };
  const persist = (l: Lab, now: boolean) => {
    draftRef.current = l;
    setDraft(l);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, now ? 0 : 700);
  };
  const change = (l: Lab, now = false) => {
    const prev = draftRef.current;
    const h = hist.current;
    // Gõ chữ liên tục (now=false, cách nhau < 1s) gộp thành một bước hoàn tác.
    const typing = !now && Date.now() - h.at < 1000;
    if (prev && prev.id === l.id && !typing) {
      h.undo = [...h.undo.slice(-99), prev];
      h.redo = [];
    }
    h.at = now ? 0 : Date.now();
    persist(l, now);
  };
  const undo = (back: boolean): Lab | null => {
    const h = hist.current;
    const cur = draftRef.current;
    const from = back ? h.undo : h.redo;
    const to = back ? h.redo : h.undo;
    const l = from.pop();
    if (!l || !cur) return null;
    to.push(cur);
    h.at = 0;
    // project không nằm trong hoàn tác (đổi riêng qua gán project); phiên bản giữ bản mới nhất để lưu được.
    const next = { ...l, project: cur.project, rev: cur.rev };
    persist(next, true);
    return next;
  };
  /** Huỷ lần lưu đang chờ (trước khi xoá tree). */
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return { draft, setDraft, change, undo, cancel, saving, remoteAt };
}

/** Bảng Project: gán thử nghiệm vào một project. */
export function useSetProjectLabs() {
  const qc = useQueryClient();
  const set = useRpc(labSetProjectRpc);
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { projectRoot: string; labIds: string[] }) => set(v),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: (e) => toast.error(errText(e)),
  });
}

/** Ô chữ trong cột "Thử nghiệm & kiến trúc" của bảng Project. */
export function labCellText(path: string, d: LabOverview | undefined): string {
  const ls = d?.labs.filter((l) => l.project === path) ?? [];
  return ls.length ? ls.map((l) => `${l.icon} ${l.name}`).join(", ") : "";
}

/** Chọn các thử nghiệm gán vào một project (chọn nhiều; một thử nghiệm chỉ thuộc một project). */
export function LabPicker({ d, path, onChange, s }: { d: LabOverview; path: string; onChange(ids: string[]): void; s: Styles }) {
  const mine = d.labs.filter((l) => l.project === path).map((l) => l.id);
  if (!d.labs.length) return <Text style={s.muted}>Chưa có thử nghiệm, tạo ở tab Thử nghiệm.</Text>;
  return (
    <View style={s.wrap}>
      {d.labs.map((l) => {
        const on = mine.includes(l.id);
        const other = !on && l.project ? d.projects.find((p) => p.path === l.project)?.name ?? "project khác" : null;
        return (
          <Chip
            key={l.id}
            mark="check"
            on={on}
            color={COLOR}
            text={`${l.icon} ${l.name}${other ? ` (đang ở ${other})` : ""}`}
            onPress={() => onChange(on ? mine.filter((x) => x !== l.id) : [...mine, l.id])}
            s={s}
          />
        );
      })}
    </View>
  );
}

function useReveal() {
  const reveal = useRpc(labRevealRpc);
  const toast = useToast();
  return (path: string) => reveal({ path }).catch((e) => toast.error(errText(e)));
}

/** Ô đường dẫn: nhãn có định nghĩa, chữ mờ cho đỡ rối, nút mở thư mục trên máy. */
function PathField({ label, hint, value, placeholder, onChange, s }: { label: string; hint: string; value: string; placeholder: string; onChange(v: string): void; s: Styles }) {
  const reveal = useReveal();
  return (
    <View style={{ flex: 1, minWidth: 260, gap: 3 }}>
      <Text style={s.th}>
        {label} <Text style={{ fontWeight: "400" }}>· {hint}</Text>
      </Text>
      <View style={[s.row, { gap: 4 }]}>
        <TextInput style={[s.input, { color: s.c.foregroundMuted, fontSize: 12 }]} value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={s.c.foregroundMuted} />
        <IconButton icon="FolderOpen" label={`Mở ${label} trong Explorer`} disabled={!value.trim()} onPress={() => reveal(value)} s={s} />
      </View>
    </View>
  );
}

// ---------- skill trong "cách làm" ----------

/** Ô cách làm: gõ "/" để chọn skill, agent sẽ gọi skill đó khi làm bước. */
function HowField({ value, onChange, placeholder, s }: { value: string; onChange(v: string): void; placeholder: string; s: Styles }) {
  const overview = useRpc(skillsOverviewRpc);
  const q = useQuery({ queryKey: ["kmq", "skills"], queryFn: () => overview({}), staleTime: 60_000 });
  const token = value.match(/(?:^|\s)\/([\w:-]*)$/);
  const names = useMemo(() => [...new Map((q.data?.skills ?? []).map((k) => [k.name, k])).values()], [q.data]);
  const hits = token ? names.filter((k) => k.name.toLowerCase().includes(token[1].toLowerCase())).slice(0, 8) : [];
  const refs = skillRefs(value);
  return (
    <View style={{ gap: 4 }}>
      <TextInput style={[s.input, { minHeight: 64, textAlignVertical: "top" }]} multiline value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={s.c.foregroundMuted} />
      {token ? (
        <View style={{ borderRadius: 8, borderWidth: 1, borderColor: tint("#EC4899", 0.4), backgroundColor: s.c.surface1, padding: 4, gap: 2 }}>
          {hits.length ? (
            hits.map((k) => (
              <Pressable
                key={k.id}
                accessibilityRole="button"
                accessibilityLabel={`Gọi skill ${k.name}`}
                onPress={() => onChange(value.slice(0, value.length - token[1].length) + k.name + " ")}
                style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 }}
              >
                <Text style={{ color: "#EC4899", fontSize: 12, fontWeight: "700" }}>
                  /{k.name} <Text style={[s.muted, { fontWeight: "400" }]} numberOfLines={1}>{k.description.slice(0, 90)}</Text>
                </Text>
              </Pressable>
            ))
          ) : (
            <Text style={[s.muted, { padding: 6 }]}>{q.isLoading ? "Đang tải skill…" : "Không thấy skill khớp."}</Text>
          )}
        </View>
      ) : null}
      {refs.length ? (
        <View style={[s.row, { flexWrap: "wrap", gap: 4 }]}>
          <Text style={s.muted}>Agent sẽ gọi:</Text>
          {refs.map((r) => (
            <Pill key={r} text={`✨ /${r}`} color="#EC4899" s={s} />
          ))}
        </View>
      ) : (
        <Text style={[s.muted, { fontSize: 11 }]}>Gõ / để chọn skill agent sẽ gọi khi làm bước này.</Text>
      )}
    </View>
  );
}

// ---------- AI chỉnh đồ thị ----------

function AiBox({ lab, onApply, s }: { lab: Lab; onApply(l: Lab): void; s: Styles }) {
  const ai = useRpc(labAiRpc);
  const toast = useToast();
  const [text, setText] = useState("");
  const [log, setLog] = useState<{ me: string; ai: string; before: Lab | null }[]>([]);
  useEffect(() => setLog([]), [lab.id]);
  const cur = useRef(lab);
  cur.current = lab;
  const m = useMutation({
    mutationFn: (v: { prompt: string; lab: Lab }) => ai(v),
    onSuccess: (r, v) => {
      // Đã chuyển sang thử nghiệm khác trong lúc chờ: bỏ kết quả, không ghi đè nhầm.
      if (cur.current.id !== v.lab.id) return;
      // Trong lúc chờ bạn đã sửa đồ thị: hỏi trước khi thay, tránh mất chỉnh sửa.
      if (JSON.stringify(cur.current) !== JSON.stringify(v.lab)) {
        const ok = (globalThis as { confirm?(m: string): boolean }).confirm?.("Bạn đã sửa đồ thị trong lúc AI làm. Dùng bản của AI (bỏ các sửa đó)?") ?? true;
        if (!ok) return;
      }
      setLog((l) => [...l.slice(-4), { me: v.prompt, ai: r.reply, before: cur.current }]);
      onApply(r.lab);
    },
    onError: (e) => toast.error(errText(e)),
  });
  const send = () => {
    const v = text.trim();
    if (!v || m.isPending) return;
    setText("");
    m.mutate({ prompt: v, lab });
  };
  return (
    <View style={{ gap: 8, paddingTop: 10, borderTopWidth: 1, borderColor: s.c.border }}>
      <Text style={[s.strong, { color: "#EC4899" }]}>✨ Nhờ AI tạo / sửa đồ thị trên</Text>
      {log.map((x, i) => (
        <View key={i} style={{ gap: 2 }}>
          <Text style={[s.text, { fontSize: 12 }]}>
            <Text style={{ fontWeight: "700" }}>Bạn:</Text> {x.me}
          </Text>
          <View style={[s.row, { alignItems: "flex-start" }]}>
            <Text style={[s.muted, s.grow, { lineHeight: 17 }]}>
              <Text style={{ color: "#EC4899", fontWeight: "700" }}>AI:</Text> {x.ai}
            </Text>
            {i === log.length - 1 && x.before ? (
              <IconButton
                icon="Undo2"
                text="Hoàn tác"
                label="Trả đồ thị về như trước lần AI sửa này"
                onPress={() => {
                  onApply(x.before!);
                  setLog((l) => l.map((y, k) => (k === i ? { ...y, before: null, ai: y.ai + " (đã hoàn tác)" } : y)));
                }}
                s={s}
              />
            ) : null}
          </View>
        </View>
      ))}
      <View style={[s.row, { alignItems: "flex-end" }]}>
        <TextInput
          style={[s.input, { minHeight: 120, textAlignVertical: "top" }]}
          multiline
          value={text}
          onChangeText={setText}
          onKeyPress={(e) => {
            const ne = e.nativeEvent as { key: string; shiftKey?: boolean };
            if (ne.key === "Enter" && !ne.shiftKey) {
              (e as unknown as { preventDefault?(): void }).preventDefault?.();
              send();
            }
          }}
          placeholder='vd: "Thêm nhánh thử Tripo multiview song song với nhánh dựng tay, cả hai hợp lại ở bước Bake rồi ra 2 đầu ra"'
          placeholderTextColor={s.c.foregroundMuted}
        />
        <ZoneButton label={m.isPending ? "AI đang làm…" : "Gửi"} icon="Send" color="#EC4899" disabled={!text.trim() || m.isPending} onPress={send} s={s} />
      </View>
      <Text style={[s.muted, { fontSize: 11 }]}>AI đọc đồ thị hiện tại, sửa theo yêu cầu (thêm/xoá/nối hộp, đổi agent, công cụ, cách làm). Không ưng thì bấm Hoàn tác.</Text>
    </View>
  );
}

// ---------- step inspector ----------

/** Chip chọn, mỗi loại một ký hiệu (giống tag trên hộp của đồ thị):
 *  dot = agent (chấm màu), tool = công cụ (cờ lê), check = bật/tắt (ô tick). Đang chọn = nền nhạt + viền màu. */
function Chip({
  on,
  color,
  text,
  onPress,
  onRemove,
  mark = "dot",
  s,
}: {
  on: boolean;
  color: string;
  text: string;
  onPress(): void;
  onRemove?(): void;
  mark?: "dot" | "tool" | "check";
  s: Styles;
}) {
  return (
    <View style={[s.chip, { flexDirection: "row", alignItems: "center", gap: 6, paddingRight: onRemove ? 4 : 10, borderRadius: mark === "dot" ? 12 : 6 }, on ? { backgroundColor: tint(color, 0.18), borderColor: color } : { borderColor: s.c.border }]}>
      <Pressable accessibilityRole={mark === "check" ? "checkbox" : "button"} accessibilityState={mark === "check" ? { checked: on } : { selected: on }} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {mark === "dot" ? (
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: on ? color : tint(color, 0.55) }} />
        ) : mark === "tool" ? (
          <Icon name="Wrench" size={12} color={on ? color : s.c.foregroundMuted} />
        ) : (
          <Icon name={on ? "SquareCheck" : "Square"} size={14} color={on ? color : s.c.foregroundMuted} />
        )}
        <Text style={[s.chipText, on ? { fontWeight: "600" } : { color: s.c.foregroundMuted }]}>{text}</Text>
      </Pressable>
      {onRemove ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Xoá ${text} khỏi danh sách`} onPress={onRemove} hitSlop={6} style={{ paddingHorizontal: 4 }}>
          <Text style={{ color: s.c.statusDanger, fontSize: 12, fontWeight: "700" }}>✕</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Chọn một trong vài mức (Cách làm, Tự sửa tối đa): các ô dính liền thành một thanh, ô chọn tô màu. */
function Segmented<T extends string | number>({ value, options, color, onChange, s }: { value: T; options: { v: T; text: string }[]; color: string; onChange(v: T): void; s: Styles }) {
  return (
    <View style={{ flexDirection: "row", borderWidth: 1, borderColor: s.c.border, borderRadius: 8, overflow: "hidden", alignSelf: "flex-start" }}>
      {options.map((o, i) => {
        const on = o.v === value;
        return (
          <Pressable
            key={String(o.v)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.v)}
            style={{ paddingHorizontal: 12, paddingVertical: 5, backgroundColor: on ? tint(color, 0.28) : "transparent", borderLeftWidth: i ? 1 : 0, borderColor: s.c.border }}
          >
            <Text style={{ color: on ? s.c.foreground : s.c.foregroundMuted, fontSize: 12, fontWeight: on ? "700" : "400" }}>{o.text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function StepInspector({
  lab,
  step,
  heat,
  results,
  runs,
  onChange,
  onSelect,
  onRerun,
  agents,
  s,
}: {
  agents: readonly { id: string; color: string; hint: string }[];
  lab: Lab;
  step: LabStep;
  heat: StepHeat | undefined;
  results: StepResult[];
  runs: LabRun[];
  onChange(l: Lab, now?: boolean): void;
  onSelect(id: string | null): void;
  onRerun(stepId: string): void;
  s: Styles;
}) {
  const [newTool, setNewTool] = useState("");
  const [editTools, setEditTools] = useState(false);
  /** Xoá công cụ khỏi danh sách của lab và khỏi mọi hộp đang dùng nó. */
  const dropTool = (t: string) => onChange({ ...lab, tools: lab.tools.filter((x) => x !== t), steps: lab.steps.map((x) => ({ ...x, tools: x.tools.filter((y) => y !== t) })) }, true);
  const usedBy = (t: string) => lab.steps.filter((x) => x.tools.includes(t)).length;
  const set = (patch: Partial<LabStep>, now = false) => onChange({ ...lab, steps: lab.steps.map((x) => (x.id === step.id ? { ...x, ...patch } : x)) }, now);
  const out = step.kind === "output";
  const h = heatOf(heat);
  const label = (runId: string) => runs.find((r) => r.id === runId)?.label ?? runId;
  const mine = results.filter((r) => r.step === step.id).slice(-6).reverse();
  const toggleTool = (t: string) => set({ tools: step.tools.includes(t) ? step.tools.filter((x) => x !== t) : [...step.tools, t] }, true);
  const check = isCheck(step.kind);
  const K = KINDS[step.kind];
  const makers = lab.edges.filter((e) => e.to === step.id).map((e) => lab.steps.find((x) => x.id === e.from)).filter((x): x is LabStep => !!x && x.kind !== "input");
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(out ? OUT : step.kind === "input" ? IN : check ? K.color : COLOR, 0.45) }]}>
      <View style={s.row}>
        <Text style={{ fontSize: 16 }}>{step.kind === "step" ? "▭" : K.icon}</Text>
        <TextInput style={[s.input, { fontWeight: "600" }]} value={step.title} onChangeText={(title) => set({ title })} />
        <IconButton icon="X" label="Đóng" onPress={() => onSelect(null)} s={s} />
      </View>

      {step.kind === "input" ? (
        <Text style={s.muted}>
          Hộp đầu vào có sẵn: mang mục tiêu/ý tưởng và ảnh concept (nhập ở trên) vào các hộp nối sau nó. Chưa có concept thì nối nó vào một hộp "Concept" để AI vẽ từ ý tưởng.
        </Text>
      ) : out ? (
        <View style={{ gap: 4 }}>
          <Text style={s.th}>Cần giao gì · mỗi hộp đầu ra là một kết quả sẽ chạy thử, so với concept</Text>
          <TextInput
            style={[s.input, { minHeight: 52, textAlignVertical: "top" }]}
            multiline
            value={step.how}
            onChangeText={(how) => set({ how })}
            placeholder="vd: FBX + texture 2K, ảnh Game View cạnh concept"
            placeholderTextColor={s.c.foregroundMuted}
          />
        </View>
      ) : (
        <>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Loại hộp · {K.hint}</Text>
            <Segmented
              value={step.kind}
              color={K.color}
              options={(["step", "gate", "judge", "review"] as const).map((k) => ({ v: k, text: `${k === "step" ? "▭" : KINDS[k].icon} ${KINDS[k].label}` }))}
              onChange={(kind) => set({ kind, retries: kind !== "step" && kind !== "review" && !step.retries ? 2 : step.retries, agent: kind === "review" ? "Bạn" : step.agent === "Bạn" ? "Claude" : step.agent }, true)}
              s={s}
            />
          </View>
          {step.kind === "review" ? null : <View style={{ gap: 4 }}>
            <Text style={s.th}>{step.kind === "judge" ? "Ai chấm · nên KHÁC agent làm bước trước, tự chấm bài mình hay chấm cao" : step.kind === "gate" ? "Ai chạy kiểm" : "Ai làm · agent chịu trách nhiệm bước, điều khiển công cụ bên dưới"}</Text>
            <View style={s.wrap}>
              {agents.map((a) => (
                <Chip key={a.id} on={step.agent === a.id} color={a.color} text={a.id === "Bạn" ? "Bạn tự làm" : a.id} onPress={() => set({ agent: a.id }, true)} s={s} />
              ))}
              {!agents.some((a) => a.id === step.agent) ? <Chip on color={agentColor(step.agent)} text={`${step.agent} (đã tắt)`} onPress={() => {}} s={s} /> : null}
            </View>
            {step.kind === "judge" && makers.some((m) => m.agent === step.agent) ? (
              <Text style={[s.muted, { color: KINDS.gate.color }]}>⚠ Đang tự chấm bài của chính {step.agent}. Chọn agent khác để điểm khách quan.</Text>
            ) : null}
          </View>}
          {step.kind === "judge" || step.kind === "review" ? null : <View style={{ gap: 4 }}>
            <View style={s.row}>
              <Text style={[s.th, s.grow]}>{step.kind === "gate" ? "Kiểm trong · app chạy script/lint" : "Dùng công cụ · có thể chọn nhiều, bỏ trống nếu agent tự làm"}</Text>
              <Pressable accessibilityRole="button" onPress={() => setEditTools((v) => !v)}>
                <Text style={{ color: editTools ? COLOR : s.c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>{editTools ? "Xong" : "Sửa danh sách"}</Text>
              </Pressable>
            </View>
            <View style={s.wrap}>
              {lab.tools.map((t) => (
                <Chip
                  key={t}
                  on={step.tools.includes(t)}
                  color={TOOL}
                  mark="tool"
                  text={editTools && usedBy(t) ? `${t} · ${usedBy(t)} hộp` : t}
                  onPress={() => toggleTool(t)}
                  onRemove={editTools ? () => dropTool(t) : undefined}
                  s={s}
                />
              ))}
              <TextInput
                style={[s.input, { flex: 0, width: 150, paddingVertical: 3 }]}
                value={newTool}
                onChangeText={setNewTool}
                placeholder="+ công cụ khác (Enter)"
                placeholderTextColor={s.c.foregroundMuted}
                onSubmitEditing={() => {
                  const v = newTool.trim();
                  setNewTool("");
                  if (!v) return;
                  onChange({ ...lab, tools: lab.tools.includes(v) ? lab.tools : [...lab.tools, v], steps: lab.steps.map((x) => (x.id === step.id ? { ...x, tools: [...new Set([...x.tools, v])] } : x)) }, true);
                }}
              />
            </View>
          </View>}
          {check ? (
            <View style={{ gap: 4 }}>
              <Text style={s.th}>{step.kind === "gate" ? "Kiểm gì · đo được bằng máy, mỗi dòng một điều" : step.kind === "judge" ? "Tiêu chí chấm · có trọng số càng tốt" : "Bạn cần xem / quyết định gì"}</Text>
              <HowField value={step.how} onChange={(how) => set({ how })} placeholder={K.how} s={s} />
            </View>
          ) : <View style={{ gap: 4 }}>
            <Text style={s.th}>Cách làm</Text>
            <Segmented
              value={step.mode}
              color={COLOR}
              options={[
                { v: "fixed", text: "Cố định: làm đúng như ghi" },
                { v: "free", text: "Tự do: agent tự suy luận cách làm" },
              ]}
              onChange={(mode) => set({ mode }, true)}
              s={s}
            />
            <HowField
              value={step.how}
              onChange={(how) => set({ how })}
              placeholder={step.mode === "free" ? "Mục tiêu của bước, vd: texture sơn mờ giống concept, dùng app nào cũng được" : "Làm thế nào, thông số… gõ / để gọi skill"}
              s={s}
            />
          </View>}
          {step.kind === "judge" ? (
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Text style={s.th}>Ngưỡng qua</Text>
              <Segmented value={step.min} color={K.color} options={[5, 6, 7, 8, 9].map((n) => ({ v: n, text: `≥ ${n}đ` }))} onChange={(min) => set({ min }, true)} s={s} />
            </View>
          ) : null}
          <View style={[s.row, { flexWrap: "wrap" }]}>
            {step.kind === "review" ? null : (
              <>
                <Text style={s.th}>{check ? "Trượt thì quay lại sửa tối đa" : "Tự sửa tối đa"}</Text>
                <Segmented value={step.retries} color={check ? K.color : COLOR} options={[0, 1, 2, 3, 5].map((n) => ({ v: n, text: n ? `${n} lần` : "Không" }))} onChange={(retries) => set({ retries }, true)} s={s} />
                <View style={{ width: 10 }} />
              </>
            )}
            {step.kind === "step" ? <Chip mark="check" on={step.review} color="#F43F5E" text="Dừng cho tôi xem" onPress={() => set({ review: !step.review }, true)} s={s} /> : null}
            <View style={s.grow} />
            <IconButton icon="RotateCcw" label="Chạy lại từ bước này, dùng lại kết quả các bước trước" text="Chạy lại từ đây" tone={COLOR} onPress={() => onRerun(step.id)} s={s} />
          </View>
        </>
      )}

      {step.kind === "input" ? null : <View style={{ gap: 6 }}>
        <View style={s.row}>
          <Text style={s.th}>Kết quả các lượt chạy</Text>
          <Pill text={h.text} color={h.color} s={s} />
        </View>
        {mine.length ? (
          mine.map((r, i) => (
            <View key={i} style={[s.row, { alignItems: "flex-start" }]}>
              <Text style={{ color: STATUS[r.status].color, fontWeight: "800", width: 14 }}>{STATUS[r.status].mark}</Text>
              <View style={[s.grow, { gap: 2 }]}>
                <Text style={[s.text, { fontSize: 12 }]}>
                  <Text style={{ fontWeight: "700" }}>{label(r.run)}</Text> · {r.attempts} lần{r.score != null ? ` · ${r.score}đ` : ""}
                </Text>
                {r.note ? <Text style={[s.muted, { lineHeight: 16 }]}>{r.note}</Text> : null}
                {r.image ? (
                  <Text selectable style={[s.muted, { fontSize: 11 }]} numberOfLines={1}>
                    🖼 {r.image}
                  </Text>
                ) : null}
              </View>
              <Thumb path={r.image} size={46} />
            </View>
          ))
        ) : (
          <Text style={s.muted}>Chưa có lượt nào chạy qua {out ? "đầu ra" : "bước"} này.</Text>
        )}
      </View>}
    </View>
  );
}

// ---------- luật, độ chín, lịch sử ----------

const RULE = "#EAB308";

/** Luật & bài học: chat chốt được gì thì ghi vào đây; mọi lượt chạy và skill đều phải theo. */
function RulesBox({ lab, onChange, s }: { lab: Lab; onChange(l: Lab, now?: boolean): void; s: Styles }) {
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    onChange({ ...lab, rules: [...lab.rules, { id: uid(), text: v, at: new Date().toISOString(), by: "Bạn" }] }, true);
  };
  return (
    <View style={[s.card, { gap: 6, borderWidth: 1, borderColor: tint(RULE, 0.4) }]}>
      <View style={s.row}>
        <Text style={[s.strong, { color: RULE }]}>📜 Luật & bài học ({lab.rules.length})</Text>
        <Text style={[s.muted, s.grow, { fontSize: 11 }]}>Mỗi lần hỏng hay chốt cách làm, ghi một luật. Agent chạy workflow bắt buộc theo.</Text>
      </View>
      {lab.rules.map((r, i) => (
        <View key={r.id} style={[s.row, { alignItems: "flex-start" }]}>
          <Text style={[s.muted, { width: 18 }]}>{i + 1}.</Text>
          <TextInput
            style={[s.input, { paddingVertical: 3 }]}
            multiline
            value={r.text}
            onChangeText={(v) => onChange({ ...lab, rules: lab.rules.map((x) => (x.id === r.id ? { ...x, text: v } : x)) })}
          />
          <Text style={[s.muted, { fontSize: 10, width: 70 }]} numberOfLines={2}>
            {r.by}
          </Text>
          <IconButton icon="X" label="Xoá luật" tone="danger" onPress={() => onChange({ ...lab, rules: lab.rules.filter((x) => x.id !== r.id) }, true)} s={s} />
        </View>
      ))}
      <View style={s.row}>
        <TextInput
          style={[s.input, { paddingVertical: 4 }]}
          value={text}
          onChangeText={setText}
          onSubmitEditing={add}
          placeholder='vd: "Tripo luôn dùng multiview 4 ảnh, không dùng 1 ảnh" (Enter)'
          placeholderTextColor={s.c.foregroundMuted}
        />
        <IconButton icon="Plus" text="Thêm" label="Thêm luật" tone={RULE} disabled={!text.trim()} onPress={add} s={s} />
      </View>
    </View>
  );
}

/** Độ chín: workflow đã đủ mảnh để tự chạy "xịn" chưa, thiếu gì. */
function MaturityCard({ lab, heat, runs, s }: { lab: Lab; heat: Record<string, StepHeat>; runs: number; s: Styles }) {
  const m = maturity(lab, heat, runs);
  const [open, setOpen] = useState(false);
  const color = m.score >= 90 ? "#10B981" : m.score >= 65 ? "#06B6D4" : m.score >= 35 ? "#F59E0B" : "#94A3B8";
  const miss = m.items.filter((i) => !i.ok);
  return (
    <View style={[s.card, { gap: 6, borderWidth: 1, borderColor: tint(color, 0.45) }]}>
      <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)} style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={[s.strong, { color }]}>🏁 Độ chín: {m.level}</Text>
        <View style={{ flex: 1, minWidth: 80, height: 6, borderRadius: 3, backgroundColor: tint("#94A3B8", 0.2), overflow: "hidden" }}>
          <View style={{ width: `${m.score}%`, height: 6, backgroundColor: color }} />
        </View>
        <Text style={s.muted}>
          {m.items.length - miss.length}/{m.items.length} · {open ? "thu gọn" : miss.length ? `thiếu ${miss.length}, bấm để xem` : "xem"}
        </Text>
      </Pressable>
      {open
        ? m.items.map((i) => (
            <View key={i.id} style={[s.row, { alignItems: "flex-start" }]}>
              <Text style={{ width: 16, color: i.ok ? "#10B981" : s.c.foregroundMuted, fontWeight: "800" }}>{i.ok ? "✓" : "○"}</Text>
              <View style={[s.grow, { gap: 1 }]}>
                <Text style={[s.text, { fontSize: 12.5, fontWeight: "600", opacity: i.ok ? 0.7 : 1 }]}>{i.title}</Text>
                <Text style={[s.muted, { fontSize: 11 }]}>{i.why}</Text>
                {!i.ok && i.todo ? <Text style={{ color: KINDS.gate.color, fontSize: 11.5 }}>→ {i.todo}</Text> : null}
              </View>
            </View>
          ))
        : miss[0]
          ? <Text style={{ color: KINDS.gate.color, fontSize: 11.5 }}>Việc nên làm tiếp: {miss[0].title.toLowerCase()}{miss[0].todo ? ` — ${miss[0].todo}` : ""}</Text>
          : null}
    </View>
  );
}

/** Lịch sử sửa tree: ai sửa (bạn / chat nào), sửa gì; hoàn tác về bản trước một lần sửa. */
function ChangesBox({ lab, changes, s }: { lab: Lab; changes: LabOverview["changes"][string]; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const revert = useRpc(labRevertRpc);
  const [open, setOpen] = useState(false);
  const m = useMutation({
    mutationFn: (rev: number) => revert({ labId: lab.id, rev }),
    onSuccess: (r) => (qc.setQueryData(KEY, r), toast.show("Đã hoàn tác", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  if (!changes?.length) return null;
  const shown = open ? changes : changes.slice(0, 3);
  return (
    <View style={{ gap: 4 }}>
      <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)} style={s.row}>
        <Icon name="History" size={13} color={s.c.foregroundMuted} />
        <Text style={s.th}>Lịch sử sửa ({changes.length})</Text>
        <Text style={[s.muted, { fontSize: 11 }]}>{open ? "thu gọn" : changes.length > 3 ? "xem hết" : ""}</Text>
      </Pressable>
      {shown.map((c) => (
        <View key={`${c.rev}-${c.at}`} style={[s.row, { alignItems: "flex-start" }]}>
          <Text style={[s.muted, { fontSize: 11, width: 44 }]}>{new Date(c.at).toLocaleTimeString().slice(0, 5)}</Text>
          <Text style={[s.text, s.grow, { fontSize: 12 }]}>
            <Text style={{ fontWeight: "700", color: c.by.startsWith("chat") ? "#EC4899" : s.c.foreground }}>{c.by}</Text>: {c.summary}
          </Text>
          <IconButton icon="Undo2" label="Trả tree về như trước lần sửa này" disabled={m.isPending} onPress={() => m.mutate(c.rev)} s={s} />
        </View>
      ))}
    </View>
  );
}

// ---------- runs ----------

function RunRow({ run, lab, results, onOpen, onPromote, s }: { run: LabRun; lab: Lab; results: StepResult[]; onOpen(): void; onPromote(): void; s: Styles }) {
  const qc = useQueryClient();
  const scoreRpc = useRpc(labScoreRpc);
  const reveal = useReveal();
  const [score, setScore] = useState(run.score != null ? String(run.score) : "");
  const [comment, setComment] = useState(run.comment);
  const toast = useToast();
  /** Điểm hợp lệ 0-10 (làm tròn 1 chữ số), sai định dạng = bỏ trống. */
  const parsed = (() => {
    const n = Number.parseFloat(score);
    return score.trim() && Number.isFinite(n) ? Math.round(Math.min(10, Math.max(0, n)) * 10) / 10 : null;
  })();
  const save = useMutation({
    mutationFn: () => scoreRpc({ runId: run.id, score: parsed, comment }),
    onSuccess: (d) => {
      qc.setQueryData(KEY, d);
      setScore(parsed != null ? String(parsed) : "");
    },
    onError: (e) => toast.error(errText(e)),
  });
  // Chỉ gửi khi có thay đổi thật.
  const saveIfChanged = () => {
    if (parsed !== run.score || comment !== run.comment) save.mutate();
  };
  const path = flowTo(lab, run.leaf);
  const last = new Map<string, StepResult>();
  for (const r of results) last.set(r.step, r);
  const finalImg = [...results].reverse().find((r) => r.image)?.image ?? null;
  return (
    <View style={[s.card, { gap: 6 }]}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.strong}>{run.label}</Text>
        <Text style={s.muted}>{new Date(run.at).toLocaleString()}</Text>
        {run.from ? <Pill text={`chạy lại từ "${lab.steps.find((x) => x.id === run.from)?.title ?? run.from}"`} color={COLOR} s={s} /> : null}
        <View style={s.grow} />
        <IconButton icon="MessageSquare" label="Mở chat của lượt này" text="Mở chat" tone={COLOR} onPress={onOpen} s={s} />
        <IconButton icon="Landmark" label="Biến nhánh này thành kiến trúc" text="Thành kiến trúc" tone="#06B6D4" onPress={onPromote} s={s} />
      </View>
      {/* Dải từng bước: nhìn là thấy hỏng ở đâu. */}
      <View style={[s.row, { gap: 3, flexWrap: "wrap" }]}>
        {path.map((p, i) => {
          const r = last.get(p.id);
          const st = r ? STATUS[r.status] : null;
          return (
            <View key={p.id} style={[s.row, { gap: 3 }]}>
              {i ? <Text style={s.muted}>›</Text> : null}
              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: tint(st?.color ?? "#94A3B8", 0.16) }}>
                <Text style={{ color: st?.color ?? s.c.foregroundMuted, fontSize: 11, fontWeight: "600" }} numberOfLines={1}>
                  {st?.mark ?? "·"} {p.title}
                  {r?.score != null ? ` ${r.score}` : ""}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
      <View style={[s.row, { alignItems: "flex-start" }]}>
        <View style={[s.grow, { gap: 6 }]}>
          <View style={s.row}>
            <Text style={s.th}>Bạn chấm</Text>
            <TextInput
              style={[s.input, { flex: 0, width: 52, textAlign: "center" }]}
              value={score}
              onChangeText={(v) => setScore(v.replace(/[^0-9.]/g, "").slice(0, 4))}
              placeholder="1-10"
              placeholderTextColor={s.c.foregroundMuted}
              onBlur={saveIfChanged}
            />
            <TextInput style={s.input} value={comment} onChangeText={setComment} placeholder="Nhận xét của bạn" placeholderTextColor={s.c.foregroundMuted} onBlur={saveIfChanged} />
          </View>
          <Pressable accessibilityRole="link" accessibilityLabel="Mở thư mục kết quả lượt này" onPress={() => reveal(run.dir)} style={[s.row, { gap: 4 }]}>
            <Text style={[s.muted, { fontSize: 11 }]} numberOfLines={1}>
              📁 {run.dir}
            </Text>
          </Pressable>
        </View>
        <Thumb path={finalImg} size={60} />
      </View>
    </View>
  );
}

// ---------- run box ----------

/** Một khung cho "làm gì": mục tiêu/ý tưởng, có concept gốc không (hỏi trong chat), project gán vào, và nơi lưu kết quả. */
function BriefBox({
  lab,
  outDir: serverOut,
  projects,
  onChange,
  onMove,
  s,
}: {
  lab: Lab;
  outDir: string;
  projects: { name: string; path: string }[];
  onChange(l: Lab, now?: boolean): void;
  onMove(project: string): void;
  s: Styles;
}) {
  const reveal = useReveal();
  // Tính ngay trên máy theo bản nháp để đổi project/chế độ là thấy liền; chưa gán project thì lấy đường dẫn server báo.
  const sep = serverOut.includes("\\") ? "\\" : "/";
  const outDir = lab.dirMode === "custom" && lab.dir.trim() ? lab.dir.trim() : lab.project ? `${lab.project.replace(/[\\/]+$/, "")}${sep}output` : serverOut;
  const proj = projects.find((p) => p.path === lab.project);
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(COLOR, 0.3) }]}>
      <View style={{ gap: 3 }}>
        <Text style={s.th}>
          Mục tiêu / ý tưởng <Text style={{ fontWeight: "400" }}>· asset cần làm và thế nào là đạt</Text>
        </Text>
        <TextInput
          style={[s.input, { minHeight: 44, textAlignVertical: "top" }]}
          multiline
          value={lab.goal}
          onChangeText={(goal) => onChange({ ...lab, goal })}
          placeholder="vd: Xe pháo sci-fi midpoly vẽ tay, sơn mờ, bánh và nòng tách riêng, chạy được trong Unity"
          placeholderTextColor={s.c.foregroundMuted}
        />
      </View>

      <View style={{ gap: 3 }}>
        <Text style={s.th}>
          Tiêu chí hoàn thành <Text style={{ fontWeight: "400" }}>· mỗi dòng một điều đo được, đầu ra phải đạt hết</Text>
        </Text>
        <TextInput
          style={[s.input, { minHeight: 56, textAlignVertical: "top" }]}
          multiline
          value={lab.done}
          onChangeText={(done) => onChange({ ...lab, done })}
          placeholder={"vd:\n≤ 8000 tris, UV không chồng, texel density đều\nChấm khớp concept ≥ 8/10 (Codex chấm)\nUnity console 0 lỗi, pivot bánh đúng trục"}
          placeholderTextColor={s.c.foregroundMuted}
        />
      </View>

      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Chip mark="check" on={lab.concept} color={IN} text="Có ảnh concept gốc" onPress={() => onChange({ ...lab, concept: !lab.concept }, true)} s={s} />
        <Text style={[s.muted, { flexShrink: 1 }]}>
          {lab.concept ? "Mỗi chat chạy thử sẽ hỏi bạn gửi ảnh concept gốc trước khi làm." : "Không có concept: làm từ ý tưởng ở trên (bước Concept trong đồ thị sẽ vẽ, nếu có)."}
        </Text>
      </View>

      <View style={{ gap: 4 }}>
        <Text style={s.th}>Thư mục kết quả</Text>
        <Segmented
          value={lab.dirMode}
          color={COLOR}
          options={[
            { v: "auto", text: 'Tự động: thư mục "output" của project (gán ở bảng Project)' },
            { v: "custom", text: "Tự chọn thư mục" },
          ]}
          onChange={(dirMode) => onChange({ ...lab, dirMode }, true)}
          s={s}
        />
        {lab.dirMode === "custom" ? (
          <PathField label="Thư mục" hint="mỗi lượt chạy một thư mục con" value={lab.dir} placeholder="vd: E:/Projects/Xe/ket_qua" onChange={(dir) => onChange({ ...lab, dir })} s={s} />
        ) : null}
      </View>
    </View>
  );
}

function RunBox({
  lab,
  picked,
  rerun,
  runs,
  providers,
  outDir,
  onClear,
  onPickAll,
  onStarted,
  s,
}: {
  lab: Lab;
  picked: string[];
  rerun: string | null;
  runs: LabRun[];
  providers: string[];
  outDir: string;
  onClear(): void;
  onPickAll(): void;
  onStarted(ids: string[]): void;
  s: Styles;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const runRpc = useRpc(labRunRpc);
  const previewRpc = useRpc(labPreviewRpc);
  const [provider, setProvider] = useState(providers[0] ?? "claude-api/claude-opus");
  const [preview, setPreview] = useState<string | null>(null);
  // Chạy lại từ một bước: lượt mới tiếp nối lượt gần nhất đã đi qua bước đó.
  const reuse = rerun ? runs.find((r) => flowTo(lab, r.leaf).some((p) => p.id === rerun)) ?? null : null;
  const leaves = rerun
    ? picked.length
      ? picked
      : outputsOf(lab.steps)
          .filter((l) => flowTo(lab, l.id).some((p) => p.id === rerun))
          .map((l) => l.id)
    : picked;
  const m = useMutation({
    mutationFn: () => runRpc({ labId: lab.id, leaves, input: "", provider, from: rerun, reuse: reuse?.id ?? null }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r.overview);
      toast.show(`Đã mở ${r.agentIds.length} chat chạy thử`, { variant: "success" });
      onStarted(r.agentIds);
    },
    onError: (e) => toast.error(errText(e)),
  });
  const look = useMutation({ mutationFn: () => previewRpc({ labId: lab.id, leaf: leaves[0] }), onSuccess: (r) => setPreview(r.prompt), onError: (e) => toast.error(errText(e)) });
  const names = leaves.map((id) => lab.steps.find((x) => x.id === id)?.title ?? id);
  return (
    <View style={[s.card, { gap: 8, borderWidth: 1, borderColor: tint(COLOR, 0.4) }]}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.strong}>{rerun ? `Chạy lại từ "${lab.steps.find((x) => x.id === rerun)?.title}"` : "Chạy thử song song"}</Text>
        <Text style={s.muted}>{leaves.length ? `${leaves.length} đầu ra: ${names.join(", ")}` : "Tích ô ☐ cạnh các hộp 🎯 đầu ra để chọn"}</Text>
        <View style={s.grow} />
        {!rerun && !leaves.length && outputsOf(lab.steps).length ? <IconButton icon="CheckSquare" label="Chọn mọi đầu ra" text="Chọn tất cả" tone={COLOR} onPress={onPickAll} s={s} /> : null}
        {leaves.length || rerun ? <IconButton icon="X" label="Bỏ chọn" text="Bỏ chọn" onPress={onClear} s={s} /> : null}
      </View>
      {rerun ? (
        <Text style={s.muted}>
          {reuse ? `Các bước trước dùng lại kết quả của "${reuse.label}" (${reuse.dir}).` : "Chưa có lượt nào đi qua bước này: sẽ chạy từ đầu."}
        </Text>
      ) : null}
      {/* Không nhập đường dẫn ở đây nữa: concept hỏi trong chat, nơi lưu lấy từ khung Mục tiêu ở trên. */}
      <Text style={[s.muted, { fontSize: 11 }]} numberOfLines={2}>
        {lab.concept ? "📥 Mỗi chat sẽ hỏi bạn ảnh concept gốc trước khi làm" : "📥 Làm từ ý tưởng, không có concept gốc"}
      </Text>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.th}>Chạy bằng</Text>
        {providers.map((p) => (
          <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: provider === p }} onPress={() => setProvider(p)} style={[s.chip, provider === p ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
            <Text style={provider === p ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{p}</Text>
          </Pressable>
        ))}
        <View style={s.grow} />
        <IconButton icon="FileText" label="Xem hướng dẫn agent sẽ nhận" text="Xem" disabled={!leaves.length} onPress={() => look.mutate()} s={s} />
        <ZoneButton label={m.isPending ? "Đang mở…" : `Chạy ${leaves.length || ""} kết quả`} icon="Play" color={COLOR} disabled={!leaves.length || m.isPending} onPress={() => m.mutate()} s={s} />
      </View>
      <Modal title="Hướng dẫn agent sẽ nhận" open={preview != null} onOpenChange={(o) => !o && setPreview(null)}>
        <Modal.Content>
          <Text selectable style={[s.text, { fontSize: 12, lineHeight: 18 }]}>
            {preview}
          </Text>
        </Modal.Content>
      </Modal>
    </View>
  );
}

// ---------- modals ----------

function NewLab({ open, onClose, onCreated, s }: { open: boolean; onClose(): void; onCreated(id: string): void; s: Styles }) {
  const qc = useQueryClient();
  const create = useRpc(labCreateRpc);
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState<string>("blank");
  const m = useMutation({
    mutationFn: () => create({ name, template: tpl }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r.overview);
      onCreated(r.id);
      onClose();
      setName("");
    },
  });
  return (
    <Modal title="Thử nghiệm mới" open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content>
        <TextInput style={s.input} value={name} onChangeText={setName} placeholder="Tên, vd: Xe pháo xe03" placeholderTextColor={s.c.foregroundMuted} />
        <Text style={s.th}>Bắt đầu từ</Text>
        <View style={s.wrap}>
          {LAB_TEMPLATES.map((t) => (
            <Pressable key={t.id} accessibilityRole="button" onPress={() => setTpl(t.id)} style={[s.chip, tpl === t.id ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
              <Text style={tpl === t.id ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{t.label}</Text>
            </Pressable>
          ))}
        </View>
        {m.error ? <Text style={s.error}>{errText(m.error)}</Text> : null}
        <ModalActions onCancel={onClose} confirm="Tạo" onConfirm={() => m.mutate()} busy={m.isPending} s={s} />
      </Modal.Content>
    </Modal>
  );
}

function PromoteModal({ lab, leaf, onClose, onDone, s }: { lab: Lab; leaf: string | null; onClose(): void; onDone(archId: string): void; s: Styles }) {
  const promoteRpc = useRpc(labPromoteRpc);
  const qc = useQueryClient();
  const tail = leaf ? lab.steps.find((x) => x.id === leaf) : undefined;
  const [name, setName] = useState("");
  useEffect(() => setName(tail ? `${lab.name} · ${tail.title}` : ""), [leaf]);
  const m = useMutation({
    mutationFn: () => promoteRpc({ labId: lab.id, leaf: leaf!, name }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["kmq", "architecture"] });
      onDone(r.archId);
    },
  });
  return (
    <Modal title="Biến nhánh thành kiến trúc" open={leaf != null} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content>
        <Text style={s.text}>
          Các hộp dẫn tới đầu ra "{tail?.title}" thành khối, giữ nguyên dây nối và vị trí. Sau đó bạn thêm cổng kiểm và ngưỡng ở tab Kiến trúc.
        </Text>
        <TextInput style={s.input} value={name} onChangeText={setName} placeholderTextColor={s.c.foregroundMuted} />
        {m.error ? <Text style={s.error}>{errText(m.error)}</Text> : null}
        <ModalActions onCancel={onClose} confirm="Tạo kiến trúc" onConfirm={() => m.mutate()} busy={m.isPending} s={s} />
      </Modal.Content>
    </Modal>
  );
}


// ---------- bàn làm việc của một tree (dùng ở tab Thử nghiệm và bảng rời cạnh chat) ----------

/** Theo dõi agent của một lượt chạy: báo lên khi nó đang chạy (không vẽ gì). */
function RunWatch({ agentId, onBusy }: { agentId: string; onBusy(busy: boolean): void }) {
  const busy = useAgent(agentId, (a) => a.status === "running" || a.status === "initializing");
  useEffect(() => {
    onBusy(!!busy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  return null;
}

export function LabWorkbench({
  d,
  current,
  s,
  navigation,
  panel = false,
  onPromoted,
  onDeleted,
}: {
  d: LabOverview;
  current: Lab;
  s: Styles;
  navigation?: Navigation;
  /** Bảng rời cạnh chat: gọn hơn (ẩn phần chạy thử dài). */
  panel?: boolean;
  onPromoted?(archId: string): void;
  onDeleted?(): void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const deleteRpc = useRpc(labDeleteRpc);
  const { draft, setDraft, change, undo, cancel, saving, remoteAt } = useLabDraft(current);
  const [selected, setSelected] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rerun, setRerun] = useState<string | null>(null);
  const [promoteLeaf, setPromoteLeaf] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setSelected(null);
    setPicked(new Set());
    setRerun(null);
  }, [current.id]);

  const remove = useMutation({
    mutationFn: (id: string) => {
      // Huỷ lần lưu đang chờ, kẻo nó tới sau và ghi lại thử nghiệm vừa xoá.
      cancel();
      return deleteRpc({ id });
    },
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setConfirmDelete(false);
      onDeleted?.();
    },
  });
  const moveRpc = useRpc(labMoveRpc);
  const moveLab = useMutation({
    mutationFn: (v: { labId: string; project: string }) => moveRpc(v),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: (e) => toast.error(errText(e)),
  });
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // Ctrl/⌘+Z hoàn tác, Ctrl/⌘+Shift+Z hoặc Ctrl+Y làm lại. Đang gõ trong ô chữ thì để ô chữ tự xử lý.
  const undoRef = useRef(undo);
  undoRef.current = undo;
  useEffect(() => {
    const w = (globalThis as { window?: { addEventListener(t: string, f: (e: KeyLike) => void): void; removeEventListener(t: string, f: (e: KeyLike) => void): void } }).window;
    type KeyLike = { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; preventDefault(): void; target?: { tagName?: string; isContentEditable?: boolean } };
    if (!w) return;
    const onKey = (e: KeyLike) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
      const k = e.key.toLowerCase();
      if (k === "z" || k === "y") {
        e.preventDefault();
        const l = undoRef.current(k === "z" && !e.shiftKey);
        // Hộp đang chọn đã biến mất sau hoàn tác thì bỏ chọn.
        if (l && selectedRef.current && !l.steps.some((x) => x.id === selectedRef.current)) setSelected(null);
      }
    };
    w.addEventListener("keydown", onKey);
    return () => w.removeEventListener("keydown", onKey);
  }, []);

  const heat = d.heat[current.id] || {};
  const runs = useMemo(() => d.runs.filter((r) => r.labId === current.id), [d, current.id]);
  // Lượt nào còn đang chạy (agent đang làm) → vẽ tiến độ lên đồ thị, hỏi kết quả dày hơn.
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const watched = runs.slice(0, 8);
  const anyBusy = watched.some((r) => busy[r.id]);
  useEffect(() => {
    if (!anyBusy) return;
    const t = setInterval(() => void qc.invalidateQueries({ queryKey: KEY, exact: true }), 3_000);
    return () => clearInterval(t);
  }, [anyBusy, qc]);
  const allResults = useMemo(() => runs.flatMap((r) => d.results[r.id] ?? []), [runs, d]);
  // Nút thắt: bước có tỉ lệ hỏng cao nhất trong những bước đã chạy.
  const bottleneck = useMemo(() => {
    let best: { id: string; w: number } | null = null;
    for (const [id, h] of Object.entries(heat)) {
      const w = heatOf(h).weak;
      if (w > 0 && (!best || w > best.w)) best = { id, w };
    }
    return best?.id ?? null;
  }, [heat]);
  // Chat vừa sửa tree: chớp viền vài giây cho dễ thấy.
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!remoteAt) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 2500);
    return () => clearTimeout(t);
  }, [remoteAt]);

  if (!draft || draft.id !== current.id) return <Text style={s.muted}>Đang tải…</Text>;
  const step = draft.steps.find((x) => x.id === selected) ?? null;
  const outputs = outputsOf(draft.steps);
  const changes = d.changes[draft.id] ?? [];
  const lastChat = changes.find((c) => c.by.startsWith("chat"));

  return (
    <View style={{ gap: 12 }}>
      <View style={s.row}>
        <TextInput style={[s.input, { flex: 0, width: 46, textAlign: "center" }]} value={draft.icon} onChangeText={(icon) => change({ ...draft, icon })} />
        <TextInput style={[s.input, { fontWeight: "600" }]} value={draft.name} onChangeText={(name) => change({ ...draft, name })} />
        {saving ? <Text style={s.muted}>Đang lưu…</Text> : null}
        <IconButton icon="Trash2" label="Xoá thử nghiệm" tone="danger" onPress={() => setConfirmDelete(true)} s={s} />
      </View>
      <MaturityCard lab={draft} heat={heat} runs={runs.length} s={s} />
      <BriefBox
        lab={draft}
        outDir={d.outDirs[draft.id] ?? ""}
        projects={d.projects}
        onChange={change}
        onMove={(project) => {
          setDraft((dr) => (dr ? { ...dr, project } : dr));
          moveLab.mutate({ labId: draft.id, project });
        }}
        s={s}
      />
      {panel ? null : (
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: !!draft.skill }}
            onPress={() => change({ ...draft, skill: draft.skill ? "" : skillSlug(draft.name) }, true)}
            style={[s.chip, draft.skill ? { backgroundColor: "#EC4899", borderColor: "#EC4899" } : null]}
          >
            <Text style={draft.skill ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>✨ Gọi trong chat như skill</Text>
          </Pressable>
          {draft.skill ? (
            <>
              <Text style={s.muted}>/</Text>
              <TextInput style={[s.input, { maxWidth: 240 }]} value={draft.skill} onChangeText={(v) => change({ ...draft, skill: v.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} />
              <Text style={s.muted}>mọi chat Claude/Codex mới đều gọi được</Text>
            </>
          ) : null}
        </View>
      )}

      {/* Đồ thị và ô Nhờ AI chung một khung: AI sửa chính đồ thị này. */}
      <View style={[s.card, { gap: 8, borderWidth: flash ? 2 : 1, borderColor: flash ? "#EC4899" : tint(COLOR, 0.3) }]}>
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Text style={s.strong}>🧩 Đồ thị thử nghiệm</Text>
          <Pill text={`${outputs.length} đầu ra = ${outputs.length} kết quả sẽ thử`} color={OUT} s={s} />
          {flash && lastChat ? <Pill text={`✨ ${lastChat.by} vừa sửa: ${lastChat.summary.slice(0, 60)}`} color="#EC4899" s={s} /> : null}
          <View style={s.grow} />
          {(["gate", "judge", "review"] as const).map((k) => (
            <Text key={k} style={{ color: KINDS[k].color, fontSize: 11, fontWeight: "700" }}>
              {KINDS[k].icon} {KINDS[k].label}
            </Text>
          ))}
          <Text style={s.muted}>│</Text>
          {(["ok", "retry", "fail"] as const).map((k) => (
            <Text key={k} style={{ color: STATUS[k].color, fontSize: 11, fontWeight: "600" }}>
              ● {STATUS[k].label}
            </Text>
          ))}
          <Text style={{ color: "#94A3B8", fontSize: 11 }}>● chưa chạy</Text>
        </View>

        {watched.map((r) => (
          <RunWatch key={r.id} agentId={r.agentId} onBusy={(b) => setBusy((m) => (!!m[r.id] === b ? m : { ...m, [r.id]: b }))} />
        ))}
        <GraphEditor
          lab={draft}
          inspector={
            step ? (
              <StepInspector
                lab={draft}
                step={step}
                heat={heat[step.id]}
                results={allResults}
                runs={runs}
                onChange={change}
                onSelect={setSelected}
                onRerun={(id) => setRerun(id)}
                agents={d.agents.length ? d.agents : AGENTS}
                s={s}
              />
            ) : null
          }
          heat={heat}
          heatOf={heatOf}
          selected={selected}
          bottleneck={bottleneck}
          picked={picked}
          onSelect={setSelected}
          onChange={change}
          onPick={(id) => {
            const next = new Set(picked);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            setPicked(next);
          }}
          s={s}
        />
        <Text style={[s.muted, { fontSize: 11 }]}>Bấm một hộp để mở bảng thông tin bên phải. Kéo hộp sẽ hút thẳng hàng với hộp khác (vạch hồng); mũi tên nhích hộp. Chuột phải lên một hộp → chèn 🚦 cổng kiểm / ⚖️ chấm điểm / 👤 người duyệt ngay sau nó.</Text>
        <ChangesBox lab={draft} changes={changes} s={s} />
        <AiBox lab={draft} onApply={(l) => change(l, true)} s={s} />
      </View>

      <RulesBox lab={draft} onChange={change} s={s} />

      <RunBox
        lab={draft}
        picked={[...picked]}
        rerun={rerun}
        runs={runs}
        providers={d.providers}
        outDir={d.outDirs[draft.id] ?? ""}
        onPickAll={() => setPicked(new Set(outputs.map((o) => o.id)))}
        onClear={() => {
          setPicked(new Set());
          setRerun(null);
        }}
        onStarted={(ids) => {
          setPicked(new Set());
          setRerun(null);
          if (ids[0]) navigation?.openAgent({ agentId: ids[0] });
        }}
        s={s}
      />

      {runs.length ? (
        <View style={{ gap: 8 }}>
          <Text style={s.th}>Các lượt đã chạy ({runs.length})</Text>
          {runs.slice(0, panel ? 4 : 12).map((r) => (
            <RunRow
              key={r.id}
              run={r}
              lab={draft}
              results={d.results[r.id] ?? []}
              onOpen={() => navigation?.openAgent({ agentId: r.agentId })}
              onPromote={() => setPromoteLeaf(r.leaf)}
              s={s}
            />
          ))}
        </View>
      ) : null}
      <PromoteModal
        lab={draft}
        leaf={promoteLeaf}
        onClose={() => setPromoteLeaf(null)}
        onDone={(archId) => {
          setPromoteLeaf(null);
          toast.show("Đã tạo kiến trúc từ nhánh", { variant: "success" });
          onPromoted?.(archId);
        }}
        s={s}
      />
      <Modal title="Xoá thử nghiệm?" open={confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(false)}>
        <Modal.Content>
          <Text style={s.text}>Xoá "{current.name}" cùng các lượt chạy đã ghi. Lịch sử chat và file kết quả vẫn còn.</Text>
          <ModalActions onCancel={() => setConfirmDelete(false)} confirm="Xoá" danger busy={remove.isPending} onConfirm={() => remove.mutate(current.id)} s={s} />
        </Modal.Content>
      </Modal>
    </View>
  );
}

export function NewLabButton({ onCreated, s }: { onCreated(id: string): void; s: Styles }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ZoneButton label="Thử nghiệm mới" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />
      <NewLab open={adding} onClose={() => setAdding(false)} onCreated={onCreated} s={s} />
    </>
  );
}

// ---------- tab ----------

export function LabTab({ theme, compact, navigation, onPromoted }: { theme: PluginTheme; compact: boolean; navigation?: Navigation; onPromoted(archId: string): void }) {
  const s = useStyles(theme, compact);
  const q = useLab();
  const d: LabOverview | undefined = q.data;
  const [currentId, setCurrentId] = useState<string | null>(null);
  if (q.error) return <Text style={s.error}>{errText(q.error)}</Text>;
  if (!d) return <Text style={s.muted}>Đang tải…</Text>;
  const current = d.labs.find((l) => l.id === currentId) ?? d.labs[0] ?? null;

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Thử nghiệm workflow"
        color={COLOR}
        count={d.labs.length}
        hint="Tìm cách làm khả thi trước khi xây kiến trúc. Đặt hộp tự do trên canvas và nối dây từ nốt phải sang nốt trái. Một hộp nối ra 2 hộp = rẽ nhánh (thử 2 cách); 2 hộp nối vào 1 hộp = 2 việc trước chạy song song. Hộp 📥 Đầu vào có sẵn; mỗi hộp 🎯 Đầu ra là một kết quả sẽ chạy thử. Hộp kiểm: 🚦 cổng kiểm bằng máy, ⚖️ chấm điểm bởi agent khác, 👤 người duyệt. Mở bảng Test tree cạnh chat để chat sửa tree realtime khi bạn bảo. Màu là bản đồ điểm yếu: xanh ổn, vàng phải sửa nhiều, đỏ hay hỏng, 🔥 nút thắt."
        right={<NewLabButton onCreated={(id) => setCurrentId(id)} s={s} />}
        s={s}
      >
        {d.labs.length ? (
          <View style={s.wrap}>
            {d.labs.map((l) => {
              const on = current?.id === l.id;
              return (
                <Pressable key={l.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setCurrentId(l.id)} style={[s.chip, on ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
                  <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>
                    {l.icon} {l.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <Text style={s.muted}>Chưa có thử nghiệm. Bấm "Thử nghiệm mới", chọn mẫu "3 option xe02" để xem ngay cây có kết quả thật.</Text>
        )}
        {current ? <LabWorkbench d={d} current={current} s={s} navigation={navigation} onPromoted={onPromoted} onDeleted={() => setCurrentId(null)} /> : null}
      </Section>
    </View>
  );
}
