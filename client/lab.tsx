// Work tree: canvas hộp + dây, bảng thông tin từng loại hộp, thanh chặng, bài học.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, Text, TextInput, View } from "react-native";
import {
  AGENTS,
  goalOf,
  goalsInOrder,
  goalState,
  isReady,
  KINDS,
  labCloneRpc,
  labDeleteRpc,
  labGateRpc,
  labHumanDoneRpc,
  labLockRpc,
  labMoveRpc,
  labOverviewRpc,
  labRevealRpc,
  labRevertRpc,
  labRevsRpc,
  labRunRpc,
  labSaveRpc,
  labSetProjectRpc,
  labVoteRpc,
  RULE_STATUS,
  skillRefs,
  stageOf,
  WHO,
  type GateResult,
  type Lab,
  type LabOverview,
  type LabRule,
  type LabStep,
  archiveRound,
  labApproveRpc,
  lockedGoals,
  pendLines,
  verName,
  versionOf,
} from "../shared/lab";
import { skillsOverviewRpc } from "../shared/skills";
import { COLOR, GraphEditor, TOOL, uid } from "./labgraph";
import { tint, type Styles } from "./styles";
import { IconButton, ModalActions, Pill, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];
export const KEY = ["kmq", "lab"];

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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

const STALE_PREFIX = "Work tree vừa được chat sửa";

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

const GATE_EXAMPLES = [
  { label: "Hàm Python trong Blender", cmd: "{blender} -b {file} --python {kmq}/blender/kmq_gate.py -- library/xelan_stp_spec/xelan_gate.py run_gate '{\"spec_path\": \"library/xelan_stp_spec/xelan_stp_spec.json\"}'" },
  { label: "Lint mesh/UV có sẵn", cmd: "{blender} -b {file} --python {kmq}/blender/mesh_lint.py -- {kmq}/profiles/midpoly_handpaint.json" },
  { label: "Lệnh bất kỳ (mã thoát 0 = qua)", cmd: "python scripts/check.py {file}" },
];

/** Cổng kiểm thật: lệnh server tự chạy, chạy thử trên một file, lịch sử chạy. */
function GateCommand({ lab, step, onChange, s }: { lab: Lab; step: LabStep; onChange(patch: Partial<LabStep>, now?: boolean): void; s: Styles }) {
  const K = KINDS.check;
  const qc = useQueryClient();
  const toast = useToast();
  const gate = useRpc(labGateRpc);
  const ov = useLab().data;
  const hist: GateResult[] = ov?.gates?.[lab.id]?.[step.id] ?? [];
  const [file, setFile] = useState(hist[0]?.file ?? "");
  const [open, setOpen] = useState<number | null>(null);
  const m = useMutation({
    mutationFn: () => gate({ labId: lab.id, stepId: step.id, file: file.trim() }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r.overview);
      setOpen(0);
      toast.show(r.result.passed ? "Kiểm qua ✓" : "Kiểm trượt ✗", { variant: r.result.passed ? "success" : "error" });
    },
    onError: (e) => toast.error(errText(e)),
  });
  const needsFile = step.command.includes("{file}");
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.th}>Lệnh máy chạy · server tự chạy, agent không tự chấm được. Mỗi dòng một lệnh, tất cả phải qua</Text>
      <TextInput
        style={[s.input, { minHeight: 52, textAlignVertical: "top", fontFamily: "monospace", fontSize: 12 }]}
        multiline
        value={step.command}
        onChangeText={(command) => onChange({ command })}
        placeholder="vd: {blender} -b {file} --python {kmq}/blender/kmq_gate.py -- library/xx_gate.py run_gate"
        placeholderTextColor={s.c.foregroundMuted}
      />
      <Text style={[s.muted, { fontSize: 11 }]}>
        Biến: {"{file}"} file đang kiểm · {"{project}"} gốc project (lệnh chạy ở đây, đường dẫn tương đối tính từ đây) · {"{out}"} thư mục kết quả · {"{blender}"} · {"{kmq}"} thư mục gates của KMQ. Qua khi mã thoát 0, hoặc theo dòng KMQ_GATE{"{json}"} script in ra.
      </Text>
      {!step.command.trim() ? (
        <View style={s.wrap}>
          {GATE_EXAMPLES.map((g) => (
            <Chip key={g.label} on={false} color={K.color} text={`+ ${g.label}`} onPress={() => onChange({ command: g.cmd }, true)} s={s} />
          ))}
        </View>
      ) : (
        <View style={s.row}>
          {needsFile ? (
            <TextInput
              style={[s.input, { paddingVertical: 4 }]}
              value={file}
              onChangeText={setFile}
              placeholder="File để chạy thử ({file}), vd output/.../work.blend"
              placeholderTextColor={s.c.foregroundMuted}
            />
          ) : (
            <View style={s.grow} />
          )}
          <IconButton icon="Play" label="Chạy thử cổng ngay" text={m.isPending ? "Đang chạy…" : "Chạy thử"} tone={K.color} onPress={() => !m.isPending && m.mutate()} s={s} />
        </View>
      )}
      {hist.length ? (
        <View style={{ gap: 3 }}>
          <Text style={s.th}>Máy đã chạy</Text>
          {hist.slice(0, 5).map((g, i) => (
            <Pressable key={i} onPress={() => setOpen(open === i ? null : i)} style={{ gap: 2 }}>
              <Text style={[s.text, { fontSize: 12 }]}>
                <Text style={{ color: g.passed ? "#10B981" : "#EF4444", fontWeight: "800" }}>{g.passed ? "✓ QUA" : "✗ TRƯỢT"}</Text>
                {`  ${g.by} · lần ${g.attempt} · ${g.at.slice(5, 16).replace("T", " ")}`}
              </Text>
              <Text style={[s.muted, { fontSize: 11 }]} numberOfLines={open === i ? undefined : 2}>{g.summary}</Text>
              {open === i && g.raw ? (
                <Text selectable style={[s.muted, { fontSize: 10, fontFamily: "monospace" }]}>{g.raw.slice(-1500)}</Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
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

// ---------- bảng thông tin hộp ----------

/** File + ảnh + ghi chú kết quả của một hộp, có nút mở thư mục. */
function ResultBlock({ step, s }: { step: LabStep; s: Styles }) {
  const reveal = useReveal();
  if (!step.file && !step.image && !step.note) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.th}>Kết quả{step.at ? ` · ${step.at.slice(5, 16).replace("T", " ")}` : ""}</Text>
      {step.note ? <Text style={[s.text, { fontSize: 12, lineHeight: 17 }]}>{step.note}</Text> : null}
      {[step.file, step.image].filter(Boolean).map((p) => (
        <View key={p} style={s.row}>
          <Text selectable style={[s.muted, s.grow, { fontSize: 11 }]} numberOfLines={1}>
            {p === step.image ? "🖼" : "📄"} {p}
          </Text>
          <IconButton icon="FolderOpen" label="Mở thư mục chứa file" onPress={() => reveal(p)} s={s} />
        </View>
      ))}
      <Thumb path={step.image || null} size={90} />
    </View>
  );
}

/** Danh sách chip chọn một hộp (dùng cho A/B của ⚖️ và "từ cách thử" của 🔒). */
function BoxPick({ options, value, color, onPick, s }: { options: LabStep[]; value: string; color: string; onPick(id: string): void; s: Styles }) {
  if (!options.length) return <Text style={s.muted}>Chưa có hộp phù hợp trong chặng này.</Text>;
  return (
    <View style={s.wrap}>
      {options.map((o) => (
        <Chip key={o.id} on={value === o.id} color={color} text={`${KINDS[o.kind].icon} ${o.title.slice(0, 32)}`} onPress={() => onPick(value === o.id ? "" : o.id)} s={s} />
      ))}
    </View>
  );
}

/** Chat đề xuất đổi tiêu chí đã có: hiện cũ → mới, bạn bấm Đồng ý / Không. */
function PendBlock({ lab, step, s }: { lab: Lab; step: LabStep; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const approveRpc = useRpc(labApproveRpc);
  const [why, setWhy] = useState("");
  const m = useMutation({
    mutationFn: (ok: boolean) => approveRpc({ labId: lab.id, stepId: step.id, ok, why }),
    onSuccess: (r, ok) => (qc.setQueryData(KEY, r), setWhy(""), toast.show(ok ? "Đã áp và báo chat" : "Đã bỏ đề xuất và báo chat", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  if (!step.pend) return null;
  return (
    <View style={{ gap: 6, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: "#F59E0B", backgroundColor: tint("#F59E0B", 0.08) }}>
      <Text style={s.strong}>✏️ Chat đề xuất đổi tiêu chí · chờ bạn duyệt</Text>
      {step.pend.why ? <Text style={[s.text, { fontSize: 12 }]}>Vì sao: {step.pend.why}</Text> : null}
      {pendLines(step).map((l) => (
        <View key={l.field} style={{ gap: 2 }}>
          <Text style={s.th}>{l.field}</Text>
          <Text style={[s.muted, { fontSize: 11.5, textDecorationLine: "line-through" }]}>{l.from || "(trống)"}</Text>
          <Text style={[s.text, { fontSize: 12 }]}>{l.to || "(trống)"}</Text>
        </View>
      ))}
      <TextInput style={[s.input, { paddingVertical: 4 }]} value={why} onChangeText={setWhy} placeholder="Lý do nếu không đồng ý (gửi kèm cho chat)" placeholderTextColor={s.c.foregroundMuted} />
      <View style={s.row}>
        <ZoneButton label="Đồng ý" color="#10B981" disabled={m.isPending} onPress={() => m.mutate(true)} s={s} />
        <ZoneButton label="Không" color="#EF4444" disabled={m.isPending} onPress={() => m.mutate(false)} s={s} />
      </View>
    </View>
  );
}

/** Chọn phiên bản của một 🧪 (0 = mới nhất). */
function VersionPick({ step, value, color, onPick, s }: { step: LabStep | undefined; value: number; color: string; onPick(v: number): void; s: Styles }) {
  if (!step || step.versions.length < 2) return null;
  return <Segmented value={value} color={color} options={[{ v: 0, text: "mới nhất" }, ...step.versions.map((x) => ({ v: x.n, text: `v${x.n}` }))]} onChange={onPick} s={s} />;
}

/** Các phiên bản của 🧪: sửa tiếp cùng cách làm nằm ở đây thay vì thành hộp mới. */
function VersionsBlock({ step, s }: { step: LabStep; s: Styles }) {
  const reveal = useReveal();
  if (step.versions.length < 2) return null;
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.th}>Phiên bản ({step.versions.length}) · sửa tiếp cùng cách làm</Text>
      {[...step.versions].reverse().map((v) => (
        <View key={v.n} style={[s.row, { alignItems: "flex-start", gap: 8 }]}>
          <Thumb path={v.image || null} size={44} />
          <View style={[s.grow, { gap: 2 }]}>
            <Text style={[s.strong, { fontSize: 12 }]}>
              v{v.n}
              {v.n === step.versions.length ? " · mới nhất" : ""}
              {v.at ? <Text style={s.muted}>{`  ${v.at.slice(5, 16).replace("T", " ")}`}</Text> : null}
            </Text>
            {v.change ? <Text style={[s.text, { fontSize: 11.5 }]}>↳ {v.change}</Text> : null}
            {v.note ? (
              <Text style={[s.muted, { fontSize: 11 }]} numberOfLines={2}>
                {v.note}
              </Text>
            ) : null}
          </View>
          {v.file || v.image ? <IconButton icon="FolderOpen" label="Mở thư mục chứa file" onPress={() => reveal(v.file || v.image)} s={s} /> : null}
        </View>
      ))}
    </View>
  );
}

function BoxInspector({ lab, step, agents, onChange, onSelect, s }: { lab: Lab; step: LabStep; agents: readonly { id: string; color: string; hint: string }[]; onChange(l: Lab, now?: boolean): void; onSelect(id: string | null): void; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const doneRpc = useRpc(labHumanDoneRpc);
  const voteRpc = useRpc(labVoteRpc);
  const lockRpc = useRpc(labLockRpc);
  const [note, setNote] = useState("");
  const [tool, setTool] = useState("");
  const set = (patch: Partial<LabStep>, now = false) => onChange({ ...lab, steps: lab.steps.map((x) => (x.id === step.id ? { ...x, ...patch } : x)) }, now);
  const K = KINDS[step.kind];
  const g = goalOf(lab, step.id);
  const stage = g ? stageOf(lab, g.id) : [];
  const human = useMutation({
    mutationFn: () => doneRpc({ labId: lab.id, stepId: step.id, note }),
    onSuccess: () => (setNote(""), toast.show("Đã báo chat: bạn làm xong hộp này", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  const vote = useMutation({
    mutationFn: (pick: LabStep["pick"]) => voteRpc({ labId: lab.id, stepId: step.id, pick, why: note }),
    onSuccess: (r) => (qc.setQueryData(KEY, r), setNote(""), toast.show("Đã ghi lựa chọn và báo chat", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  const lock = useMutation({
    mutationFn: (on: boolean) => lockRpc({ labId: lab.id, stepId: step.id, lock: on }),
    onSuccess: (r, on) => (qc.setQueryData(KEY, r), toast.show(on ? "Đã 🔒 chốt và báo chat" : "Đã mở khoá", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  const box = (id: string) => lab.steps.find((x) => x.id === id);
  /** Đổi A/B của ⚖️: vòng đang có ý kiến thì cất vào lịch sử trước. */
  const setAB = (patch: Partial<LabStep>) => {
    const c: LabStep = structuredClone(step);
    const next = { ...c, ...patch };
    if (next.a !== c.a || next.b !== c.b || next.av !== c.av || next.bv !== c.bv) archiveRound(c);
    set({ ...c, ...patch }, true);
  };
  // Bản đem so: 🧪 của chặng này và các 🔒 đã có (đối chứng).
  const comparable = lab.steps.filter((x) => (x.kind === "try" && stage.some((y) => y.id === x.id)) || x.kind === "lock");
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(K.color, 0.5) }]}>
      <View style={s.row}>
        <Text style={{ fontSize: 16 }}>{K.icon}</Text>
        <TextInput style={[s.input, { fontWeight: "600" }]} value={step.title} onChangeText={(title) => set({ title })} />
        <IconButton icon="X" label="Đóng" onPress={() => onSelect(null)} s={s} />
      </View>
      <Text style={[s.muted, { fontSize: 11 }]}>
        {K.label} · {K.hint}
        {g && step.kind !== "goal" ? `  ·  chặng: 🎯 ${g.title.slice(0, 40)}` : ""}
      </Text>

      <PendBlock lab={lab} step={step} s={s} />
      {step.kind === "goal" ? (
        <>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Đạt khi · mỗi dòng một điều kiểm được (AI soạn nháp, bạn sửa)</Text>
            <TextInput style={[s.input, { minHeight: 64, textAlignVertical: "top" }]} multiline value={step.done} onChangeText={(done) => set({ done })} placeholder={"vd: kích thước khớp spec ±2%\nkhông méo chi tiết so với concept"} placeholderTextColor={s.c.foregroundMuted} />
          </View>
          <View style={[s.row, { flexWrap: "wrap" }]}>
            <Text style={s.th}>Hạn mức cách thử</Text>
            <Segmented value={step.limit} color={K.color} options={[2, 3, 4, 5].map((n) => ({ v: n, text: `${n}` }))} onChange={(limit) => set({ limit }, true)} s={s} />
          </View>
          <Text style={s.muted}>
            {goalState(lab, step.id) === "locked" ? "🔒 Chặng đã chốt." : goalState(lab, step.id) === "stuck" ? "⛔ Chặng đang tắc." : `${stage.filter((x) => x.kind === "try").length}/${step.limit} cách thử.`}
          </Text>
        </>
      ) : null}

      {step.kind === "try" ? (
        <>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Ai làm</Text>
            <Segmented
              value={step.who}
              color={K.color}
              options={(["ai", "both", "human"] as const).map((w) => ({ v: w, text: `${WHO[w].icon} ${WHO[w].label}` }))}
              onChange={(who) => set({ who, agent: who === "human" ? "Bạn" : step.agent === "Bạn" ? "Claude" : step.agent }, true)}
              s={s}
            />
            <Text style={[s.muted, { fontSize: 11 }]}>{WHO[step.who].hint}</Text>
          </View>
          {step.who !== "human" ? (
            <View style={s.wrap}>
              {agents.filter((a) => a.id !== "Bạn").map((a) => (
                <Chip key={a.id} on={step.agent === a.id} color={a.color} text={a.id} onPress={() => set({ agent: a.id }, true)} s={s} />
              ))}
            </View>
          ) : null}
          {step.who !== "ai" ? (
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <TextInput style={[s.input, { paddingVertical: 4 }]} value={note} onChangeText={setNote} placeholder="Ghi chú cho AI (file ở đâu, đã sửa gì…)" placeholderTextColor={s.c.foregroundMuted} />
              <IconButton icon="Check" text="Tôi làm xong" label="Báo chat là bạn đã làm xong hộp này" tone="#10B981" disabled={human.isPending} onPress={() => human.mutate()} s={s} />
            </View>
          ) : null}
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Công cụ cần · AI kiểm có đủ chưa trước khi chạy</Text>
            <View style={s.wrap}>
              {step.tools.map((t) => (
                <Chip key={t} on color={TOOL} mark="tool" text={t} onPress={() => {}} onRemove={() => set({ tools: step.tools.filter((x) => x !== t) }, true)} s={s} />
              ))}
              <TextInput
                style={[s.input, { flex: 0, width: 150, paddingVertical: 3 }]}
                value={tool}
                onChangeText={setTool}
                placeholder="+ công cụ (Enter)"
                placeholderTextColor={s.c.foregroundMuted}
                onSubmitEditing={() => {
                  const v = tool.trim();
                  setTool("");
                  if (v) set({ tools: [...new Set([...step.tools, v])] }, true);
                }}
              />
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Cách làm</Text>
            <HowField value={step.how} onChange={(how) => set({ how })} placeholder="Làm thế nào, thông số… gõ / để gọi skill" s={s} />
          </View>
          <TextInput style={[s.input, { paddingVertical: 4 }]} value={step.cost} onChangeText={(cost) => set({ cost })} placeholder="Chi phí ước tính (vd 100 credit Tripo)" placeholderTextColor={s.c.foregroundMuted} />
          <ResultBlock step={step} s={s} />
          <VersionsBlock step={step} s={s} />
          <View style={s.row}>
            <IconButton icon={step.dropped ? "RotateCcw" : "EyeOff"} text={step.dropped ? "Bỏ đánh dấu loại" : "Đánh dấu đã loại"} label="Cách thử đã loại thì vẽ mờ, ẩn được trên bảng" onPress={() => set({ dropped: !step.dropped }, true)} s={s} />
          </View>
        </>
      ) : null}

      {step.kind === "check" ? (
        <>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Kiểm gì · đo được bằng máy</Text>
            <TextInput style={[s.input, { minHeight: 44, textAlignVertical: "top" }]} multiline value={step.how} onChangeText={(how) => set({ how })} placeholder="vd: tris ≤ 15k; kích thước khớp spec; mặt lưng 0%" placeholderTextColor={s.c.foregroundMuted} />
          </View>
          <GateCommand lab={lab} step={step} onChange={set} s={s} />
          <View style={[s.row, { flexWrap: "wrap" }]}>
            <Text style={s.th}>Trượt thì sửa tối đa</Text>
            <Segmented value={step.retries} color={K.color} options={[0, 1, 2, 3, 5].map((n) => ({ v: n, text: n ? `${n} lần` : "Không" }))} onChange={(retries) => set({ retries }, true)} s={s} />
          </View>
        </>
      ) : null}

      {step.kind === "compare" ? (
        <>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Bản A</Text>
            <BoxPick options={comparable} value={step.a} color={K.color} onPick={(a) => setAB({ a, av: 0 })} s={s} />
            <VersionPick step={box(step.a)} value={step.av} color={K.color} onPick={(av) => setAB({ av })} s={s} />
            <Text style={s.th}>Bản B</Text>
            <BoxPick options={comparable} value={step.b} color={K.color} onPick={(b) => setAB({ b, bv: 0 })} s={s} />
            <VersionPick step={box(step.b)} value={step.bv} color={K.color} onPick={(bv) => setAB({ bv })} s={s} />
            <Text style={[s.muted, { fontSize: 11 }]}>Đổi A/B khi vòng này đã có ý kiến = mở vòng so mới; vòng cũ cất vào lịch sử bên dưới. A và B có thể là 2 phiên bản của cùng một cách thử.</Text>
          </View>
          <TextInput style={[s.input, { paddingVertical: 4 }]} value={step.how} onChangeText={(how) => set({ how })} placeholder="So theo gì (tuỳ chọn), vd: tỉ lệ khối, độ hài hoà" placeholderTextColor={s.c.foregroundMuted} />
          <View style={[s.row, { alignItems: "flex-start", gap: 8 }]}>
            {(["a", "b"] as const).map((k) => {
              const b = box(step[k]);
              const v = k === "a" ? step.av : step.bv;
              return (
                <View key={k} style={[s.grow, { gap: 2 }]}>
                  <Text style={[s.strong, { fontSize: 12 }]}>{k.toUpperCase()}: {b ? verName(lab, b.id, v, 30) : "—"}</Text>
                  <Thumb path={versionOf(b, v).image || null} size={60} />
                </View>
              );
            })}
          </View>
          {step.aiPick ? (
            <Text style={[s.text, { fontSize: 12 }]}>
              <Text style={{ fontWeight: "700", color: "#EC4899" }}>AI gợi ý {step.aiPick === "tie" ? "ngang nhau" : step.aiPick.toUpperCase()}:</Text> {step.aiWhy}
            </Text>
          ) : null}
          <View style={{ gap: 6, padding: 8, borderRadius: 10, backgroundColor: tint(K.color, 0.08) }}>
            <Text style={s.strong}>Bạn chọn bản nào? {step.pick ? `· đang chọn ${step.pick === "tie" ? "ngang nhau" : step.pick.toUpperCase()}` : ""}</Text>
            <TextInput style={[s.input, { paddingVertical: 4 }]} value={note} onChangeText={setNote} placeholder="Vì sao (tuỳ chọn) — gửi kèm cho chat" placeholderTextColor={s.c.foregroundMuted} />
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <ZoneButton label="A hơn" color={step.pick === "a" ? "#10B981" : K.color} disabled={vote.isPending || !step.a} onPress={() => vote.mutate("a")} s={s} />
              <ZoneButton label="Ngang nhau" color={step.pick === "tie" ? "#10B981" : "#94A3B8"} disabled={vote.isPending} onPress={() => vote.mutate("tie")} s={s} />
              <ZoneButton label="B hơn" color={step.pick === "b" ? "#10B981" : K.color} disabled={vote.isPending || !step.b} onPress={() => vote.mutate("b")} s={s} />
              {step.pick ? <IconButton icon="RotateCcw" label="Bỏ chọn" onPress={() => vote.mutate("")} s={s} /> : null}
            </View>
          </View>
          {step.rounds.length ? (
            <View style={{ gap: 4 }}>
              <Text style={s.th}>Các vòng trước ({step.rounds.length})</Text>
              {[...step.rounds].reverse().map((r, i) => {
                const w = r.pick || r.aiPick;
                const who = r.pick ? "Bạn chọn" : "AI gợi ý";
                return (
                  <Text key={i} style={[s.text, { fontSize: 11.5 }]}>
                    <Text style={{ fontWeight: "700" }}>Vòng {step.rounds.length - i}:</Text> {verName(lab, r.a, r.av, 22)} vs {verName(lab, r.b, r.bv, 22)}
                    {w ? <Text style={{ color: r.pick ? "#10B981" : "#F59E0B" }}>{` → ${who} ${w === "tie" ? "ngang" : w.toUpperCase()}`}</Text> : null}
                  </Text>
                );
              })}
            </View>
          ) : null}
        </>
      ) : null}

      {step.kind === "lock" ? (
        <>
          <View style={{ gap: 6, padding: 8, borderRadius: 10, backgroundColor: tint(K.color, 0.08) }}>
            <Text style={s.strong}>{step.state === "locked" ? "🔒 Đã chốt" : step.state === "proposed" ? "AI đề xuất chốt bản này" : "Chưa có bản chốt"}</Text>
            <Text style={[s.muted, { fontSize: 11 }]}>Chỉ bạn chốt. Đã chốt thì chặng không lùi được: chat không sửa/xoá hộp của chặng này, và kiểm lại khi làm chặng sau.</Text>
            <View style={s.row}>
              {step.state === "locked" ? (
                <ZoneButton label={lock.isPending ? "…" : "🔓 Mở khoá"} color="#F59E0B" disabled={lock.isPending} onPress={() => lock.mutate(false)} s={s} />
              ) : (
                <ZoneButton label={lock.isPending ? "…" : "🔒 Chốt"} color={K.color} disabled={lock.isPending} onPress={() => lock.mutate(true)} s={s} />
              )}
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Từ cách thử nào (công thức)</Text>
            <BoxPick options={stage.filter((x) => x.kind === "try")} value={step.from} color={K.color} onPick={(from) => set({ from, fromV: 0 }, true)} s={s} />
            <VersionPick step={box(step.from)} value={step.fromV} color={K.color} onPick={(fromV) => set({ fromV }, true)} s={s} />
          </View>
          <TextInput style={[s.input, { minHeight: 44, textAlignVertical: "top" }]} multiline value={step.note} onChangeText={(n) => set({ note: n })} placeholder="Công thức ngắn / đầu vào (vd: concept.png + xelan_stp.blend)" placeholderTextColor={s.c.foregroundMuted} />
          <TextInput style={[s.input, { paddingVertical: 4 }]} value={step.file} onChangeText={(file) => set({ file })} placeholder="File bản chốt (đường dẫn)" placeholderTextColor={s.c.foregroundMuted} />
          <TextInput style={[s.input, { paddingVertical: 4 }]} value={step.image} onChangeText={(image) => set({ image })} placeholder="Ảnh xem nhanh (đường dẫn)" placeholderTextColor={s.c.foregroundMuted} />
          <Thumb path={step.image || null} size={90} />
        </>
      ) : null}

      {step.kind === "stuck" ? (
        <View style={{ gap: 4 }}>
          <Text style={s.th}>Vì sao tắc · đề xuất</Text>
          <TextInput style={[s.input, { minHeight: 64, textAlignVertical: "top" }]} multiline value={step.note} onChangeText={(n) => set({ note: n })} placeholder="vd: AI dựng sừng mái 3 lần không đạt → đề xuất 🤝 người dựng 1 sừng, AI nhân 4" placeholderTextColor={s.c.foregroundMuted} />
        </View>
      ) : null}
    </View>
  );
}

// ---------- bài học ----------

const RULE = "#EAB308";

/** Bài học: chat ghi (🧪 đang thử), bạn bấm để chốt thành 📜 luật, hoặc bỏ. */
function RulesBox({ lab, selected, onChange, s }: { lab: Lab; selected: string | null; onChange(l: Lab, now?: boolean): void; s: Styles }) {
  const [text, setText] = useState("");
  const [old, setOld] = useState(false);
  const sel = selected ? lab.steps.find((x) => x.id === selected) : null;
  const add = () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    onChange({ ...lab, rules: [...lab.rules, { id: uid(), text: v, at: new Date().toISOString(), by: "Bạn", status: "active", steps: sel ? [sel.id] : [], gate: "" }] }, true);
  };
  const set = (id: string, patch: Partial<LabRule>, now = true) => onChange({ ...lab, rules: lab.rules.map((x) => (x.id === id ? { ...x, ...patch } : x)) }, now);
  const live = (r: LabRule) => r.status === "trial" || r.status === "active";
  const list = lab.rules.filter((r) => (old ? !live(r) : live(r)));
  const nOld = lab.rules.filter((r) => !live(r)).length;
  const title = (id: string) => lab.steps.find((x) => x.id === id)?.title ?? id;
  return (
    <View style={[s.card, { gap: 6, borderWidth: 1, borderColor: tint(RULE, 0.4) }]}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={[s.strong, { color: RULE }]}>📚 Bài học ({lab.rules.filter(live).length})</Text>
        <View style={s.grow} />
        {nOld ? (
          <Pressable accessibilityRole="button" onPress={() => setOld((v) => !v)}>
            <Text style={{ color: s.c.foregroundMuted, fontSize: 11 }}>{old ? "← đang dùng" : `đã bỏ (${nOld})`}</Text>
          </Pressable>
        ) : null}
      </View>
      {!old ? <Text style={[s.muted, { fontSize: 11 }]}>🧪 chat tự ghi, đang thử. Bấm biểu tượng để chốt thành 📜 luật. Mọi bài học được nhắc cho chat ở lượt sau.</Text> : null}
      {list.map((r, i) => {
        const trial = r.status === "trial";
        return (
          <View key={r.id} style={[s.row, { alignItems: "flex-start", paddingTop: 3, borderTopWidth: i ? 1 : 0, borderColor: tint(RULE, 0.15) }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={trial ? "Chốt thành luật" : "Về đang thử"} disabled={old} onPress={() => set(r.id, { status: trial ? "active" : "trial" })} style={{ width: 24, paddingTop: 4 }}>
              <Text>{RULE_STATUS[r.status].icon}</Text>
            </Pressable>
            <View style={[s.grow, { gap: 2 }]}>
              <TextInput style={[s.input, { paddingVertical: 3 }]} multiline value={r.text} onChangeText={(v) => set(r.id, { text: v }, false)} />
              <Text style={[s.muted, { fontSize: 10.5 }]}>
                {r.steps.length ? `📌 ${r.steps.map((id) => title(id).slice(0, 20)).join(", ")}` : "cả tree"} · {r.by}
              </Text>
            </View>
            {old ? <IconButton icon="RotateCcw" label="Dùng lại" onPress={() => set(r.id, { status: "trial" })} s={s} /> : <IconButton icon="Archive" label="Bỏ (giữ để tra)" onPress={() => set(r.id, { status: "retired" })} s={s} />}
          </View>
        );
      })}
      {!old ? (
        <TextInput style={[s.input, { paddingVertical: 4 }]} value={text} onChangeText={setText} onSubmitEditing={add} placeholder={`Thêm luật (Enter)${sel ? ` — gắn vào "${sel.title.slice(0, 20)}"` : ""}`} placeholderTextColor={s.c.foregroundMuted} />
      ) : null}
    </View>
  );
}

// ---------- các chặng ----------

/** Thanh chặng: mỗi 🎯 một ô, trạng thái 🔒 / ⛔ / đang làm. Nhìn là biết đang tắc ở đâu. */
export function StagesBar({ lab, onPick, s }: { lab: Lab; onPick?(id: string): void; s: Styles }) {
  const goals = goalsInOrder(lab);
  if (!goals.length) return null;
  return (
    <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
      {goals.map((g, i) => {
        const st = goalState(lab, g.id);
        const color = st === "locked" ? KINDS.lock.color : st === "stuck" ? KINDS.stuck.color : "#F59E0B";
        return (
          <Pressable
            key={g.id}
            accessibilityRole="button"
            onPress={() => onPick?.(g.id)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: color, backgroundColor: tint(color, st === "open" ? 0.06 : 0.16) }}
          >
            <Text style={{ color, fontWeight: "800", fontSize: 12 }}>{i + 1}</Text>
            <Text style={{ color: s.c.foreground, fontSize: 12, maxWidth: 220 }} numberOfLines={1}>
              {st === "locked" ? "🔒" : st === "stuck" ? "⛔" : "🎯"} {g.title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------- workbench ----------

export function LabWorkbench({ d, current, s, navigation, onDeleted }: { d: LabOverview; current: Lab; s: Styles; navigation?: Navigation; onDeleted?(): void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const deleteRpc = useRpc(labDeleteRpc);
  const cloneRpc = useRpc(labCloneRpc);
  const runRpc = useRpc(labRunRpc);
  const moveRpc = useRpc(labMoveRpc);
  const { draft, setDraft, change, undo, cancel, saving, remoteAt } = useLabDraft(current);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cloneName, setCloneName] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => setSelected(null), [current.id]);
  const remove = useMutation({
    mutationFn: (id: string) => (cancel(), deleteRpc({ id })),
    onSuccess: (r) => (qc.setQueryData(KEY, r), setConfirmDelete(false), onDeleted?.()),
    onError: (e) => toast.error(errText(e)),
  });
  const clone = useMutation({
    mutationFn: (name: string) => cloneRpc({ labId: current.id, name }),
    onSuccess: (r) => (qc.setQueryData(KEY, r.overview), setCloneName(null), toast.show("Đã nhân bản tree (giữ hộp, bản chốt và bài học)", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  const run = useMutation({
    mutationFn: () => runRpc({ labId: current.id, input: "" }),
    onSuccess: (r) => (qc.setQueryData(KEY, r.overview), navigation?.openAgent({ agentId: r.agentId })),
    onError: (e) => toast.error(errText(e)),
  });
  const move = useMutation({
    mutationFn: (project: string) => moveRpc({ labId: current.id, project }),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: (e) => toast.error(errText(e)),
  });
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const undoRef = useRef(undo);
  undoRef.current = undo;
  // Ctrl/⌘+Z hoàn tác, Ctrl/⌘+Shift+Z hoặc Ctrl+Y làm lại.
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
        if (l && selectedRef.current && !l.steps.some((x) => x.id === selectedRef.current)) setSelected(null);
      }
    };
    w.addEventListener("keydown", onKey);
    return () => w.removeEventListener("keydown", onKey);
  }, []);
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
  const changes = d.changes[draft.id] ?? [];
  const lastChat = changes.find((c) => c.by.startsWith("chat"));
  const ready = isReady(draft);
  const waitVote = draft.steps.filter((x) => x.kind === "compare" && x.aiPick && !x.pick);
  const waitLock = draft.steps.filter((x) => x.kind === "lock" && x.state === "proposed");
  const waitHuman = draft.steps.filter((x) => x.kind === "try" && x.status === "wait");
  const waitPend = draft.steps.filter((x) => x.pend);
  const stuck = draft.steps.filter((x) => x.kind === "stuck");
  const runs = d.runs.filter((r) => r.labId === draft.id);
  return (
    <View style={{ gap: 12 }}>
      <View style={s.row}>
        <TextInput style={[s.input, { flex: 0, width: 46, textAlign: "center" }]} value={draft.icon} onChangeText={(icon) => change({ ...draft, icon })} />
        <TextInput style={[s.input, { fontWeight: "600" }]} value={draft.name} onChangeText={(name) => change({ ...draft, name })} />
        {saving ? <Text style={s.muted}>Đang lưu…</Text> : null}
        <IconButton icon="Trash2" label="Xoá tree" tone="danger" onPress={() => setConfirmDelete(true)} s={s} />
      </View>
      {draft.goal.trim() ? <Text style={[s.muted, { fontSize: 12 }]}>🌱 {draft.goal}</Text> : null}
      <StagesBar lab={draft} onPick={setSelected} s={s} />
      {waitPend.length || waitVote.length || waitLock.length || waitHuman.length || stuck.length ? (
        <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
          <Text style={[s.th, { color: "#F59E0B" }]}>Đang chờ bạn:</Text>
          {[...waitPend, ...waitVote, ...waitLock, ...waitHuman, ...stuck].map((x) => (
            <Pressable key={x.id} accessibilityRole="button" onPress={() => setSelected(x.id)} style={[s.chip, { borderColor: KINDS[x.kind].color }]}>
              <Text style={s.chipText}>
                {KINDS[x.kind].icon} {x.pend ? "duyệt đổi tiêu chí" : x.kind === "compare" ? "bấm A/B" : x.kind === "lock" ? "chốt?" : x.kind === "stuck" ? "tắc" : "bạn làm"} · {x.title.slice(0, 28)}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={[s.card, { gap: 8, borderWidth: flash ? 2 : 1, borderColor: flash ? "#EC4899" : tint(COLOR, 0.3) }]}>
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Text style={s.strong}>🧩 Tree</Text>
          {flash && lastChat ? <Pill text={`✨ ${lastChat.by} vừa sửa: ${lastChat.summary.slice(0, 60)}`} color="#EC4899" s={s} /> : null}
          <View style={s.grow} />
          {(Object.keys(KINDS) as (keyof typeof KINDS)[]).map((k) => (
            <Text key={k} style={{ color: KINDS[k].color, fontSize: 11, fontWeight: "600" }}>
              {KINDS[k].icon} {KINDS[k].label}
            </Text>
          ))}
        </View>
        {!draft.steps.length ? <Text style={[s.muted, { fontSize: 12 }]}>Tree trống. Nói mục tiêu đầu tiên trong chat, chat sẽ vẽ hộp ở đây. Hoặc chuột phải trên canvas để tự thêm hộp.</Text> : null}
        <GraphEditor
          lab={draft}
          gates={d.gates[draft.id]}
          inspector={step ? <BoxInspector lab={draft} step={step} agents={d.agents.length ? d.agents : AGENTS} onChange={change} onSelect={setSelected} s={s} /> : null}
          selected={selected}
          onSelect={setSelected}
          onChange={change}
          s={s}
        />
        <Text style={[s.muted, { fontSize: 11 }]}>Bấm một hộp để xem và sửa. Chuột phải để thêm hộp, kéo nốt để nối dây. Mọi việc khác cứ nói trong chat.</Text>
        <ChangesBox lab={draft} changes={changes} s={s} />
      </View>

      <RulesBox lab={draft} selected={selected} onChange={change} s={s} />

      <View style={[s.row, { flexWrap: "wrap" }]}>
        {lockedGoals(draft).length ? <ZoneButton label={run.isPending ? "Đang mở…" : "▶ Đi theo tree (chat mới)"} icon="Play" color="#10B981" disabled={run.isPending} onPress={() => run.mutate()} s={s} /> : null}
        <ZoneButton label="Nhân bản cho loại model khác" icon="Copy" color={COLOR} onPress={() => setCloneName(`${draft.name} · loại mới`)} s={s} />
      </View>
      {runs.length ? (
        <View style={{ gap: 4 }}>
          <Text style={s.th}>Lượt chạy theo tree ({runs.length})</Text>
          {runs.slice(0, 8).map((r) => (
            <Pressable key={r.id} accessibilityRole="button" onPress={() => navigation?.openAgent({ agentId: r.agentId })}>
              <Text style={[s.text, { fontSize: 12 }]}>
                {r.state === "done" ? "✅" : r.state === "fail" ? "⛔" : r.state === "stopped" ? "◌" : "▶"} {r.stages.map((x) => (x.status === "pass" ? "✓" : x.status === "fail" ? "✗" : x.status === "stuck" ? "⛔" : x.status === "doing" ? "▶" : "○")).join("")}{" "}
                {r.input ? r.input.slice(0, 40) : r.label} · <Text style={s.muted}>{r.at.slice(0, 16).replace("T", " ")}</Text> <Text style={{ color: COLOR }}>mở chat →</Text>
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={() => setMore((v) => !v)}>
        <Text style={{ color: s.c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{more ? "▾ Ẩn" : "▸ Mục đích chung, project"}</Text>
      </Pressable>
      {more ? (
        <View style={{ gap: 8 }}>
          <TextInput style={[s.input, { minHeight: 40, textAlignVertical: "top" }]} multiline value={draft.goal} onChangeText={(goal) => change({ ...draft, goal })} placeholder="Mục đích chung (một câu)" placeholderTextColor={s.c.foregroundMuted} />
          <Text style={s.th}>Project · tree lưu kèm project (.kmq/tree) để commit git</Text>
          <View style={s.wrap}>
            {d.projects.map((p) => (
              <Chip
                key={p.path}
                on={draft.project === p.path}
                color={COLOR}
                text={p.name}
                onPress={() => {
                  const project = draft.project === p.path ? "" : p.path;
                  setDraft((dr) => (dr ? { ...dr, project } : dr));
                  move.mutate(project);
                }}
                s={s}
              />
            ))}
          </View>
          {d.treeFiles[draft.id] ? <Text selectable style={[s.muted, { fontSize: 11 }]}>📄 {d.treeFiles[draft.id]}</Text> : null}
        </View>
      ) : null}

      <Modal title="Nhân bản cho loại model khác" open={cloneName != null} onOpenChange={(o) => !o && setCloneName(null)}>
        <Modal.Content>
          <Text style={s.muted}>Bản mới giữ các hộp, bản chốt và bài học. Sau đó mở khoá và thử lại những chặng khác biệt cho loại model mới.</Text>
          <TextInput style={s.input} value={cloneName ?? ""} onChangeText={setCloneName} placeholder="Tên, vd: Tháp canh" placeholderTextColor={s.c.foregroundMuted} />
          <ModalActions onCancel={() => setCloneName(null)} confirm="Nhân bản" busy={clone.isPending} onConfirm={() => clone.mutate(cloneName ?? "")} s={s} />
        </Modal.Content>
      </Modal>
      <Modal title="Xoá tree?" open={confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(false)}>
        <Modal.Content>
          <Text style={s.text}>Xoá "{current.name}". Lịch sử chat và file kết quả vẫn còn.</Text>
          <ModalActions onCancel={() => setConfirmDelete(false)} confirm="Xoá" danger busy={remove.isPending} onConfirm={() => remove.mutate(current.id)} s={s} />
        </Modal.Content>
      </Modal>
    </View>
  );
}
