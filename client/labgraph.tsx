// Canvas thử nghiệm kiểu Figma: hộp đặt tự do, kéo nốt phải của một hộp sang hộp khác để nối dây.
// Một nốt cắm được nhiều dây: 1 hộp nối ra 2 hộp = rẽ nhánh; 2 hộp nối vào 1 hộp = 2 việc chạy song song.
import { useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { agentColor, childrenOf, makesCycle, outputsOf, parentsOf, type Lab, type LabStep, type StepHeat } from "../shared/lab";
import { tint, type Styles } from "./styles";
import { IconButton } from "./ui";

export const COLOR = "#A855F7";
export const OUT = "#22C55E";
export const IN = "#3B82F6";
/** Màu tag công cụ: đậm ngang tag agent để hai loại nổi như nhau. */
export const TOOL = "#6366F1";
const W = 188;
const H = 76;
const PORT = 14;
const SNAP = 10;

export const uid = () => Math.random().toString(36).slice(2, 10);
export const newStep = (x: number, y: number, patch: Partial<LabStep> = {}): LabStep => ({
  id: uid(),
  kind: "step",
  x,
  y,
  title: "Bước mới",
  agent: "Claude",
  tools: [],
  mode: "fixed",
  how: "",
  retries: 0,
  review: false,
  ...patch,
});

export interface HeatView {
  color: string;
  text: string;
}

function Line({ x1, y1, x2, y2, color, w = 2 }: { x1: number; y1: number; x2: number; y2: number; color: string; w?: number }) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 0.5) return null;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: (x1 + x2) / 2 - len / 2, top: (y1 + y2) / 2 - w / 2, width: len, height: w, backgroundColor: color, transform: [{ rotate: `${angle}rad` }] }}
    />
  );
}

/** Dây gấp khúc ngang → dọc → ngang; dây đi lùi thì vòng ra ngoài cho khỏi đè hộp. */
function Wire({ x1, y1, x2, y2, color, w }: { x1: number; y1: number; x2: number; y2: number; color: string; w?: number }) {
  if (x2 >= x1 + 24) {
    const mx = x1 + (x2 - x1) / 2;
    return (
      <>
        <Line x1={x1} y1={y1} x2={mx} y2={y1} color={color} w={w} />
        <Line x1={mx} y1={y1} x2={mx} y2={y2} color={color} w={w} />
        <Line x1={mx} y1={y2} x2={x2} y2={y2} color={color} w={w} />
      </>
    );
  }
  const a = x1 + 16;
  const b = x2 - 16;
  const my = y2 > y1 ? Math.max(y1, y2) - H / 2 - 12 : Math.min(y1, y2) + H / 2 + 12;
  const mid = Math.abs(y2 - y1) < H ? Math.max(y1, y2) + H / 2 + 14 : my;
  return (
    <>
      <Line x1={x1} y1={y1} x2={a} y2={y1} color={color} w={w} />
      <Line x1={a} y1={y1} x2={a} y2={mid} color={color} w={w} />
      <Line x1={a} y1={mid} x2={b} y2={mid} color={color} w={w} />
      <Line x1={b} y1={mid} x2={b} y2={y2} color={color} w={w} />
      <Line x1={b} y1={y2} x2={x2} y2={y2} color={color} w={w} />
    </>
  );
}

type Ptr = { clientX: number; clientY: number; button: number };
type Win = { addEventListener(t: string, f: (e: Ptr) => void): void; removeEventListener(t: string, f: (e: Ptr) => void): void };
const win = (globalThis as { window?: Win }).window;

/** Kéo được: báo dx/dy khi kéo, chạm nhẹ = tap. */
function useDrag(onTap: () => void, onMove: (dx: number, dy: number) => void, onEnd: (dx: number, dy: number) => void) {
  const live = useRef({ onTap, onMove, onEnd });
  live.current = { onTap, onMove, onEnd };
  const web = !!win;
  const pointer = useMemo(
    () => ({
      onPointerDown: (e: { nativeEvent: Ptr; stopPropagation(): void; preventDefault(): void }) => {
        const ev = e.nativeEvent;
        if (ev.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        const x0 = ev.clientX;
        const y0 = ev.clientY;
        let moved = false;
        const mv = (m: Ptr) => {
          const dx = m.clientX - x0;
          const dy = m.clientY - y0;
          if (!moved && Math.abs(dx) + Math.abs(dy) <= 4) return;
          moved = true;
          live.current.onMove(dx, dy);
        };
        const up = (u: Ptr) => {
          win!.removeEventListener("pointermove", mv);
          win!.removeEventListener("pointerup", up);
          if (moved) live.current.onEnd(u.clientX - x0, u.clientY - y0);
          else live.current.onTap();
        };
        win!.addEventListener("pointermove", mv);
        win!.addEventListener("pointerup", up);
      },
    }),
    [],
  );
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) > 4) live.current.onMove(g.dx, g.dy);
        },
        onPanResponderRelease: (_e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) <= 4) live.current.onTap();
          else live.current.onEnd(g.dx, g.dy);
        },
        onPanResponderTerminate: () => live.current.onEnd(0, 0),
      }),
    [],
  );
  // Web (Paseo desktop): dùng pointer event thật, PanResponder không bắt được kéo chuột ở đây.
  return (web ? pointer : pan.panHandlers) as object;
}

function Tag({ text, color }: { text: string; color: string }) {
  return (
    <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5, backgroundColor: tint(color, 0.16), borderWidth: 1, borderColor: tint(color, 0.35) }}>
      <Text style={{ color, fontSize: 10, fontWeight: "600" }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

function BoxCard({ step, lab, heat, selected, target, bottleneck, s }: { step: LabStep; lab: Lab; heat: HeatView; selected: boolean; target: boolean; bottleneck: boolean; s: Styles }) {
  const kind = step.kind;
  const tone = kind === "output" ? OUT : kind === "input" ? IN : heat.color;
  const border = target || selected ? COLOR : tone;
  return (
    <View
      style={{
        width: W,
        height: H,
        borderRadius: kind === "step" ? 10 : 22,
        borderWidth: selected || target ? 2 : 1.5,
        borderStyle: kind === "output" && !selected ? "dashed" : "solid",
        borderColor: border,
        backgroundColor: target ? tint(COLOR, 0.28) : selected ? tint(COLOR, 0.14) : tint(tone, 0.1),
        paddingHorizontal: 12,
        paddingVertical: 6,
        gap: 3,
        overflow: "hidden",
      }}
    >
      <Text style={{ color: s.c.foreground, fontSize: 12.5, fontWeight: "600" }} numberOfLines={1}>
        {kind === "output" ? "🎯 " : kind === "input" ? "📥 " : ""}
        {step.title}
      </Text>
      {kind === "step" ? (
        <View style={{ flexDirection: "row", gap: 3, flexWrap: "nowrap", overflow: "hidden" }}>
          <Tag text={step.agent === "Bạn" ? "👤 Bạn" : `🤖 ${step.agent}`} color={agentColor(step.agent)} />
          {step.tools.slice(0, 2).map((t) => (
            <Tag key={t} text={`🛠 ${t}`} color={TOOL} />
          ))}
          {step.tools.length > 2 ? <Tag text={`+${step.tools.length - 2}`} color={TOOL} /> : null}
        </View>
      ) : kind === "output" ? (
        <Text style={{ color: OUT, fontSize: 10, fontWeight: "700" }}>Đầu ra · 1 kết quả thử</Text>
      ) : (
        <Text style={{ color: s.c.foregroundMuted, fontSize: 10 }} numberOfLines={1}>
          {lab.input ? "Ảnh concept + mục tiêu" : "Chỉ có ý tưởng (chưa có concept)"}
        </Text>
      )}
      {kind !== "input" ? (
        <Text style={{ color: kind === "output" ? s.c.foregroundMuted : heat.color, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
          {bottleneck ? "🔥 Nút thắt · " : ""}
          {kind === "step" ? [step.mode === "free" ? "tự do" : "", step.retries ? `↻${step.retries}` : "", step.review ? "👤 duyệt" : "", heat.text].filter(Boolean).join(" · ") : heat.text}
        </Text>
      ) : null}
    </View>
  );
}

function Box({
  step,
  onTap,
  onMove,
  onEnd,
  children,
}: {
  step: LabStep;
  onTap(): void;
  onMove(dx: number, dy: number): void;
  onEnd(dx: number, dy: number): void;
  children: React.ReactNode;
}) {
  const pan = useDrag(onTap, onMove, onEnd);
  return (
    <View {...pan} style={{ position: "absolute", left: step.x, top: step.y, cursor: "grab", userSelect: "none" } as object}>
      {children}
    </View>
  );
}

function Port({ x, y, color, active, label, onMove, onEnd }: { x: number; y: number; color: string; active: boolean; label: string; onMove(dx: number, dy: number): void; onEnd(dx: number, dy: number): void }) {
  const pan = useDrag(() => {}, onMove, onEnd);
  return (
    <View
      {...pan}
      accessibilityLabel={label}
      style={
        {
          position: "absolute",
          left: x - PORT / 2,
          top: y - PORT / 2,
          width: PORT,
          height: PORT,
          borderRadius: PORT / 2,
          borderWidth: 2,
          borderColor: color,
          backgroundColor: active ? color : "#fff",
          cursor: "crosshair",
          userSelect: "none",
        } as object
      }
    />
  );
}

export function GraphEditor({
  lab,
  heat,
  heatOf,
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
  heatOf(h: StepHeat | undefined): HeatView;
  selected: string | null;
  bottleneck: string | null;
  picked: Set<string>;
  onSelect(id: string | null): void;
  onPick(id: string): void;
  onChange(l: Lab, now?: boolean): void;
  s: Styles;
}) {
  const [move, setMove] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [wire, setWire] = useState<{ id: string; side: "out" | "in"; x: number; y: number } | null>(null);
  const [edgeSel, setEdgeSel] = useState<number | null>(null);

  const steps = lab.steps.map((st) => (move?.id === st.id ? { ...st, x: st.x + move.dx, y: st.y + move.dy } : st));
  const byId = new Map(steps.map((x) => [x.id, x]));
  const w = Math.max(900, ...steps.map((p) => p.x + W + 120));
  const h = Math.max(380, ...steps.map((p) => p.y + H + 120));
  const outPt = (st: LabStep) => ({ x: st.x + W, y: st.y + H / 2 });
  const inPt = (st: LabStep) => ({ x: st.x, y: st.y + H / 2 });

  const hitBox = (x: number, y: number, not: string) => steps.find((q) => q.id !== not && x >= q.x - 16 && x <= q.x + W + 16 && y >= q.y - 16 && y <= q.y + H + 16);
  /** Dây hợp lệ: không từ đầu ra, không vào đầu vào, không trùng, không tạo vòng. */
  const canWire = (from: LabStep, to: LabStep) =>
    from.kind !== "output" && to.kind !== "input" && !lab.edges.some((e) => e.from === from.id && e.to === to.id) && !makesCycle(lab, from.id, to.id);
  const wireTarget = (() => {
    if (!wire) return null;
    const me = byId.get(wire.id)!;
    const t = hitBox(wire.x, wire.y, wire.id);
    if (!t) return null;
    return (wire.side === "out" ? canWire(me, t) : canWire(t, me)) ? t.id : null;
  })();

  const connect = (from: string, to: string) => {
    onChange({ ...lab, edges: [...lab.edges, { from, to }] }, true);
  };
  const addAfter = (from: LabStep | null, patch: Partial<LabStep>) => {
    const base = from ?? steps.find((x) => x.kind === "input");
    let x = base ? base.x + W + 50 : 40;
    let y = base ? base.y : 40;
    while (steps.some((q) => Math.abs(q.x - x) < W && Math.abs(q.y - y) < H)) y += H + 24;
    const n = newStep(Math.round(x / SNAP) * SNAP, Math.round(y / SNAP) * SNAP, patch);
    onChange({ ...lab, steps: [...lab.steps, n], edges: from && from.kind !== "output" ? [...lab.edges, { from: from.id, to: n.id }] : lab.edges }, true);
    onSelect(n.id);
  };
  const remove = (id: string) => {
    onChange({ ...lab, steps: lab.steps.filter((x) => x.id !== id), edges: lab.edges.filter((e) => e.from !== id && e.to !== id) }, true);
    onSelect(null);
  };
  const duplicate = (st: LabStep) => {
    const n = { ...st, id: uid(), x: st.x + 24, y: st.y + H + 24, title: `${st.title} (bản sao)` };
    // Bản sao nối cùng đầu vào như bản gốc: thành một cách làm song song để so.
    onChange({ ...lab, steps: [...lab.steps, n], edges: [...lab.edges, ...parentsOf(lab, st.id).map((p) => ({ from: p, to: n.id }))] }, true);
    onSelect(n.id);
  };
  /** Xếp gọn: cột theo độ sâu (đường dài nhất từ đầu vào), hàng theo thứ tự cũ. */
  const tidy = () => {
    const depth = new Map<string, number>();
    const d = (id: string, seen = new Set<string>()): number => {
      if (depth.has(id)) return depth.get(id)!;
      if (seen.has(id)) return 0;
      seen.add(id);
      const ps = parentsOf(lab, id);
      const v = ps.length ? Math.max(...ps.map((p) => d(p, seen) + 1)) : 0;
      depth.set(id, v);
      return v;
    };
    const cols = new Map<number, LabStep[]>();
    for (const st of [...lab.steps].sort((a, b) => a.y - b.y)) {
      const k = st.kind === "input" ? 0 : Math.max(1, d(st.id));
      cols.set(k, [...(cols.get(k) ?? []), st]);
    }
    const tallest = Math.max(...[...cols.values()].map((c) => c.length));
    const pos = new Map<string, { x: number; y: number }>();
    for (const [k, col] of cols) {
      const off = ((tallest - col.length) * (H + 28)) / 2;
      col.forEach((st, i) => pos.set(st.id, { x: 20 + k * (W + 56), y: 20 + off + i * (H + 28) }));
    }
    onChange({ ...lab, steps: lab.steps.map((st) => ({ ...st, ...pos.get(st.id)! })) }, true);
  };

  const sel = selected ? byId.get(selected) : undefined;
  const tools: [string, string, () => void, string?][] = sel
    ? [
        ...(sel.kind !== "output" ? ([["ArrowRight", "Thêm hộp việc nối sau hộp này", () => addAfter(sel, {})]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "output" ? ([["Target", "Thêm hộp đầu ra nối sau hộp này", () => addAfter(sel, { kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` })]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "input" ? ([["Copy", "Nhân bản hộp (nối cùng đầu vào, thành cách làm song song)", () => duplicate(sel)]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "input" ? ([["Trash2", "Xoá hộp và các dây của nó", () => remove(sel.id), "danger"]] as [string, string, () => void, string][]) : []),
      ]
    : [];

  const drawn = wire ? (() => {
    const me = byId.get(wire.id)!;
    const p = wire.side === "out" ? outPt(me) : inPt(me);
    return wire.side === "out" ? { x1: p.x, y1: p.y, x2: wire.x, y2: wire.y } : { x1: wire.x, y1: wire.y, x2: p.x, y2: p.y };
  })() : null;

  return (
    <View style={{ gap: 6 }}>
      <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
        <IconButton icon="Plus" text="Hộp việc" label="Thêm hộp việc (nối sau hộp đang chọn nếu có)" tone={COLOR} onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, {})} s={s} />
        <IconButton
          icon="Target"
          text="Hộp đầu ra"
          label="Thêm hộp đầu ra: mỗi hộp là một kết quả sẽ chạy thử"
          tone={OUT}
          onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, { kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` })}
          s={s}
        />
        <IconButton icon="LayoutGrid" text="Xếp gọn" label="Tự xếp các hộp theo thứ tự làm" onPress={tidy} s={s} />
        <Text style={[s.muted, { fontSize: 11, flexShrink: 1 }]}>Kéo hộp để di chuyển · kéo nốt ● bên phải sang hộp khác để nối dây · bấm chấm giữa dây để xoá dây</Text>
      </View>
      <ScrollView horizontal style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
        <View style={{ width: w, height: h }}>
          {/* Lưới chấm cho dễ căn. */}
          <Pressable accessibilityLabel="Bỏ chọn" onPress={() => (onSelect(null), setEdgeSel(null))} style={{ position: "absolute", left: 0, top: 0, width: w, height: h }} />
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const p = outPt(a);
            const q = inPt(b);
            const on = edgeSel === i;
            const c = on ? "#EF4444" : b.kind === "output" ? tint(OUT, 0.7) : tint("#94A3B8", 0.8);
            return <Wire key={`w${i}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} color={c} w={on ? 3 : 2} />;
          })}
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const p = outPt(a);
            const q = inPt(b);
            const fwd = q.x >= p.x + 24;
            const mx = fwd ? p.x + (q.x - p.x) / 2 : (p.x + q.x) / 2;
            const my = fwd ? (p.y + q.y) / 2 : Math.abs(q.y - p.y) < H ? Math.max(p.y, q.y) + H / 2 + 14 : q.y > p.y ? Math.max(p.y, q.y) - H / 2 - 12 : Math.min(p.y, q.y) + H / 2 + 12;
            const on = edgeSel === i;
            return on ? (
              <Pressable
                key={`x${i}`}
                accessibilityRole="button"
                accessibilityLabel="Xoá dây này"
                onPress={() => {
                  setEdgeSel(null);
                  onChange({ ...lab, edges: lab.edges.filter((_, k) => k !== i) }, true);
                }}
                style={{ position: "absolute", left: mx - 30, top: my - 11, height: 22, paddingHorizontal: 8, borderRadius: 11, backgroundColor: "#EF4444", justifyContent: "center" }}
              >
                <Text style={{ color: "#fff", fontSize: 11, fontWeight: "700" }}>✕ Xoá dây</Text>
              </Pressable>
            ) : (
              <Pressable
                key={`x${i}`}
                accessibilityRole="button"
                accessibilityLabel="Chọn dây"
                onPress={() => setEdgeSel(i)}
                style={{ position: "absolute", left: mx - 6, top: my - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: s.c.surface1, borderWidth: 1.5, borderColor: tint("#94A3B8", 0.9) }}
              />
            );
          })}
          {drawn ? <Wire {...drawn} color={wireTarget ? COLOR : tint(COLOR, 0.6)} w={2.5} /> : null}
          {steps.map((st) => (
            <Box
              key={st.id}
              step={st}
              onTap={() => {
                setEdgeSel(null);
                onSelect(selected === st.id ? null : st.id);
              }}
              onMove={(dx, dy) => setMove({ id: st.id, dx, dy })}
              onEnd={(dx, dy) => {
                setMove(null);
                const o = lab.steps.find((x) => x.id === st.id)!;
                const x = Math.max(0, Math.round((o.x + dx) / SNAP) * SNAP);
                const y = Math.max(0, Math.round((o.y + dy) / SNAP) * SNAP);
                if (x !== o.x || y !== o.y) onChange({ ...lab, steps: lab.steps.map((q) => (q.id === st.id ? { ...q, x, y } : q)) }, true);
              }}
            >
              <View style={{ opacity: move?.id === st.id ? 0.85 : 1 }}>
                <BoxCard step={st} lab={lab} heat={st.kind === "step" ? heatOf(heat[st.id]) : st.kind === "output" ? heatOf(heat[st.id]) : { color: IN, text: "" }} selected={selected === st.id} target={wireTarget === st.id} bottleneck={bottleneck === st.id} s={s} />
              </View>
            </Box>
          ))}
          {/* Nốt: đầu vào chỉ có nốt phải, đầu ra chỉ có nốt trái. */}
          {steps.map((st) => {
            const nodes = [];
            const startWire = (side: "out" | "in") => (dx: number, dy: number) => {
              const p = side === "out" ? outPt(st) : inPt(st);
              setWire({ id: st.id, side, x: p.x + dx, y: p.y + dy });
            };
            const endWire = (side: "out" | "in") => (dx: number, dy: number) => {
              const p = side === "out" ? outPt(st) : inPt(st);
              const t = hitBox(p.x + dx, p.y + dy, st.id);
              setWire(null);
              if (!t) return;
              if (side === "out" && canWire(st, t)) connect(st.id, t.id);
              if (side === "in" && canWire(t, st)) connect(t.id, st.id);
            };
            if (st.kind !== "input") {
              const p = inPt(st);
              nodes.push(<Port key={`i${st.id}`} x={p.x} y={p.y} color={st.kind === "output" ? OUT : "#94A3B8"} active={parentsOf(lab, st.id).length > 0} label={`Nốt vào của ${st.title}: kéo sang hộp trước để nối`} onMove={startWire("in")} onEnd={endWire("in")} />);
            }
            if (st.kind !== "output") {
              const p = outPt(st);
              nodes.push(<Port key={`o${st.id}`} x={p.x} y={p.y} color={st.kind === "input" ? IN : COLOR} active={childrenOf(lab, st.id).length > 0} label={`Nốt ra của ${st.title}: kéo sang hộp sau để nối`} onMove={startWire("out")} onEnd={endWire("out")} />);
            }
            return nodes;
          })}
          {/* Ô chọn chạy thử cạnh hộp đầu ra. */}
          {steps
            .filter((st) => st.kind === "output")
            .map((st) => {
              const on = picked.has(st.id);
              return (
                <Pressable
                  key={`pick-${st.id}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`Chọn đầu ra ${st.title} để chạy thử`}
                  onPress={() => onPick(st.id)}
                  style={{ position: "absolute", left: st.x + W + 8, top: st.y + H / 2 - 12, width: 24, height: 24, borderRadius: 6, borderWidth: 1.5, borderColor: on ? COLOR : s.c.border, backgroundColor: on ? COLOR : s.c.surface1, alignItems: "center", justifyContent: "center" }}
                >
                  <Text style={{ color: "#fff", fontSize: 13, fontWeight: "800" }}>{on ? "✓" : ""}</Text>
                </Pressable>
              );
            })}
          {sel && !move && !wire && tools.length ? (
            <View style={[s.row, { position: "absolute", left: sel.x, top: Math.max(0, sel.y - 36), gap: 0, borderRadius: 8, borderWidth: 1, borderColor: tint(COLOR, 0.5), backgroundColor: s.c.surface1 }]}>
              {tools.map(([icon, label, fn, tone]) => (
                <IconButton key={label} icon={icon} label={label} tone={tone ?? COLOR} onPress={fn} s={s} />
              ))}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}
