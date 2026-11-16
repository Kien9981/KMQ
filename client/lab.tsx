// Thử nghiệm: cây workflow chỉnh tay (kéo thả, thêm/xoá), bản đồ điểm yếu, hộp đầu ra = số kết quả cần thử.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, PanResponder, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  AGENTS,
  agentColor,
  childrenOf,
  LAB_TEMPLATES,
  labCreateRpc,
  labDeleteRpc,
  labOverviewRpc,
  labPreviewRpc,
  labPromoteRpc,
  labRevealRpc,
  labRunRpc,
  labSaveRpc,
  labScoreRpc,
  outputsOf,
  pathTo,
  skillSlug,
  subtree,
  type Lab,
  type LabOverview,
  type LabRun,
  type LabStep,
  type StepHeat,
  type StepResult,
} from "../shared/lab";
import { useStyles, tint, type Styles } from "./styles";
import { IconButton, ModalActions, Pill, Section, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];
const KEY = ["kmq", "lab"];
const COLOR = "#A855F7";
const OUT = "#22C55E";
const CARD_W = 176;
const CARD_H = 70;
const COL = 214;
const ROW = 92;
const PAD = 16;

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

const uid = () => Math.random().toString(36).slice(2, 10);
const fileUri = (p: string) => (p.startsWith("http") ? p : "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, ""));
const newStep = (parent: string | null, patch: Partial<LabStep> = {}): LabStep => ({
  id: uid(),
  parent,
  kind: "step",
  title: "Bước mới",
  agent: "Claude",
  tools: [],
  mode: "fixed",
  how: "",
  retries: 0,
  review: false,
  ...patch,
});

function Thumb({ path, size = 64 }: { path: string | null; size?: number }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [path]);
  if (!path || bad) return null;
  return <Image source={{ uri: fileUri(path) }} onError={() => setBad(true)} style={{ width: size * 1.6, height: size, borderRadius: 6 }} resizeMode="contain" />;
}

// ---------- data ----------

export function useLab() {
  const overview = useRpc(labOverviewRpc);
  return useQuery({ queryKey: KEY, queryFn: () => overview({}), refetchInterval: 15_000 });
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

// ---------- step card ----------

function StepCard({ step, heat, selected, bottleneck, dropTarget, s }: { step: LabStep; heat: StepHeat | undefined; selected: boolean; bottleneck: boolean; dropTarget: boolean; s: Styles }) {
  const h = heatOf(heat);
  const out = step.kind === "output";
  const ac = agentColor(step.agent);
  const border = dropTarget ? COLOR : selected ? COLOR : out ? OUT : h.color;
  return (
    <View
      style={{
        width: CARD_W,
        height: CARD_H,
        borderRadius: out ? 22 : 10,
        borderWidth: selected || dropTarget ? 2 : 1.5,
        borderStyle: out && !selected ? "dashed" : "solid",
        borderColor: border,
        backgroundColor: dropTarget ? tint(COLOR, 0.3) : selected ? tint(COLOR, 0.16) : tint(out ? OUT : h.color, 0.1),
        paddingLeft: out ? 14 : 10,
        paddingRight: 6,
        paddingVertical: 5,
        gap: 1,
      }}
    >
      {out ? null : <View style={{ position: "absolute", left: 0, top: 6, bottom: 6, width: 4, borderRadius: 2, backgroundColor: ac }} />}
      <Text style={{ color: s.c.foreground, fontSize: 12.5, fontWeight: "600" }} numberOfLines={1}>
        {out ? "🎯 " : ""}
        {step.title}
      </Text>
      {out ? (
        <Text style={{ color: OUT, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
          Đầu ra · 1 kết quả thử
        </Text>
      ) : (
        <View style={[s.row, { gap: 4 }]}>
          <Text style={{ color: ac, fontSize: 10, fontWeight: "800" }}>{step.agent}</Text>
          {step.tools.length ? (
            <Text style={{ color: s.c.foregroundMuted, fontSize: 10, flexShrink: 1 }} numberOfLines={1}>
              + {step.tools.join(", ")}
            </Text>
          ) : null}
          {step.mode === "free" ? <Text style={{ color: COLOR, fontSize: 10, fontWeight: "700" }}>· tự do</Text> : null}
          {step.retries ? <Text style={{ color: s.c.foregroundMuted, fontSize: 10 }}>↻{step.retries}</Text> : null}
          {step.review ? <Text style={{ fontSize: 10 }}>👤</Text> : null}
        </View>
      )}
      <Text style={{ color: h.color, fontSize: 10.5, fontWeight: "700" }} numberOfLines={1}>
        {bottleneck ? "🔥 Nút thắt · " : ""}
        {h.text}
      </Text>
    </View>
  );
}

function Line({ x1, y1, x2, y2, color }: { x1: number; y1: number; x2: number; y2: number; color: string }) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 1) return null;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: (x1 + x2) / 2 - len / 2, top: (y1 + y2) / 2 - 1, width: len, height: 2, backgroundColor: color, transform: [{ rotate: `${angle}rad` }] }}
    />
  );
}

/** Dây gấp khúc: ngang → dọc → ngang. */
function Elbow({ x1, y1, x2, y2, color }: { x1: number; y1: number; x2: number; y2: number; color: string }) {
  const mx = x1 + (x2 - x1) / 2;
  return (
    <>
      <Line x1={x1} y1={y1} x2={mx} y2={y1} color={color} />
      <Line x1={mx} y1={y1} x2={mx} y2={y2} color={color} />
      <Line x1={mx} y1={y2} x2={x2} y2={y2} color={color} />
    </>
  );
}

// ---------- tree editor ----------

interface Placed {
  step: LabStep;
  x: number;
  y: number;
}

/** Mỗi lá một hàng; bước cha nằm giữa các con, cột theo độ sâu. */
function layoutTree(steps: LabStep[]): Placed[] {
  const out: Placed[] = [];
  let row = 0;
  const walk = (s: LabStep, depth: number): number => {
    const kids = childrenOf(steps, s.id);
    const y = kids.length ? (() => {
      const ys = kids.map((k) => walk(k, depth + 1));
      return (ys[0] + ys[ys.length - 1]) / 2;
    })() : row++;
    out.push({ step: s, x: PAD + depth * COL, y: PAD + y * ROW });
    return y;
  };
  for (const r of childrenOf(steps, null)) walk(r, 0);
  return out;
}

/** Thẻ kéo được: kéo thả lên thẻ khác để chuyển nhánh, bấm để chọn. */
function DragCard({
  p,
  onTap,
  onDrag,
  onDrop,
  children,
}: {
  p: Placed;
  onTap(): void;
  onDrag(id: string, dx: number, dy: number): void;
  onDrop(id: string, dx: number, dy: number): void;
  children: React.ReactNode;
}) {
  const live = useRef({ p, onTap, onDrag, onDrop });
  live.current = { p, onTap, onDrag, onDrop };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 5,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) > 5) live.current.onDrag(live.current.p.step.id, g.dx, g.dy);
        },
        onPanResponderRelease: (_e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) <= 5) live.current.onTap();
          else live.current.onDrop(live.current.p.step.id, g.dx, g.dy);
        },
        onPanResponderTerminate: () => live.current.onDrop(live.current.p.step.id, 0, 0),
      }),
    [],
  );
  return (
    <View {...pan.panHandlers} style={{ position: "absolute", left: p.x, top: p.y, cursor: "grab", userSelect: "none" } as object}>
      {children}
    </View>
  );
}

function TreeEditor({
  lab,
  heat,
  selected,
  bottleneck,
  picked,
  onSelect,
  onPick,
  onChange,
  s,
}: {
  lab: Lab;
  heat: Record<string, StepHeat>;
  selected: string | null;
  bottleneck: string | null;
  picked: Set<string>;
  onSelect(id: string | null): void;
  onPick(id: string): void;
  onChange(l: Lab, now?: boolean): void;
  s: Styles;
}) {
  const placed = layoutTree(lab.steps);
  const pos = new Map(placed.map((p) => [p.step.id, p]));
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const w = Math.max(640, ...placed.map((p) => p.x + CARD_W + 70));
  const h = Math.max(140, ...placed.map((p) => p.y + CARD_H + 44));

  /** Thẻ nằm dưới tâm thẻ đang kéo, nếu thả vào đó được. */
  const targetOf = (id: string, dx: number, dy: number): string | null => {
    const me = pos.get(id);
    if (!me) return null;
    const cx = me.x + dx + CARD_W / 2;
    const cy = me.y + dy + CARD_H / 2;
    const banned = subtree(lab.steps, id);
    const hit = placed.find((q) => !banned.has(q.step.id) && q.step.kind === "step" && cx >= q.x && cx <= q.x + CARD_W && cy >= q.y && cy <= q.y + CARD_H);
    return hit?.step.id ?? null;
  };
  const target = drag ? targetOf(drag.id, drag.dx, drag.dy) : null;

  const add = (parent: string | null, patch: Partial<LabStep> = {}, after?: string) => {
    const n = newStep(parent, patch);
    const steps = [...lab.steps];
    const i = after ? steps.findIndex((x) => x.id === after) : -1;
    if (i >= 0) steps.splice(i + 1, 0, n);
    else steps.push(n);
    onChange({ ...lab, steps }, true);
    onSelect(n.id);
  };
  /** Chèn bước mới giữa bước này và các con của nó. */
  const insertAfter = (id: string) => {
    const n = newStep(id);
    onChange({ ...lab, steps: [...lab.steps.map((x) => (x.parent === id ? { ...x, parent: n.id } : x)), n] }, true);
    onSelect(n.id);
  };
  const duplicate = (id: string) => {
    const ids = subtree(lab.steps, id);
    const map = new Map([...ids].map((x) => [x, uid()]));
    const copies = lab.steps.filter((x) => ids.has(x.id)).map((x) => ({ ...x, id: map.get(x.id)!, parent: x.id === id ? x.parent : map.get(x.parent!)!, title: x.id === id ? `${x.title} (bản sao)` : x.title }));
    onChange({ ...lab, steps: [...lab.steps, ...copies] }, true);
    onSelect(map.get(id)!);
  };
  const remove = (id: string) => {
    const gone = subtree(lab.steps, id);
    const me = lab.steps.find((x) => x.id === id);
    onChange({ ...lab, steps: lab.steps.filter((x) => !gone.has(x.id)) }, true);
    onSelect(me?.parent ?? null);
  };

  const sel = selected ? pos.get(selected) : undefined;
  const tools: [string, string, () => void, string?][] = sel
    ? sel.step.kind === "output"
      ? [
          ["Copy", "Nhân bản hộp đầu ra (thêm 1 kết quả thử)", () => duplicate(sel.step.id)],
          ["Trash2", "Xoá hộp đầu ra", () => remove(sel.step.id), "danger"],
        ]
      : [
          ["ArrowRight", "Chèn bước tiếp theo", () => insertAfter(sel.step.id)],
          ["GitBranch", "Thêm cách làm khác cho bước này (nhánh song song)", () => add(sel.step.parent, { agent: sel.step.agent }, sel.step.id)],
          ["Target", "Gắn hộp đầu ra vào sau bước này", () => add(sel.step.id, { kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` })],
          ["Copy", "Nhân bản bước này cùng các bước sau nó", () => duplicate(sel.step.id)],
          ["Trash2", "Xoá bước này và các bước sau nó", () => remove(sel.step.id), "danger"],
        ]
    : [];

  return (
    <ScrollView horizontal style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
      <View style={{ width: w, height: h }}>
        {placed.map((p) => {
          const parent = p.step.parent ? pos.get(p.step.parent) : undefined;
          if (!parent) return null;
          const c = p.step.kind === "output" ? OUT : heatOf(heat[p.step.id]).color;
          return <Elbow key={`w-${p.step.id}`} x1={parent.x + CARD_W} y1={parent.y + CARD_H / 2} x2={p.x} y2={p.y + CARD_H / 2} color={tint(c, 0.6)} />;
        })}
        {placed.map((p) => {
          const moving = drag?.id === p.step.id;
          return (
            <DragCard
              key={p.step.id}
              p={moving ? { ...p, x: p.x + drag.dx, y: p.y + drag.dy } : p}
              onTap={() => onSelect(selected === p.step.id ? null : p.step.id)}
              onDrag={(id, dx, dy) => setDrag({ id, dx, dy })}
              onDrop={(id, dx, dy) => {
                const t = targetOf(id, dx, dy);
                setDrag(null);
                if (t) onChange({ ...lab, steps: lab.steps.map((x) => (x.id === id ? { ...x, parent: t } : x)) }, true);
              }}
            >
              <View style={{ opacity: moving ? 0.85 : 1 }}>
                <StepCard step={p.step} heat={heat[p.step.id]} selected={selected === p.step.id} bottleneck={bottleneck === p.step.id} dropTarget={target === p.step.id} s={s} />
              </View>
            </DragCard>
          );
        })}
        {/* Ô chọn chạy thử: chỉ hộp đầu ra. Nhánh chưa có đầu ra thì có nút gắn nhanh. */}
        {placed.map((p) => {
          if (p.step.kind === "output") {
            const on = picked.has(p.step.id);
            return (
              <Pressable
                key={`pick-${p.step.id}`}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`Chọn đầu ra ${p.step.title} để chạy thử`}
                onPress={() => onPick(p.step.id)}
                style={{ position: "absolute", left: p.x + CARD_W + 8, top: p.y + CARD_H / 2 - 12, width: 24, height: 24, borderRadius: 6, borderWidth: 1.5, borderColor: on ? COLOR : s.c.border, backgroundColor: on ? COLOR : "transparent", alignItems: "center", justifyContent: "center" }}
              >
                <Text style={{ color: "#fff", fontSize: 13, fontWeight: "800" }}>{on ? "✓" : ""}</Text>
              </Pressable>
            );
          }
          if (childrenOf(lab.steps, p.step.id).length) return null;
          return (
            <Pressable
              key={`addout-${p.step.id}`}
              accessibilityRole="button"
              accessibilityLabel={`Gắn hộp đầu ra sau ${p.step.title}`}
              onPress={() => add(p.step.id, { kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` })}
              style={{ position: "absolute", left: p.x + CARD_W + 8, top: p.y + CARD_H / 2 - 12, height: 24, paddingHorizontal: 8, borderRadius: 12, borderWidth: 1, borderStyle: "dashed", borderColor: OUT, justifyContent: "center" }}
            >
              <Text style={{ color: OUT, fontSize: 11, fontWeight: "700" }}>+ đầu ra</Text>
            </Pressable>
          );
        })}
        {sel && !drag ? (
          <View style={[s.row, { position: "absolute", left: sel.x, top: Math.max(0, sel.y - 34), gap: 0, borderRadius: 8, borderWidth: 1, borderColor: tint(COLOR, 0.5), backgroundColor: s.c.surface1 }]}>
            {tools.map(([icon, label, fn, tone]) => (
              <IconButton key={label} icon={icon} label={label} tone={tone ?? COLOR} onPress={fn} s={s} />
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

// ---------- step inspector ----------

function Chip({ on, color, text, onPress, s }: { on: boolean; color: string; text: string; onPress(): void; s: Styles }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} onPress={onPress} style={[s.chip, on ? { backgroundColor: color, borderColor: color } : { borderColor: tint(color, 0.45) }]}>
      <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{text}</Text>
    </Pressable>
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
  s,
}: {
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
  const set = (patch: Partial<LabStep>, now = false) => onChange({ ...lab, steps: lab.steps.map((x) => (x.id === step.id ? { ...x, ...patch } : x)) }, now);
  const out = step.kind === "output";
  const h = heatOf(heat);
  const label = (runId: string) => runs.find((r) => r.id === runId)?.label ?? runId;
  const mine = results.filter((r) => r.step === step.id).slice(-6).reverse();
  // Đổi thứ tự giữa các nhánh anh em (trên/dưới trong cây).
  const sibs = lab.steps.filter((x) => x.parent === step.parent);
  const move = (d: -1 | 1) => {
    const i = sibs.findIndex((x) => x.id === step.id);
    const other = sibs[i + d];
    if (!other) return;
    const steps = [...lab.steps];
    const a = steps.findIndex((x) => x.id === step.id);
    const b = steps.findIndex((x) => x.id === other.id);
    [steps[a], steps[b]] = [steps[b], steps[a]];
    onChange({ ...lab, steps }, true);
  };
  const toggleTool = (t: string) => set({ tools: step.tools.includes(t) ? step.tools.filter((x) => x !== t) : [...step.tools, t] }, true);
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(out ? OUT : COLOR, 0.45) }]}>
      <View style={s.row}>
        <Text style={{ fontSize: 16 }}>{out ? "🎯" : "▭"}</Text>
        <TextInput style={[s.input, { fontWeight: "600" }]} value={step.title} onChangeText={(title) => set({ title })} />
        {sibs.length > 1 ? (
          <>
            <IconButton icon="ArrowUp" label="Đưa nhánh này lên trên" onPress={() => move(-1)} s={s} />
            <IconButton icon="ArrowDown" label="Đưa nhánh này xuống dưới" onPress={() => move(1)} s={s} />
          </>
        ) : null}
        <IconButton icon="X" label="Đóng" onPress={() => onSelect(null)} s={s} />
      </View>

      {out ? (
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
            <Text style={s.th}>Ai làm · agent chịu trách nhiệm bước, điều khiển công cụ bên dưới</Text>
            <View style={s.wrap}>
              {AGENTS.map((a) => (
                <Chip key={a.id} on={step.agent === a.id} color={a.color} text={a.id === "Bạn" ? "👤 Bạn tự làm" : `🤖 ${a.id}`} onPress={() => set({ agent: a.id }, true)} s={s} />
              ))}
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Dùng công cụ · có thể chọn nhiều, bỏ trống nếu agent tự làm</Text>
            <View style={s.wrap}>
              {lab.tools.map((t) => (
                <Chip key={t} on={step.tools.includes(t)} color="#64748B" text={t} onPress={() => toggleTool(t)} s={s} />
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
          </View>
          <View style={{ gap: 4 }}>
            <Text style={s.th}>Cách làm</Text>
            <View style={s.wrap}>
              <Chip on={step.mode === "fixed"} color={COLOR} text="Cố định: làm đúng như ghi" onPress={() => set({ mode: "fixed" }, true)} s={s} />
              <Chip on={step.mode === "free"} color={COLOR} text="Tự do: agent tự suy luận cách làm" onPress={() => set({ mode: "free" }, true)} s={s} />
            </View>
            <TextInput
              style={[s.input, { minHeight: 64, textAlignVertical: "top" }]}
              multiline
              value={step.how}
              onChangeText={(how) => set({ how })}
              placeholder={step.mode === "free" ? "Mục tiêu của bước, vd: texture sơn mờ giống concept, dùng app nào cũng được" : "Làm thế nào, skill nào, thông số…"}
              placeholderTextColor={s.c.foregroundMuted}
            />
          </View>
          <View style={[s.row, { flexWrap: "wrap" }]}>
            <Text style={s.th}>Tự sửa tối đa</Text>
            {[0, 1, 2, 3, 5].map((n) => (
              <Chip key={n} on={step.retries === n} color={COLOR} text={n ? `${n} lần` : "Không"} onPress={() => set({ retries: n }, true)} s={s} />
            ))}
            <View style={{ width: 10 }} />
            <Chip on={step.review} color="#F43F5E" text="👤 Dừng cho tôi xem" onPress={() => set({ review: !step.review }, true)} s={s} />
            <View style={s.grow} />
            <IconButton icon="RotateCcw" label="Chạy lại từ bước này, dùng lại kết quả các bước trước" text="Chạy lại từ đây" tone={COLOR} onPress={() => onRerun(step.id)} s={s} />
          </View>
        </>
      )}

      <View style={{ gap: 6 }}>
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
      </View>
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
  const save = useMutation({
    mutationFn: () => scoreRpc({ runId: run.id, score: score.trim() ? Number(score) : null, comment }),
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const path = pathTo(lab.steps, run.leaf);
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
              onBlur={() => save.mutate()}
            />
            <TextInput style={s.input} value={comment} onChangeText={setComment} placeholder="Nhận xét của bạn" placeholderTextColor={s.c.foregroundMuted} onBlur={() => save.mutate()} />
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

function RunBox({
  lab,
  picked,
  rerun,
  runs,
  providers,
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
  onClear(): void;
  onPickAll(): void;
  onStarted(ids: string[]): void;
  s: Styles;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const runRpc = useRpc(labRunRpc);
  const previewRpc = useRpc(labPreviewRpc);
  const [input, setInput] = useState(lab.input);
  const [provider, setProvider] = useState(providers[0] ?? "claude-api/claude-opus");
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => setInput(lab.input), [lab.id]);
  // Chạy lại từ một bước: lượt mới tiếp nối lượt gần nhất đã đi qua bước đó.
  const reuse = rerun ? runs.find((r) => pathTo(lab.steps, r.leaf).some((p) => p.id === rerun)) ?? null : null;
  const leaves = rerun
    ? picked.length
      ? picked
      : outputsOf(lab.steps)
          .filter((l) => pathTo(lab.steps, l.id).some((p) => p.id === rerun))
          .map((l) => l.id)
    : picked;
  const m = useMutation({
    mutationFn: () => runRpc({ labId: lab.id, leaves, input, provider, from: rerun, reuse: reuse?.id ?? null }),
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
      <TextInput style={s.input} value={input} onChangeText={setInput} placeholder="Ảnh concept cho lượt này (bỏ trống = làm từ ý tưởng)" placeholderTextColor={s.c.foregroundMuted} />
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
          Các bước của nhánh "{tail?.title}" thành khối, xếp hàng theo agent (Claude, Codex, Bạn). Sau đó bạn thêm cổng kiểm và ngưỡng ở tab Kiến trúc.
        </Text>
        <TextInput style={s.input} value={name} onChangeText={setName} placeholderTextColor={s.c.foregroundMuted} />
        {m.error ? <Text style={s.error}>{errText(m.error)}</Text> : null}
        <ModalActions onCancel={onClose} confirm="Tạo kiến trúc" onConfirm={() => m.mutate()} busy={m.isPending} s={s} />
      </Modal.Content>
    </Modal>
  );
}


// ---------- tab ----------

export function LabTab({ theme, compact, navigation, onPromoted }: { theme: PluginTheme; compact: boolean; navigation?: Navigation; onPromoted(archId: string): void }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const saveRpc = useRpc(labSaveRpc);
  const deleteRpc = useRpc(labDeleteRpc);
  const q = useLab();
  const d: LabOverview | undefined = q.data;
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Lab | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rerun, setRerun] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [promoteLeaf, setPromoteLeaf] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const current = d?.labs.find((l) => l.id === currentId) ?? d?.labs[0] ?? null;
  useEffect(() => {
    setDraft(current ? structuredClone(current) : null);
    setSelected(null);
    setPicked(new Set());
    setRerun(null);
  }, [current?.id]);

  const save = useMutation({ mutationFn: (lab: Lab) => saveRpc({ lab }), onSuccess: (r) => qc.setQueryData(KEY, r), onError: (e) => toast.error(errText(e)) });
  const remove = useMutation({
    mutationFn: (id: string) => deleteRpc({ id }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setCurrentId(null);
      setConfirmDelete(false);
    },
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const change = (l: Lab, now = false) => {
    setDraft(l);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(l), now ? 0 : 700);
  };

  const heat = (current && d?.heat[current.id]) || {};
  const runs = useMemo(() => (d && current ? d.runs.filter((r) => r.labId === current.id) : []), [d, current?.id]);
  const allResults = useMemo(() => runs.flatMap((r) => d?.results[r.id] ?? []), [runs, d]);
  // Nút thắt: bước có tỉ lệ hỏng cao nhất trong những bước đã chạy.
  const bottleneck = useMemo(() => {
    let best: { id: string; w: number } | null = null;
    for (const [id, h] of Object.entries(heat)) {
      const w = heatOf(h).weak;
      if (w > 0 && (!best || w > best.w)) best = { id, w };
    }
    return best?.id ?? null;
  }, [heat]);

  if (q.error) return <Text style={s.error}>{errText(q.error)}</Text>;
  if (!d) return <Text style={s.muted}>Đang tải…</Text>;

  const step = draft?.steps.find((x) => x.id === selected) ?? null;
  const outputs = draft ? outputsOf(draft.steps) : [];

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Thử nghiệm workflow"
        color={COLOR}
        count={d.labs.length}
        hint="Tìm cách làm khả thi trước khi xây kiến trúc. Mỗi thử nghiệm là một cây: các nhánh dùng chung phần đầu, muốn thử cách khác thì mọc nhánh mới từ bước tốt nhất. Mỗi bước có một agent chịu trách nhiệm (Claude, Codex, hoặc Bạn tự làm) và các công cụ agent đó điều khiển. Gắn hộp 🎯 Đầu ra vào cuối nhánh: mỗi hộp là một kết quả sẽ chạy thử. Kéo thả một bước lên bước khác để chuyển nó sang đó; bấm một bước để hiện thanh công cụ thêm/nhân bản/xoá. Màu là bản đồ điểm yếu từ các lượt chạy thật: xanh ổn, vàng phải sửa nhiều, đỏ hay hỏng, 🔥 nút thắt."
        right={<ZoneButton label="Thử nghiệm mới" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />}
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
        {draft ? (
          <>
            <View style={s.row}>
              <TextInput style={[s.input, { flex: 0, width: 46, textAlign: "center" }]} value={draft.icon} onChangeText={(icon) => change({ ...draft, icon })} />
              <TextInput style={[s.input, { fontWeight: "600" }]} value={draft.name} onChangeText={(name) => change({ ...draft, name })} />
              {save.isPending ? <Text style={s.muted}>Đang lưu…</Text> : null}
              <IconButton icon="Trash2" label="Xoá thử nghiệm" tone="danger" onPress={() => setConfirmDelete(true)} s={s} />
            </View>
            <View style={{ gap: 3 }}>
              <Text style={s.th}>
                Mục tiêu / ý tưởng <Text style={{ fontWeight: "400" }}>· asset cần làm và thế nào là đạt. Chưa có concept thì tả ý tưởng ở đây, bước Concept trong cây sẽ vẽ từ đó</Text>
              </Text>
              <TextInput
                style={[s.input, { minHeight: 44, textAlignVertical: "top" }]}
                multiline
                value={draft.goal}
                onChangeText={(goal) => change({ ...draft, goal })}
                placeholder="vd: Xe pháo sci-fi midpoly vẽ tay, sơn mờ, bánh và nòng tách riêng, chạy được trong Unity"
                placeholderTextColor={s.c.foregroundMuted}
              />
            </View>
            <View style={[s.row, { flexWrap: "wrap", alignItems: "flex-start", gap: 12 }]}>
              <PathField label="Ảnh concept" hint="tuỳ chọn, bỏ trống nếu chưa có" value={draft.input} placeholder="Chưa có: làm từ ý tưởng" onChange={(input) => change({ ...draft, input })} s={s} />
              <PathField label="Thư mục kết quả" hint="mỗi lượt chạy một thư mục con" value={draft.dir} placeholder="Mặc định: ~/.paseo/kmq/lab-work" onChange={(dir) => change({ ...draft, dir })} s={s} />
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
                  <Text style={s.muted}>mọi chat Claude/Codex mới đều gọi được</Text>
                </>
              ) : null}
            </View>

            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Text style={s.strong}>🌳 Cây thử nghiệm</Text>
              <Pill text={`${outputs.length} đầu ra = ${outputs.length} kết quả sẽ thử`} color={OUT} s={s} />
              <View style={s.grow} />
              {AGENTS.map((a) => (
                <Text key={a.id} style={{ color: a.color, fontSize: 11, fontWeight: "700" }}>
                  ▍{a.id}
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

            {!draft.steps.length ? (
              <ZoneButton
                label="Thêm bước đầu tiên"
                icon="Plus"
                color={COLOR}
                onPress={() => {
                  const n = newStep(null, { title: "Concept", agent: "Codex", mode: "free", how: "Có ảnh concept thì dùng; chưa có thì vẽ từ mục tiêu" });
                  change({ ...draft, steps: [n] }, true);
                  setSelected(n.id);
                }}
                s={s}
              />
            ) : (
              <TreeEditor
                lab={draft}
                heat={heat}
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
            )}
            {draft.steps.length ? (
              <View style={[s.row, { flexWrap: "wrap" }]}>
                <IconButton
                  icon="Plus"
                  text="Nhánh gốc mới"
                  label="Thêm một nhánh bắt đầu từ đầu"
                  tone={COLOR}
                  onPress={() => {
                    const n = newStep(null);
                    change({ ...draft, steps: [...draft.steps, n] }, true);
                    setSelected(n.id);
                  }}
                  s={s}
                />
                <Text style={s.muted}>Kéo thả một bước lên bước khác để chuyển sang đó · bấm bước để thêm/nhân bản/xoá</Text>
              </View>
            ) : null}

            {step ? (
              <StepInspector
                lab={draft}
                step={step}
                heat={heat[step.id]}
                results={allResults}
                runs={runs}
                onChange={change}
                onSelect={setSelected}
                onRerun={(id) => setRerun(id)}
                s={s}
              />
            ) : null}

            <RunBox
              lab={draft}
              picked={[...picked]}
              rerun={rerun}
              runs={runs}
              providers={d.providers}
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
                {runs.slice(0, 12).map((r) => (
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
          </>
        ) : null}
      </Section>
      <NewLab open={adding} onClose={() => setAdding(false)} onCreated={(id) => setCurrentId(id)} s={s} />
      {draft ? (
        <PromoteModal
          lab={draft}
          leaf={promoteLeaf}
          onClose={() => setPromoteLeaf(null)}
          onDone={(archId) => {
            setPromoteLeaf(null);
            toast.show("Đã tạo kiến trúc từ nhánh", { variant: "success" });
            onPromoted(archId);
          }}
          s={s}
        />
      ) : null}
      <Modal title="Xoá thử nghiệm?" open={confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(false)}>
        <Modal.Content>
          <Text style={s.text}>Xoá "{current?.name}" cùng các lượt chạy đã ghi. Lịch sử chat và file kết quả vẫn còn.</Text>
          <ModalActions onCancel={() => setConfirmDelete(false)} confirm="Xoá" danger busy={remove.isPending} onConfirm={() => current && remove.mutate(current.id)} s={s} />
        </Modal.Content>
      </Modal>
    </View>
  );
}
