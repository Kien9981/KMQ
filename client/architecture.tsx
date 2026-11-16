// Tab "Kiến trúc": draw a pipeline of blocks and wires, test its gates, run it as one leader chat.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, ScrollView, Text, TextInput, View } from "react-native";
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
  BLOCKS,
  blockDef,
  TEMPLATES,
  type ArchOverview,
  type Architecture,
  type BlockKind,
  type GateReport,
  type Issue,
  type Node,
  type Trust,
} from "../shared/architecture";
import { skillSlug } from "../shared/lab";
import { useStyles, ZONE, tint, type Styles } from "./styles";
import { IconButton, ModalActions, Pill, Section, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];
const KEY = ["kmq", "architecture"];
const NODE_W = 150;
const NODE_H = 58;
const COLOR = ZONE.architecture;

const KIND: Record<BlockKind, { color: string; label: string }> = {
  input: { color: "#0EA5E9", label: "Đầu vào" },
  kit: { color: "#F59E0B", label: "Thư viện" },
  agent: { color: "#8B5CF6", label: "Bước agent" },
  gate: { color: "#10B981", label: "Cổng kiểm" },
  human: { color: "#F43F5E", label: "Người" },
  output: { color: "#64748B", label: "Kết quả" },
};

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Trust level from gate history: green once it passes reliably, red when it keeps failing or people keep fixing it. */
function trustOf(t: Trust | undefined): { text: string; color: string } | null {
  if (!t) return null;
  const n = t.passed + t.failed;
  if (!n && !t.humanFixes) return null;
  const rate = n ? t.passed / n : 0;
  const color = t.humanFixes >= 3 || rate < 0.6 ? "#EF4444" : rate >= 0.9 && n >= 5 && !t.humanFixes ? "#10B981" : "#F59E0B";
  return { text: `${Math.round(rate * 100)}% · ${n}${t.humanFixes ? ` · sửa tay ${t.humanFixes}` : ""}`, color };
}

// ---------- project attachment (used by the Project table and workspace panel) ----------

export function useArchitecture() {
  const overview = useRpc(archOverviewRpc);
  return useQuery({ queryKey: KEY, queryFn: () => overview({}) });
}

export function useSetProjectArch() {
  const qc = useQueryClient();
  const set = useRpc(archSetProjectRpc);
  return useMutation({
    mutationFn: (input: { projectRoot: string; archId: string | null }) => set(input),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
}

/** Text for a project's Kiến trúc cell. */
export function archCellText(archId: string | null, d: ArchOverview): string {
  const a = archId ? d.architectures.find((x) => x.id === archId) : undefined;
  return a ? `${a.icon} ${a.name}` : "—";
}

/** Chips for one project's architecture: [Không dùng] then one per architecture. */
export function ArchPicker({ d, value, onChange, s }: { d: ArchOverview; value: string | null; onChange(id: string | null): void; s: Styles }) {
  const chip = (key: string, text: string, on: boolean, id: string | null) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChange(id)} style={[s.chip, on ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
      <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{text}</Text>
    </Pressable>
  );
  return (
    <View style={s.wrap}>
      {chip("none", "Không dùng", value === null, null)}
      {d.architectures.map((a) => chip(a.id, `${a.icon} ${a.name}`, value === a.id, a.id))}
      {!d.architectures.length ? <Text style={s.muted}>Chưa có kiến trúc, tạo ở tab Kiến trúc.</Text> : null}
    </View>
  );
}

// ---------- canvas ----------

function Wire({ a, b, s }: { a: Node; b: Node; s: Styles }) {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  const len = Math.hypot(x2 - x1, y2 - y1);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const color = s.c.foregroundMuted;
  return (
    <>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: (x1 + x2) / 2 - len / 2,
          top: (y1 + y2) / 2 - 1,
          width: len,
          height: 2,
          backgroundColor: tint("#94A3B8", 0.7),
          transform: [{ rotate: `${angle}rad` }],
        }}
      />
      <Text
        pointerEvents="none"
        style={{ position: "absolute", left: x2 - 9, top: y2 - 8, fontSize: 11, color, transform: [{ rotate: `${angle}rad` }] }}
      >
        ▶
      </Text>
    </>
  );
}

function Block({
  node,
  selected,
  issue,
  trust,
  onSelect,
  onMove,
  onDrop,
  s,
}: {
  node: Node;
  selected: boolean;
  issue: "error" | "warn" | null;
  trust: Trust | undefined;
  onSelect(): void;
  onMove(x: number, y: number): void;
  onDrop(): void;
  s: Styles;
}) {
  const def = blockDef(node.type);
  const kind = KIND[def?.kind ?? "agent"];
  const start = useRef({ x: 0, y: 0 });
  const live = useRef({ node, onMove, onDrop, onSelect });
  live.current = { node, onMove, onDrop, onSelect };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          start.current = { x: live.current.node.x, y: live.current.node.y };
        },
        onPanResponderMove: (_e, g) => live.current.onMove(Math.max(0, start.current.x + g.dx), Math.max(0, start.current.y + g.dy)),
        onPanResponderRelease: (_e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) < 4) live.current.onSelect();
          else live.current.onDrop();
        },
      }),
    [],
  );
  const t = def?.kind === "gate" || def?.kind === "agent" ? trustOf(trust) : null;
  const border = issue === "error" ? s.c.statusDanger : issue === "warn" ? s.c.statusWarning : selected ? kind.color : tint(kind.color, 0.5);
  return (
    <View
      {...pan.panHandlers}
      style={{
        position: "absolute",
        left: node.x,
        top: node.y,
        width: NODE_W,
        height: NODE_H,
        borderRadius: 10,
        borderWidth: selected ? 2 : 1,
        borderColor: border,
        backgroundColor: selected ? tint(kind.color, 0.22) : s.c.surface1,
        paddingHorizontal: 8,
        paddingVertical: 6,
        gap: 2,
      }}
    >
      <View style={{ position: "absolute", left: 0, top: 8, bottom: 8, width: 3, borderRadius: 2, backgroundColor: kind.color }} />
      <Text style={{ color: s.c.foreground, fontSize: 13, fontWeight: "600" }} numberOfLines={1}>
        {def?.icon ?? "❔"} {node.label}
      </Text>
      <View style={[s.row, { gap: 4 }]}>
        <Text style={{ color: kind.color, fontSize: 10, fontWeight: "600" }}>{kind.label}</Text>
        {t ? <Text style={{ color: t.color, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>● {t.text}</Text> : null}
      </View>
    </View>
  );
}

function Canvas({
  arch,
  selected,
  issues,
  trust,
  onSelect,
  onChange,
  onCommit,
  s,
}: {
  arch: Architecture;
  selected: string | null;
  issues: Issue[];
  trust: Record<string, Trust>;
  onSelect(id: string | null): void;
  onChange(a: Architecture): void;
  onCommit(): void;
  s: Styles;
}) {
  const w = Math.max(900, ...arch.nodes.map((n) => n.x + NODE_W + 60));
  const h = Math.max(320, ...arch.nodes.map((n) => n.y + NODE_H + 60));
  const byId = new Map(arch.nodes.map((n) => [n.id, n]));
  const level = (id: string) => {
    const own = issues.filter((i) => i.node === id);
    return own.some((i) => i.level === "error") ? "error" : own.length ? "warn" : null;
  };
  return (
    <ScrollView horizontal style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
      {/* A plain View: a pressable background would grab the tap and undo the block's selection. */}
      <View style={{ width: w, height: h }}>
        {arch.edges.map((e) => {
          const a = byId.get(e.from);
          const b = byId.get(e.to);
          return a && b ? <Wire key={`${e.from}-${e.to}`} a={a} b={b} s={s} /> : null;
        })}
        {arch.nodes.map((n) => (
          <Block
            key={n.id}
            node={n}
            selected={selected === n.id}
            issue={level(n.id)}
            trust={trust[n.id]}
            onSelect={() => onSelect(selected === n.id ? null : n.id)}
            onMove={(x, y) => onChange({ ...arch, nodes: arch.nodes.map((m) => (m.id === n.id ? { ...m, x: Math.round(x), y: Math.round(y) } : m)) })}
            onDrop={onCommit}
            s={s}
          />
        ))}
      </View>
    </ScrollView>
  );
}

// ---------- side panels ----------

function Palette({ onAdd, s }: { onAdd(type: string): void; s: Styles }) {
  const kinds = Object.keys(KIND) as BlockKind[];
  return (
    <View style={{ gap: 6 }}>
      {kinds.map((k) => (
        <View key={k} style={s.wrap}>
          <Text style={{ color: KIND[k].color, fontSize: 11, fontWeight: "700", width: 74 }}>{KIND[k].label}</Text>
          {BLOCKS.filter((b) => b.kind === k).map((b) => (
            <Pressable
              key={b.type}
              accessibilityRole="button"
              accessibilityLabel={`Thêm khối ${b.label}`}
              onPress={() => onAdd(b.type)}
              style={[s.chip, { borderColor: tint(KIND[k].color, 0.5) }]}
            >
              <Text style={s.chipText}>
                + {b.icon} {b.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

function GateTest({ archId, node, s }: { archId: string; node: Node; s: Styles }) {
  const qc = useQueryClient();
  const test = useRpc(archTestGateRpc);
  const [file, setFile] = useState("");
  const m = useMutation({
    mutationFn: () => test({ archId, nodeId: node.id, file }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const r: GateReport | undefined = m.data;
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.muted}>Chạy thử cổng này ngay trên một file</Text>
      <View style={s.row}>
        <TextInput
          style={s.input}
          value={file}
          onChangeText={setFile}
          placeholder={node.type === "gate.mesh_lint" ? "E:/CV_Puzzle/Run6/xelan_stp.blend" : "Đường dẫn file"}
          placeholderTextColor={s.c.foregroundMuted}
        />
        <ZoneButton label={m.isPending ? "Đang chạy…" : "Chạy thử"} icon="Play" color={KIND.gate.color} disabled={!file.trim() || m.isPending} onPress={() => m.mutate()} s={s} />
      </View>
      {m.error ? <Text style={s.error}>{errText(m.error)}</Text> : null}
      {r ? (
        <View style={[s.card, { gap: 4 }]}>
          <Text style={{ color: r.passed ? KIND.gate.color : s.c.statusDanger, fontWeight: "700" }}>{r.summary}</Text>
          {r.issues.slice(0, 12).map((i, k) => (
            <Text key={k} style={i.level === "error" ? s.error : s.muted}>
              {i.level === "error" ? "✗" : "!"} {i.object ? `${i.object}: ` : ""}
              {i.message}
            </Text>
          ))}
          {!r.issues.length && !r.passed ? <Text style={s.muted} numberOfLines={6}>{r.raw}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function Inspector({
  arch,
  node,
  trust,
  onChange,
  onDelete,
  onClose,
  s,
}: {
  arch: Architecture;
  node: Node;
  trust: Trust | undefined;
  onChange(a: Architecture): void;
  onDelete(): void;
  onClose(): void;
  s: Styles;
}) {
  const qc = useQueryClient();
  const fix = useRpc(archHumanFixRpc);
  const humanFix = useMutation({ mutationFn: () => fix({ archId: arch.id, nodeId: node.id }), onSuccess: (d) => qc.setQueryData(KEY, d) });
  const def = blockDef(node.type);
  const kind = KIND[def?.kind ?? "agent"];
  const set = (patch: Partial<Node>) => onChange({ ...arch, nodes: arch.nodes.map((n) => (n.id === node.id ? { ...n, ...patch } : n)) });
  const outs = new Set(arch.edges.filter((e) => e.from === node.id).map((e) => e.to));
  const ins = arch.edges.filter((e) => e.to === node.id).map((e) => arch.nodes.find((n) => n.id === e.from)).filter(Boolean) as Node[];
  const toggle = (to: string) =>
    onChange({
      ...arch,
      edges: outs.has(to) ? arch.edges.filter((e) => !(e.from === node.id && e.to === to)) : [...arch.edges, { from: node.id, to }],
    });
  const t = trustOf(trust);
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(kind.color, 0.5) }]}>
      <View style={s.row}>
        <Text style={{ fontSize: 16 }}>{def?.icon}</Text>
        <TextInput style={[s.input, { fontWeight: "600" }]} value={node.label} onChangeText={(label) => set({ label })} />
        <IconButton icon="Trash2" label="Xoá khối" tone="danger" onPress={onDelete} s={s} />
        <IconButton icon="X" label="Đóng" onPress={onClose} s={s} />
      </View>
      <Text style={[s.muted, { lineHeight: 17 }]}>{def?.does}</Text>
      {def?.fields.map((f) => (
        <View key={f.key} style={{ gap: 4 }}>
          <Text style={s.th}>{f.label}</Text>
          <TextInput
            style={[s.input, f.multiline ? { minHeight: 60, textAlignVertical: "top" } : null]}
            multiline={f.multiline}
            value={node.config[f.key] ?? ""}
            placeholder={f.placeholder}
            placeholderTextColor={s.c.foregroundMuted}
            onChangeText={(v) => set({ config: { ...node.config, [f.key]: v } })}
          />
        </View>
      ))}
      <View style={{ gap: 4 }}>
        <Text style={s.th}>Nối tới (bấm để bật/tắt dây)</Text>
        <View style={s.wrap}>
          {arch.nodes
            .filter((n) => n.id !== node.id)
            .map((n) => {
              const on = outs.has(n.id);
              const c = KIND[blockDef(n.type)?.kind ?? "agent"].color;
              return (
                <Pressable key={n.id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => toggle(n.id)} style={[s.chip, on ? { backgroundColor: c, borderColor: c } : null]}>
                  <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>
                    → {blockDef(n.type)?.icon} {n.label}
                  </Text>
                </Pressable>
              );
            })}
        </View>
        {ins.length ? <Text style={s.muted}>Nhận từ: {ins.map((n) => n.label).join(", ")}</Text> : null}
      </View>
      {def?.kind === "gate" || def?.kind === "agent" ? (
        <View style={[s.row, { flexWrap: "wrap" }]}>
          <Text style={s.th}>Độ tin cậy</Text>
          {t ? <Pill text={t.text} color={t.color} s={s} /> : <Text style={s.muted}>chưa có lần chạy nào</Text>}
          <View style={s.grow} />
          <IconButton icon="Wrench" label="Ghi nhận: người phải sửa tay lỗi khối này để lọt" text="Phải sửa tay +1" onPress={() => humanFix.mutate()} s={s} />
        </View>
      ) : null}
      {node.type === "gate.mesh_lint" || node.type === "gate.command" ? <GateTest archId={arch.id} node={node} s={s} /> : null}
    </View>
  );
}

function RunBox({ arch, navigation, s }: { arch: Architecture; navigation?: Navigation; s: Styles }) {
  const toast = useToast();
  const runRpc = useRpc(archRunRpc);
  const previewRpc = useRpc(archPreviewRpc);
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => runRpc({ archId: arch.id, input }),
    onSuccess: (r) => {
      toast.show("Đã mở chat chạy kiến trúc", { variant: "success" });
      navigation?.openAgent({ agentId: r.agentId });
    },
    onError: (e) => toast.error(errText(e)),
  });
  const look = useMutation({ mutationFn: () => previewRpc({ archId: arch.id, input }), onSuccess: (r) => setPreview(r.prompt), onError: (e) => toast.error(errText(e)) });
  return (
    <View style={{ gap: 6 }}>
      <View style={s.row}>
        <TextInput
          style={s.input}
          value={input}
          onChangeText={setInput}
          placeholder="Đầu vào: đường dẫn ảnh concept, ghi chú…"
          placeholderTextColor={s.c.foregroundMuted}
        />
        <IconButton icon="FileText" label="Xem hướng dẫn agent sẽ nhận" text="Xem" onPress={() => look.mutate()} s={s} />
        <ZoneButton label={run.isPending ? "Đang mở…" : "Chạy"} icon="Play" color={COLOR} disabled={run.isPending} onPress={() => run.mutate()} s={s} />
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

function NewModal({ open, onClose, onCreated, s }: { open: boolean; onClose(): void; onCreated(id: string): void; s: Styles }) {
  const qc = useQueryClient();
  const create = useRpc(archCreateRpc);
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState<string>("midpoly_handpaint");
  const m = useMutation({
    mutationFn: () => create({ name: name || "Kiến trúc mới", template: tpl }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r.overview);
      onCreated(r.id);
      onClose();
      setName("");
    },
  });
  return (
    <Modal title="Kiến trúc mới" open={open} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content>
        <TextInput style={s.input} value={name} onChangeText={setName} placeholder="Tên, vd: Xe pháo midpoly" placeholderTextColor={s.c.foregroundMuted} />
        <Text style={s.th}>Bắt đầu từ</Text>
        <View style={s.wrap}>
          {TEMPLATES.map((t) => (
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

// ---------- tab ----------

export function ArchitectureTab({ theme, compact, navigation, focusId }: { theme: PluginTheme; compact: boolean; navigation?: Navigation; focusId?: string | null }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const saveRpc = useRpc(archSaveRpc);
  const deleteRpc = useRpc(archDeleteRpc);
  const q = useArchitecture();
  const d: ArchOverview | undefined = q.data;
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Architecture | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (focusId) setCurrentId(focusId);
  }, [focusId]);
  const current = d?.architectures.find((a) => a.id === currentId) ?? d?.architectures[0] ?? null;
  // Load the server copy when another architecture is picked; after that the draft leads and saves.
  useEffect(() => {
    setDraft(current ? structuredClone(current) : null);
  }, [current?.id]);

  const save = useMutation({
    mutationFn: (arch: Architecture) => saveRpc({ arch }),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: (e) => toast.error(errText(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteRpc({ id }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setCurrentId(null);
      setConfirmDelete(false);
    },
  });
  // Typing saves after a short pause; drags save on drop.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const change = (a: Architecture, now = false) => {
    setDraft(a);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(a), now ? 0 : 700);
  };

  if (q.error) return <Text style={s.error}>{errText(q.error)}</Text>;
  if (!d) return <Text style={s.muted}>Đang tải…</Text>;

  const issues = (current && d.issues[current.id]) || [];
  const trust = (current && d.trust[current.id]) || {};
  const node = draft?.nodes.find((n) => n.id === selected) ?? null;
  const addNode = (type: string) => {
    if (!draft) return;
    const def = blockDef(type)!;
    const n: Node = {
      id: Math.random().toString(36).slice(2, 10),
      type,
      label: def.label,
      x: 20 + (draft.nodes.length % 6) * 30,
      y: Math.max(20, ...draft.nodes.map((m) => m.y + NODE_H + 30)),
      config: { ...(def.defaults ?? {}) },
    };
    const next = { ...draft, nodes: [...draft.nodes, n] };
    if (selected && draft.nodes.some((m) => m.id === selected)) next.edges = [...draft.edges, { from: selected, to: n.id }];
    change(next, true);
    setSelected(n.id);
  };
  const errors = issues.filter((i) => i.level === "error").length;

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Kiến trúc"
        color={COLOR}
        count={d.architectures.length}
        hint="Một kiến trúc là quy trình gồm các khối: bước agent làm, cổng kiểm máy tự chấm, chỗ người duyệt. Kéo khối để sắp xếp, chọn khối để sửa và nối dây. Đang chọn một khối mà thêm khối mới thì dây tự nối từ khối đang chọn. Cổng kiểm chạy thử được ngay trên file thật. Mỗi lần cổng đạt hay trượt đều được ghi lại thành độ tin cậy: khối xanh là đã đáng tin để chạy song song nhiều asset, đỏ là phải thêm luật kiểm."
        right={<ZoneButton label="Kiến trúc mới" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />}
        s={s}
      >
        {d.architectures.length ? (
          <View style={s.wrap}>
            {d.architectures.map((a) => {
              const on = current?.id === a.id;
              return (
                <Pressable
                  key={a.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  onPress={() => {
                    setCurrentId(a.id);
                    setSelected(null);
                  }}
                  style={[s.chip, on ? { backgroundColor: COLOR, borderColor: COLOR } : null]}
                >
                  <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>
                    {a.icon} {a.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <Text style={s.muted}>Chưa có kiến trúc. Bấm "Kiến trúc mới", chọn mẫu "Prop midpoly vẽ tay" để có sẵn sơ đồ.</Text>
        )}
        {draft ? (
          <>
            <View style={s.row}>
              <TextInput style={[s.input, { flex: 0, width: 46, textAlign: "center" }]} value={draft.icon} onChangeText={(icon) => change({ ...draft, icon })} />
              <TextInput style={[s.input, { fontWeight: "600" }]} value={draft.name} onChangeText={(name) => change({ ...draft, name })} />
              {save.isPending ? <Text style={s.muted}>Đang lưu…</Text> : null}
              <IconButton icon="Trash2" label="Xoá kiến trúc" tone="danger" onPress={() => setConfirmDelete(true)} s={s} />
            </View>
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
                  <Text style={s.muted}>{errors ? "sửa lỗi ✗ thì skill mới được ghi" : "mọi chat Claude/Codex mới đều gọi được"}</Text>
                </>
              ) : null}
            </View>
            <Canvas
              arch={draft}
              selected={selected}
              issues={issues}
              trust={trust}
              onSelect={setSelected}
              onChange={setDraft}
              onCommit={() => draft && change(draft, true)}
              s={s}
            />
            <Palette onAdd={addNode} s={s} />
            {node ? (
              <Inspector
                arch={draft}
                node={node}
                trust={trust[node.id]}
                onChange={(a) => change(a)}
                onClose={() => setSelected(null)}
                onDelete={() => {
                  change({ ...draft, nodes: draft.nodes.filter((n) => n.id !== node.id), edges: draft.edges.filter((e) => e.from !== node.id && e.to !== node.id) }, true);
                  setSelected(null);
                }}
                s={s}
              />
            ) : null}
            {issues.length ? (
              <View style={{ gap: 4 }}>
                <Text style={s.th}>Kiểm tra sơ đồ</Text>
                {issues.map((i, k) => (
                  <Pressable key={k} onPress={() => i.node && setSelected(i.node)} style={s.row}>
                    <Text style={i.level === "error" ? s.error : { color: s.c.statusWarning, fontSize: 12 }}>
                      {i.level === "error" ? "✗" : "!"} {i.message}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : (
              <Text style={{ color: KIND.gate.color, fontSize: 12 }}>✓ Sơ đồ hợp lệ</Text>
            )}
            <View style={{ gap: 4 }}>
              <Text style={s.th}>Chạy{errors ? " (sửa lỗi ✗ trước)" : ""}</Text>
              <RunBox arch={draft} navigation={navigation} s={s} />
            </View>
            {d.runs.filter((r) => r.archId === draft.id).length ? (
              <View style={{ gap: 4 }}>
                <Text style={s.th}>Lượt chạy gần đây</Text>
                {d.runs
                  .filter((r) => r.archId === draft.id)
                  .slice(0, 5)
                  .map((r) => (
                    <Pressable key={r.id} onPress={() => navigation?.openAgent({ agentId: r.agentId })} style={s.row}>
                      <Text style={s.muted}>{new Date(r.at).toLocaleString()}</Text>
                      <Text style={[s.text, s.grow, { fontSize: 12 }]} numberOfLines={1}>
                        {r.input || "(không có đầu vào)"}
                      </Text>
                      <Text style={{ color: COLOR, fontSize: 12 }}>Mở chat</Text>
                    </Pressable>
                  ))}
              </View>
            ) : null}
          </>
        ) : null}
        {!d.blender ? <Text style={s.error}>Không tìm thấy Blender: cổng Lint mesh sẽ không chạy được.</Text> : null}
      </Section>
      <NewModal open={adding} onClose={() => setAdding(false)} onCreated={(id) => setCurrentId(id)} s={s} />
      <Modal title="Xoá kiến trúc?" open={confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(false)}>
        <Modal.Content>
          <Text style={s.text}>
            Xoá "{current?.name}" cùng số liệu độ tin cậy của nó. Lịch sử chat đã chạy vẫn còn.
          </Text>
          <ModalActions onCancel={() => setConfirmDelete(false)} confirm="Xoá" danger busy={remove.isPending} onConfirm={() => current && remove.mutate(current.id)} s={s} />
        </Modal.Content>
      </Modal>
    </View>
  );
}
