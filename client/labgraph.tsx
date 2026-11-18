// Canvas thử nghiệm kiểu Figma: hộp đặt tự do, kéo nốt phải của một hộp sang hộp khác để nối dây.
// Một nốt cắm được nhiều dây: 1 hộp nối ra 2 hộp = rẽ nhánh; 2 hộp nối vào 1 hộp = 2 việc chạy song song.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { agentColor, childrenOf, isCheck, KINDS, makesCycle, outputsOf, parentsOf, type Lab, type LabStep, type StepHeat, type StepKind } from "../shared/lab";
import { tint, type Styles } from "./styles";
import { Icon } from "@getpaseo/plugin/client/ui";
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
/** Chiều cao khung nhìn canvas; nội dung lớn hơn thì giữ chuột giữa để kéo xem. */
const VIEW_H = 520;
const BG_ID = "kmq-labgraph-bg";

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
  min: 7,
  ...patch,
});

/** Hộp kiểm mới: tên + số vòng sửa mặc định theo loại. */
export const checkPatch = (kind: StepKind, agent = "Claude"): Partial<LabStep> =>
  kind === "gate"
    ? { kind, title: "Cổng kiểm", retries: 2, agent }
    : kind === "judge"
      ? { kind, title: "Chấm điểm", retries: 2, agent: agent === "Codex" ? "Claude" : "Codex" }
      : { kind, title: "Bạn duyệt", agent: "Bạn" };

export interface HeatView {
  color: string;
  text: string;
}

function Line({ x1, y1, x2, y2, color, w = 2 }: { x1: number; y1: number; x2: number; y2: number; color: string; w?: number }) {
  // Nối dài thêm nửa nét mỗi đầu để các đoạn cong liền mạch, không hở khớp.
  const len = Math.hypot(x2 - x1, y2 - y1) + w;
  if (len < 0.5 + w) return null;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: (x1 + x2) / 2 - len / 2, top: (y1 + y2) / 2 - w / 2, width: len, height: w, backgroundColor: color, transform: [{ rotate: `${angle}rad` }] }}
    />
  );
}

/** Đường cong Bezier kiểu Figma/node editor: ra ngang từ nốt phải, vào ngang nốt trái.
 *  Tay cầm dài theo khoảng cách nên dây đi lùi tự uốn thành chữ S, không gãy khúc hay nhảy đường khi kéo hộp. */
function bez(x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1;
  const k = dx >= 0 ? Math.max(40, dx * 0.5) : Math.min(160, 60 + Math.abs(dx) * 0.35 + Math.abs(y2 - y1) * 0.15);
  const c1x = x1 + k;
  const c2x = x2 - k;
  return (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2,
      y: u * u * u * y1 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y2,
    };
  };
}
export const wireMid = (x1: number, y1: number, x2: number, y2: number) => bez(x1, y1, x2, y2)(0.5);

function Wire({ x1, y1, x2, y2, color, w }: { x1: number; y1: number; x2: number; y2: number; color: string; w?: number }) {
  const f = bez(x1, y1, x2, y2);
  const n = Math.min(24, Math.max(8, Math.round((Math.abs(x2 - x1) + Math.abs(y2 - y1)) / 28)));
  const pts = Array.from({ length: n + 1 }, (_, i) => f(i / n));
  return (
    <>
      {pts.slice(1).map((p, i) => (
        <Line key={i} x1={pts[i].x} y1={pts[i].y} x2={p.x} y2={p.y} color={color} w={w} />
      ))}
    </>
  );
}

type Ptr = { clientX: number; clientY: number; button: number; buttons?: number; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
type Win = {
  addEventListener(t: string, f: (e: Ptr) => void): void;
  removeEventListener(t: string, f: (e: Ptr) => void): void;
  requestAnimationFrame(f: () => void): number;
};
const win = (globalThis as { window?: Win }).window;

/** Theo dõi kéo chuột trên cả cửa sổ; gộp pointermove theo khung hình (rAF) cho mượt, không render thừa. */
function track(x0: number, y0: number, onMove: (dx: number, dy: number, e: Ptr) => void, onUp: (dx: number, dy: number, moved: boolean, e: Ptr) => void, slop = 4) {
  let moved = false;
  let last: Ptr | null = null;
  let held: Ptr | null = null; // vị trí cuối cùng lúc còn giữ chuột
  let queued = false;
  const flush = () => {
    queued = false;
    if (last && moved) onMove(last.clientX - x0, last.clientY - y0, last);
  };
  const mv = (m: Ptr) => {
    // Nhả chuột ở ngoài cửa sổ/khung plugin thì không có pointerup: thấy hết nút bấm là coi như đã thả,
    // tránh hộp "dính" theo chuột rồi nhảy tới chỗ bấm kế tiếp.
    if (m.buttons === 0) return up(held ?? { ...m, clientX: x0, clientY: y0 });
    if (!moved && Math.abs(m.clientX - x0) + Math.abs(m.clientY - y0) <= slop) return;
    moved = true;
    last = m;
    held = m;
    if (!queued) {
      queued = true;
      win!.requestAnimationFrame(flush);
    }
  };
  let done = false;
  // Mất focus (alt-tab) giữa chừng: kết thúc kéo, không coi là một cú bấm.
  const blur = () => {
    if (!moved) {
      moved = true;
      held = { clientX: x0, clientY: y0, button: 0 };
    }
    up(held ?? { clientX: x0, clientY: y0, button: 0 });
  };
  function up(u: Ptr) {
    if (done) return;
    done = true;
    win!.removeEventListener("pointermove", mv);
    win!.removeEventListener("pointerup", up);
    win!.removeEventListener("pointercancel", up);
    win!.removeEventListener("blur", blur as never);
    last = null;
    onUp(u.clientX - x0, u.clientY - y0, moved, u);
  }
  win!.addEventListener("blur", blur as never);
  win!.addEventListener("pointermove", mv);
  win!.addEventListener("pointerup", up);
  win!.addEventListener("pointercancel", up);
}

const ZMIN = 0.25;
const ZMAX = 2;
/** Khung nhìn hiện tại (pan + zoom): đổi độ dịch chuột (px màn hình) thành độ dịch trên canvas. */
type ViewT = { x: number; y: number; z: number };
const ZoomCtx = createContext<{ current: ViewT }>({ current: { x: 0, y: 0, z: 1 } });

/** Kéo được: báo dx/dy khi kéo, chạm nhẹ = tap (kèm cờ Shift/Ctrl để chọn thêm). */
function useDrag(onTap: (add: boolean) => void, onMove0: (dx: number, dy: number) => void, onEnd0: (dx: number, dy: number) => void) {
  const view = useContext(ZoomCtx);
  const v0 = useRef<ViewT>(view.current);
  // Trừ phần khung nhìn đã trôi trong lúc kéo (lăn chuột/touchpad) để hộp luôn dính đúng con trỏ.
  const conv = (dx: number, dy: number): [number, number] => {
    const v = view.current;
    return [(dx - (v.x - v0.current.x)) / v.z, (dy - (v.y - v0.current.y)) / v.z];
  };
  const onMove = (dx: number, dy: number) => onMove0(...conv(dx, dy));
  const onEnd = (dx: number, dy: number) => onEnd0(...conv(dx, dy));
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
        v0.current = { ...view.current };
        const add = !!(ev.shiftKey || ev.ctrlKey || ev.metaKey);
        track(
          ev.clientX,
          ev.clientY,
          (dx, dy) => live.current.onMove(dx, dy),
          (dx, dy, moved) => (moved ? live.current.onEnd(dx, dy) : live.current.onTap(add)),
        );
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
          if (Math.abs(g.dx) + Math.abs(g.dy) <= 4) live.current.onTap(false);
          else live.current.onEnd(g.dx, g.dy);
        },
        onPanResponderTerminate: () => live.current.onEnd(0, 0),
      }),
    [],
  );
  // Web (Paseo desktop): dùng pointer event thật, PanResponder không bắt được kéo chuột ở đây.
  return (web ? pointer : pan.panHandlers) as object;
}

/** Tag trung tính trên hộp: nền xám mờ, chữ màu chữ phụ; agent chỉ có một chấm màu nhỏ để nhận ra mà không lấn màu nhiệt của hộp. */
function Tag({ text, dot, tool, s }: { text: string; dot?: string; tool?: boolean; s: Styles }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9, backgroundColor: tint("#94A3B8", 0.12), flexShrink: 1 }}>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} /> : null}
      {tool ? <Icon name="Wrench" size={9} color={s.c.foregroundMuted} /> : null}
      <Text style={{ color: s.c.foreground, fontSize: 10, fontWeight: "600" }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

function BoxCard({ step, lab, heat, selected, target, bottleneck, s }: { step: LabStep; lab: Lab; heat: HeatView; selected: boolean; target: boolean; bottleneck: boolean; s: Styles }) {
  const kind = step.kind;
  const check = isCheck(kind);
  const k = KINDS[kind];
  const tone = kind === "output" ? OUT : kind === "input" ? IN : heat.color;
  const border = target || selected ? COLOR : check ? k.color : tone;
  return (
    <View
      style={{
        width: W,
        height: H,
        // Đầu vào / đầu ra bo tròn hẳn thành viên thuốc để khác hộp việc vuông góc.
        borderRadius: kind === "step" ? 10 : check ? 4 : H / 2,
        borderWidth: selected || target ? 2 : check ? 2 : 1.5,
        borderLeftWidth: check ? 6 : selected || target ? 2 : 1.5,
        borderStyle: kind === "output" && !selected ? "dashed" : "solid",
        borderColor: border,
        backgroundColor: target ? tint(COLOR, 0.28) : selected ? tint(COLOR, 0.14) : tint(tone, 0.1),
        paddingHorizontal: kind === "step" || check ? 12 : 24,
        paddingVertical: 6,
        gap: 3,
        overflow: "hidden",
      }}
    >
      <Text style={{ color: s.c.foreground, fontSize: 12.5, fontWeight: "600" }} numberOfLines={1}>
        {kind === "step" ? "" : `${k.icon} `}
        {step.title}
      </Text>
      {check ? (
        <Text style={{ color: k.color, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
          {k.label}
          {kind === "judge" ? ` · ${step.agent} chấm · ≥${step.min}đ` : kind === "gate" && step.tools.length ? ` · ${step.tools.join(", ")}` : ""}
        </Text>
      ) : kind === "step" ? (
        <View style={{ flexDirection: "row", gap: 3, flexWrap: "nowrap", overflow: "hidden" }}>
          <Tag text={step.agent === "Bạn" ? "Bạn" : step.agent} dot={agentColor(step.agent)} s={s} />
          {step.tools.slice(0, 2).map((t) => (
            <Tag key={t} text={t} tool s={s} />
          ))}
          {step.tools.length > 2 ? <Tag text={`+${step.tools.length - 2}`} s={s} /> : null}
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
          {kind === "step" || check ? [step.mode === "free" && kind === "step" ? "tự do" : "", step.retries ? (check ? `trượt→sửa ≤${step.retries}` : `↻${step.retries}`) : "", step.review ? "👤 duyệt" : "", heat.text].filter(Boolean).join(" · ") : heat.text}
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
  onTap(add: boolean): void;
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

/** Khung nhìn: trên web là vùng cố định tự pan (chuột giữa); trên mobile giữ ScrollView cũ. */
function Viewport({
  web,
  viewRef,
  onDown,
  onMenu,
  overlay,
  panning,
  pan,
  frame,
  bg,
  children,
}: {
  web: boolean;
  viewRef: React.MutableRefObject<unknown>;
  onDown(e: unknown): void;
  onMenu(e: unknown): void;
  overlay: React.ReactNode;
  panning: boolean;
  pan: { x: number; y: number; z: number };
  frame: object;
  bg: React.ReactNode;
  children: React.ReactNode;
}) {
  if (!web) return <ScrollView horizontal style={frame}>{children}</ScrollView>;
  return (
    <View
      ref={viewRef as never}
      {...({ onPointerDown: onDown, onContextMenu: onMenu, onAuxClick: (e: { preventDefault(): void }) => e.preventDefault() } as object)}
      style={[frame, { height: VIEW_H, overflow: "hidden", cursor: panning ? "grabbing" : "default", userSelect: "none" } as object]}
    >
      {bg}
      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, transformOrigin: "0px 0px", transform: [{ translateX: pan.x }, { translateY: pan.y }, { scale: pan.z }] } as object}>
        {children}
      </View>
      {overlay}
    </View>
  );
}

type MenuItem = { icon: string; text: string; run(): void; tone?: string; key?: string } | null;
/** Menu chuột phải nổi tại con trỏ; null = vạch ngăn. */
function ContextMenu({ x, y, maxX, items, close, s }: { x: number; y: number; maxX: number; items: MenuItem[]; close(): void; s: Styles }) {
  const rows = items.filter((it, i) => it || (i > 0 && items[i - 1])); // bỏ vạch ngăn đôi
  const h = rows.reduce((a, it) => a + (it ? 28 : 9), 8);
  return (
    <View
      {...({ onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onContextMenu: (e: { preventDefault(): void; stopPropagation(): void }) => (e.preventDefault(), e.stopPropagation()) } as object)}
      style={{
        position: "absolute",
        left: Math.max(4, Math.min(x, maxX - 232)),
        top: Math.max(4, Math.min(y, VIEW_H - h - 4)),
        minWidth: 220,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: s.c.border,
        backgroundColor: s.c.surface1,
        shadowColor: "#000",
        shadowOpacity: 0.35,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 4 },
        zIndex: 50,
      }}
    >
      {rows.map((it, i) =>
        it ? (
          <MenuRow key={i} it={it} close={close} s={s} />
        ) : (
          <View key={i} style={{ height: 1, marginVertical: 4, backgroundColor: s.c.border }} />
        ),
      )}
    </View>
  );
}

function MenuRow({ it, close, s }: { it: NonNullable<MenuItem>; close(): void; s: Styles }) {
  const color = it.tone === "danger" ? s.c.statusDanger : it.tone ?? s.c.foreground;
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={it.text}
      onPress={() => {
        close();
        it.run();
      }}
      style={(({ hovered }: { hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 8, height: 28, paddingHorizontal: 10, backgroundColor: hovered ? tint(COLOR, 0.18) : "transparent" })) as never}
    >
      <Icon name={it.icon} size={14} color={color} />
      <Text style={{ color, fontSize: 12.5, flex: 1 }}>{it.text}</Text>
      {it.key ? <Text style={{ color: s.c.foregroundMuted, fontSize: 11 }}>{it.key}</Text> : null}
    </Pressable>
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
  const [move, setMove] = useState<{ ids: Set<string>; dx: number; dy: number } | null>(null);
  const [wire, setWire] = useState<{ id: string; side: "out" | "in"; x: number; y: number } | null>(null);
  /** Dây đang chọn, nhận theo "from>to" (không theo vị trí trong mảng, vì mảng đổi khi thêm/xoá dây). */
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const ek = (e: { from: string; to: string }) => `${e.from}>${e.to}`;
  /** Nhiều hộp được chọn (quét chuột hoặc Shift/Ctrl + bấm). */
  const [multi, setMulti] = useState<Set<string>>(new Set());
  /** Độ dịch khung nhìn (giữ chuột giữa để kéo). */
  const [pan, setPan] = useState({ x: 0, y: 0, z: 1 });
  const zoomRef = useRef<ViewT>(pan);
  zoomRef.current = pan;
  /** Zoom giữ nguyên điểm dưới con trỏ (mx, my tính theo khung nhìn). */
  const zoomAt = (z: number | ((cur: number) => number), mx: number, my: number) =>
    setPan((p) => {
      const nz = Math.min(ZMAX, Math.max(ZMIN, typeof z === "function" ? z(p.z) : z));
      return { x: mx - ((mx - p.x) * nz) / p.z, y: my - ((my - p.y) * nz) / p.z, z: nz };
    });
  const zoomBy = (f: number) => zoomAt(pan.z * f, 300, VIEW_H / 2);
  // Lăn chuột: Ctrl/⌘ + lăn (hoặc pinch trên touchpad) = zoom quanh con trỏ; lăn thường = cuộn khung nhìn, Shift = cuộn ngang.
  useEffect(() => {
    const el = viewRef.current as { addEventListener?(t: string, f: (e: WheelLike) => void, o?: object): void; removeEventListener?(t: string, f: (e: WheelLike) => void): void } | null;
    if (!win || !el?.addEventListener) return;
    type WheelLike = Ptr & { deltaX: number; deltaY: number; deltaMode: number; preventDefault(): void };
    const onWheel = (e: WheelLike) => {
      if (!focused.current) return; // chưa bấm vào bảng: để trang cuộn bình thường
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        const r = viewRef.current?.getBoundingClientRect?.() ?? { left: 0, top: 0 };
        zoomAt((z) => z * Math.exp((-e.deltaY * k) / 300), e.clientX - r.left, e.clientY - r.top);
      } else {
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        setPan((p) => ({ ...p, x: p.x - dx * k, y: p.y - dy * k }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener?.("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [panning, setPanning] = useState(false);
  const [menu, setMenu] = useState<{ vx: number; vy: number; vw: number; cx: number; cy: number; box: string | null } | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const viewRef = useRef<{ getBoundingClientRect?(): { left: number; top: number } } | null>(null);
  /** Bảng chỉ "bắt" lăn chuột/phím tắt sau khi được bấm vào; bấm ra ngoài thì nhả, lăn qua chỉ cuộn trang như thường. */
  const focused = useRef(false);
  const [active, setActive] = useState(false);
  const live = useRef({ lab, multi, selected, pan });
  live.current = { lab, multi, selected, pan };

  const chosen = (id: string) => multi.has(id) || (multi.size === 0 && selected === id);
  const steps = lab.steps.map((st) => (move?.ids.has(st.id) ? { ...st, x: st.x + move.dx, y: st.y + move.dy } : st));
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
    const me = byId.get(wire.id);
    if (!me) return null;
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
  /** Chèn hộp ngay sau `from`: các dây đi ra của `from` chuyển sang đi ra từ hộp mới, các hộp sau dịch phải. */
  const insertAfter = (from: LabStep, patch: Partial<LabStep>) => {
    const n = newStep(from.x + W + 50, from.y, patch);
    const kids = new Set(childrenOf(lab, from.id));
    // Dịch mọi hộp phía sau sang phải cho có chỗ.
    const after = new Set<string>();
    const stack = [...kids];
    while (stack.length) {
      const c = stack.pop()!;
      if (after.has(c)) continue;
      after.add(c);
      stack.push(...childrenOf(lab, c));
    }
    const steps2 = lab.steps.map((q) => (after.has(q.id) ? { ...q, x: q.x + W + 50 } : q));
    const edges2 = lab.edges.map((e) => (e.from === from.id ? { from: n.id, to: e.to } : e));
    onChange({ ...lab, steps: [...steps2, n], edges: [...edges2, { from: from.id, to: n.id }] }, true);
    onSelect(n.id);
  };
  const removeMany = (ids: Set<string>) => {
    const l = live.current.lab;
    // Hộp đầu vào không xoá được.
    const del = new Set([...ids].filter((id) => l.steps.find((x) => x.id === id)?.kind !== "input"));
    if (!del.size) return;
    onChange({ ...l, steps: l.steps.filter((x) => !del.has(x.id)), edges: l.edges.filter((e) => !del.has(e.from) && !del.has(e.to)) }, true);
    setMulti(new Set());
    setEdgeSel(null);
    setWire(null);
    setMove(null);
    onSelect(null);
  };
  const remove = (id: string) => removeMany(new Set([id]));

  // Phím tắt kiểu Figma: Delete/Backspace xoá hộp đang chọn, Esc bỏ chọn. Bỏ qua khi đang gõ chữ.
  useEffect(() => {
    if (!win) return;
    const onKey = (e: Ptr & { key?: string; target?: { tagName?: string; isContentEditable?: boolean } }) => {
      // Chỉ nhận phím khi lần bấm chuột gần nhất nằm trong bảng (không xoá nhầm khi đang ở modal/nút khác).
      if (!focused.current) return;
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
      const { multi: m, selected: sl } = live.current;
      if (e.key === "Escape") {
        setMenu(null);
        setMulti(new Set());
        onSelect(null);
      } else if ((e.key === "Delete" || e.key === "Backspace") && (m.size || sl)) {
        removeMany(m.size ? m : new Set([sl!]));
      }
    };
    // Linux: bấm chuột giữa = dán đoạn chữ đang bôi đen (primary selection) vào ô nhập dưới con trỏ.
    // Chuột giữa ở đây dùng để pan, nên chặn kiểu dán này để chữ lạ không tự chui vào các ô (vd ô Nhờ AI).
    let mid = 0;
    const onDown = (e: Ptr & { preventDefault(): void; target?: unknown }) => {
      const el = viewRef.current as { contains?(n: unknown): boolean } | null;
      focused.current = !!el?.contains?.(e.target);
      setActive(focused.current);
      if (e.button === 1) {
        mid = Date.now();
        e.preventDefault();
      }
    };
    const onPaste = (e: Ptr & { preventDefault(): void }) => {
      if (Date.now() - mid < 800) e.preventDefault();
    };
    // Bấm vào bảng = bật. Dùng pointerdown ở pha capture: hộp/nền gọi preventDefault trên pointerdown nên mousedown không tới.
    // Focus bàn phím chuyển ra ngoài bảng (Tab, modal mở) cũng tắt, kẻo Backspace xoá nhầm hộp.
    const onFocusIn = (e: { target?: unknown }) => {
      const el = viewRef.current as { contains?(n: unknown): boolean } | null;
      if (focused.current && !el?.contains?.(e.target)) {
        focused.current = false;
        setActive(false);
      }
    };
    win.addEventListener("keydown", onKey as (e: Ptr) => void);
    (win as unknown as { addEventListener(t: string, f: unknown, o?: object): void }).addEventListener("pointerdown", onDown, { capture: true });
    win.addEventListener("focusin", onFocusIn as (e: Ptr) => void);
    win.addEventListener("paste", onPaste as (e: Ptr) => void);
    return () => {
      win.removeEventListener("keydown", onKey as (e: Ptr) => void);
      (win as unknown as { removeEventListener(t: string, f: unknown, o?: object): void }).removeEventListener("pointerdown", onDown, { capture: true });
      win.removeEventListener("focusin", onFocusIn as (e: Ptr) => void);
      win.removeEventListener("paste", onPaste as (e: Ptr) => void);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Chuột trên nền canvas: giữ chuột giữa = pan (ở bất cứ đâu), chuột trái trên nền trống = quét chọn. */
  const onViewDown = (e: { nativeEvent: Ptr & { target?: { id?: string } }; preventDefault(): void }) => {
    const ev = e.nativeEvent;
    setMenu(null);
    if (ev.button === 1) {
      e.preventDefault(); // chặn auto-scroll của trình duyệt
      setPanning(true);
      let lx = 0;
      let ly = 0;
      track(
        ev.clientX,
        ev.clientY,
        (dx, dy) => {
          const [ddx, ddy] = [dx - lx, dy - ly];
          lx = dx;
          ly = dy;
          setPan((p) => ({ ...p, x: p.x + ddx, y: p.y + ddy }));
        },
        () => setPanning(false),
        0,
      );
      return;
    }
    if (ev.button !== 0 || ev.target?.id !== BG_ID) return;
    e.preventDefault();
    const r = viewRef.current?.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const p = live.current.pan;
    const x0 = (ev.clientX - r.left - p.x) / p.z;
    const y0 = (ev.clientY - r.top - p.y) / p.z;
    const add = !!(ev.shiftKey || ev.ctrlKey || ev.metaKey);
    const base = add ? new Set(live.current.multi.size ? live.current.multi : live.current.selected ? [live.current.selected] : []) : new Set<string>();
    track(
      ev.clientX,
      ev.clientY,
      (dx, dy) => setMarquee({ x0, y0, x1: x0 + dx / p.z, y1: y0 + dy / p.z }),
      (dx0, dy0, moved) => {
        const dx = dx0 / p.z;
        const dy = dy0 / p.z;
        setMarquee(null);
        setEdgeSel(null);
        if (!moved) {
          if (!add) {
            setMulti(new Set());
            onSelect(null);
          }
          return;
        }
        const [ax, bx] = [Math.min(x0, x0 + dx), Math.max(x0, x0 + dx)];
        const [ay, by] = [Math.min(y0, y0 + dy), Math.max(y0, y0 + dy)];
        // Chạm một phần cũng tính (giống Figma khi quét qua).
        for (const st of live.current.lab.steps) if (st.x < bx && st.x + W > ax && st.y < by && st.y + H > ay) base.add(st.id);
        const ids = [...base];
        setMulti(ids.length > 1 ? new Set(ids) : new Set());
        onSelect(ids.length === 1 ? ids[0] : null);
      },
    );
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
  const outPatch = (): Partial<LabStep> => ({ kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` });
  /** Thêm hộp ngay tại chỗ bấm chuột phải (toạ độ canvas). */
  const addAt = (x: number, y: number, patch: Partial<LabStep>) => {
    const n = newStep(Math.max(0, Math.round((x - W / 2) / SNAP) * SNAP), Math.max(0, Math.round((y - H / 2) / SNAP) * SNAP), patch);
    onChange({ ...lab, steps: [...lab.steps, n] }, true);
    setMulti(new Set());
    onSelect(n.id);
  };
  /** Menu chuột phải: lệnh theo ngữ cảnh (trên hộp / trên nhóm chọn / trên nền). */
  const menuItems = (() => {
    if (!menu) return [];
    type It = { icon: string; text: string; run(): void; tone?: string; key?: string } | null;
    const it: It[] = [];
    const box = menu.box ? byId.get(menu.box) : undefined;
    if (box && multi.size > 1 && multi.has(box.id)) {
      it.push({ icon: "Trash2", text: `Xoá ${multi.size} hộp đang chọn`, run: () => removeMany(multi), tone: "danger", key: "Delete" });
    } else if (box) {
      if (box.kind !== "output") {
        it.push({ icon: "ArrowRight", text: "Thêm hộp việc nối sau", run: () => addAfter(box, {}) });
        it.push({ icon: "ShieldCheck", text: "Chèn 🚦 cổng kiểm ngay sau", run: () => insertAfter(box, checkPatch("gate", box.agent)), tone: KINDS.gate.color });
        it.push({ icon: "Scale", text: "Chèn ⚖️ chấm điểm ngay sau", run: () => insertAfter(box, checkPatch("judge", box.agent)), tone: KINDS.judge.color });
        it.push({ icon: "UserCheck", text: "Chèn 👤 người duyệt ngay sau", run: () => insertAfter(box, checkPatch("review")), tone: KINDS.review.color });
        it.push({ icon: "Target", text: "Thêm hộp đầu ra nối sau", run: () => addAfter(box, outPatch()), tone: OUT });
      }
      if (box.kind !== "input") {
        it.push({ icon: "Copy", text: "Nhân bản (cách làm song song)", run: () => duplicate(box) });
        it.push({ icon: "Trash2", text: "Xoá hộp", run: () => remove(box.id), tone: "danger", key: "Delete" });
      }
    } else {
      it.push({ icon: "Plus", text: "Thêm hộp việc ở đây", run: () => addAt(menu.cx, menu.cy, {}), tone: COLOR });
      it.push({ icon: "ShieldCheck", text: "Thêm 🚦 cổng kiểm ở đây", run: () => addAt(menu.cx, menu.cy, checkPatch("gate")), tone: KINDS.gate.color });
      it.push({ icon: "Scale", text: "Thêm ⚖️ chấm điểm ở đây", run: () => addAt(menu.cx, menu.cy, checkPatch("judge")), tone: KINDS.judge.color });
      it.push({ icon: "UserCheck", text: "Thêm 👤 người duyệt ở đây", run: () => addAt(menu.cx, menu.cy, checkPatch("review")), tone: KINDS.review.color });
      it.push({ icon: "Target", text: "Thêm hộp đầu ra ở đây", run: () => addAt(menu.cx, menu.cy, outPatch()), tone: OUT });
      it.push(null);
      it.push({ icon: "LayoutGrid", text: "Xếp gọn", run: tidy });
      if (multi.size > 1) it.push({ icon: "Trash2", text: `Xoá ${multi.size} hộp đang chọn`, run: () => removeMany(multi), tone: "danger", key: "Delete" });
    }
    it.push(null);
    it.push({ icon: "ZoomIn", text: "Phóng to", run: () => zoomAt(pan.z * 1.25, menu.vx, menu.vy), key: "Ctrl+lăn" });
    it.push({ icon: "ZoomOut", text: "Thu nhỏ", run: () => zoomAt(pan.z / 1.25, menu.vx, menu.vy) });
    it.push({ icon: "Search", text: `Zoom 100% (đang ${Math.round(pan.z * 100)}%)`, run: () => zoomAt(1, menu.vx, menu.vy) });
    it.push({ icon: "Crosshair", text: "Về gốc", run: () => setPan({ x: 0, y: 0, z: 1 }) });
    return it;
  })();
  const onMenu = (e: { nativeEvent: Ptr; preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (viewRef.current as { getBoundingClientRect?(): { left: number; top: number; width: number } } | null)?.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 9999 };
    const vx = e.nativeEvent.clientX - r.left;
    const vy = e.nativeEvent.clientY - r.top;
    const cx = (vx - pan.x) / pan.z;
    const cy = (vy - pan.y) / pan.z;
    const hit = [...steps].reverse().find((q) => cx >= q.x && cx <= q.x + W && cy >= q.y && cy <= q.y + H);
    if (hit && !multi.has(hit.id)) {
      setMulti(new Set());
      onSelect(hit.id);
    }
    setEdgeSel(null);
    setMenu({ vx, vy, vw: r.width, cx, cy, box: hit?.id ?? null });
  };
  const tools: [string, string, () => void, string?][] = sel
    ? [
        ...(sel.kind !== "output" ? ([["ArrowRight", "Thêm hộp việc nối sau hộp này", () => addAfter(sel, {})]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "output" ? ([["Target", "Thêm hộp đầu ra nối sau hộp này", () => addAfter(sel, { kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` })]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "input" ? ([["Copy", "Nhân bản hộp (nối cùng đầu vào, thành cách làm song song)", () => duplicate(sel)]] as [string, string, () => void][]) : []),
        ...(sel.kind !== "input" ? ([["Trash2", "Xoá hộp và các dây của nó", () => remove(sel.id), "danger"]] as [string, string, () => void, string][]) : []),
      ]
    : [];

  const drawn = wire && byId.has(wire.id) ? (() => {
    const me = byId.get(wire.id)!;
    const p = wire.side === "out" ? outPt(me) : inPt(me);
    return wire.side === "out" ? { x1: p.x, y1: p.y, x2: wire.x, y2: wire.y } : { x1: wire.x, y1: wire.y, x2: p.x, y2: p.y };
  })() : null;

  return (
    <View style={{ gap: 6 }}>
      {win ? null : (
        <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
          <IconButton icon="Plus" text="Hộp việc" label="Thêm hộp việc (nối sau hộp đang chọn nếu có)" tone={COLOR} onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, {})} s={s} />
          <IconButton icon="Target" text="Hộp đầu ra" label="Thêm hộp đầu ra: mỗi hộp là một kết quả sẽ chạy thử" tone={OUT} onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, outPatch())} s={s} />
          <IconButton icon="LayoutGrid" text="Xếp gọn" label="Tự xếp các hộp theo thứ tự làm" onPress={tidy} s={s} />
        </View>
      )}
      <ZoomCtx.Provider value={zoomRef}>
      <Viewport
        web={!!win}
        viewRef={viewRef}
        onDown={onViewDown}
        onMenu={onMenu}
        overlay={
          <>
            {menu ? <ContextMenu x={menu.vx} y={menu.vy} maxX={menu.vw} items={menuItems} close={() => setMenu(null)} s={s} /> : null}
            {/* Góc dưới: mức zoom + gợi ý gọn, bấm để về 100%. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đặt zoom 100%"
              onPress={() => setPan((p) => ({ ...p, z: 1 }))}
              style={{ position: "absolute", right: 8, bottom: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: s.c.surface1, borderWidth: 1, borderColor: s.c.border }}
            >
              <Text style={[s.muted, { fontSize: 11 }]}>
                {multi.size > 1 ? `${multi.size} hộp đang chọn · ` : ""}
                {Math.round(pan.z * 100)}% · {active ? "chuột phải để xem lệnh" : "bấm vào bảng để lăn chuột cuộn/zoom"}
              </Text>
            </Pressable>
          </>
        }
        panning={panning}
        pan={pan}
        frame={{ borderRadius: 10, borderWidth: 1, borderColor: active ? tint(COLOR, 0.7) : s.c.border, backgroundColor: s.c.surface0 }}
        bg={<View nativeID={BG_ID} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />}
      >
        <View pointerEvents="box-none" style={{ width: w, height: h }}>
          {win ? null : <Pressable accessibilityLabel="Bỏ chọn" onPress={() => (onSelect(null), setEdgeSel(null))} style={{ position: "absolute", left: 0, top: 0, width: w, height: h }} />}
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const p = outPt(a);
            const q = inPt(b);
            const on = edgeSel === ek(e);
            const c = on ? "#EF4444" : b.kind === "output" ? tint(OUT, 0.7) : tint("#94A3B8", 0.8);
            return <Wire key={`w${i}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} color={c} w={on ? 3 : 2} />;
          })}
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const p = outPt(a);
            const q = inPt(b);
            const { x: mx, y: my } = wireMid(p.x, p.y, q.x, q.y);
            const on = edgeSel === ek(e);
            return on ? (
              <Pressable
                key={`x${i}`}
                accessibilityRole="button"
                accessibilityLabel="Xoá dây này"
                onPress={() => {
                  setEdgeSel(null);
                  onChange({ ...lab, edges: lab.edges.filter((x) => ek(x) !== ek(e)) }, true);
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
                onPress={() => setEdgeSel(ek(e))}
                style={{ position: "absolute", left: mx - 6, top: my - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: s.c.surface1, borderWidth: 1.5, borderColor: tint("#94A3B8", 0.9) }}
              />
            );
          })}
          {drawn ? <Wire {...drawn} color={wireTarget ? COLOR : tint(COLOR, 0.6)} w={2.5} /> : null}
          {steps.map((st) => (
            <Box
              key={st.id}
              step={st}
              onTap={(add) => {
                setEdgeSel(null);
                if (add) {
                  // Shift/Ctrl + bấm: thêm/bớt hộp khỏi nhóm chọn.
                  const m = new Set(multi.size ? multi : selected ? [selected] : []);
                  if (m.has(st.id)) m.delete(st.id);
                  else m.add(st.id);
                  setMulti(m.size > 1 ? m : new Set());
                  onSelect(m.size === 1 ? [...m][0] : null);
                  return;
                }
                if (multi.size) {
                  setMulti(new Set());
                  onSelect(st.id);
                  return;
                }
                onSelect(selected === st.id ? null : st.id);
              }}
              // Kéo một hộp thuộc nhóm chọn thì cả nhóm đi theo, giữ nguyên khoảng cách.
              onMove={(dx, dy) => setMove({ ids: multi.has(st.id) ? multi : new Set([st.id]), dx, dy })}
              onEnd={(dx, dy) => {
                setMove(null);
                const l = live.current.lab;
                const ids = live.current.multi.has(st.id) ? live.current.multi : new Set([st.id]);
                const group = l.steps.filter((q) => ids.has(q.id));
                // Không cho cả nhóm lọt ra ngoài mép trái/trên; bước nhảy theo lưới.
                const sx = Math.max(Math.round(dx / SNAP) * SNAP, -Math.min(...group.map((q) => q.x)));
                const sy = Math.max(Math.round(dy / SNAP) * SNAP, -Math.min(...group.map((q) => q.y)));
                if (sx || sy) onChange({ ...l, steps: l.steps.map((q) => (ids.has(q.id) ? { ...q, x: q.x + sx, y: q.y + sy } : q)) }, true);
              }}
            >
              <View style={{ opacity: move?.ids.has(st.id) ? 0.85 : 1 }}>
                <BoxCard step={st} lab={lab} heat={st.kind === "input" ? { color: IN, text: "" } : heatOf(heat[st.id])} selected={chosen(st.id)} target={wireTarget === st.id} bottleneck={bottleneck === st.id} s={s} />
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
          {marquee ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                left: Math.min(marquee.x0, marquee.x1),
                top: Math.min(marquee.y0, marquee.y1),
                width: Math.abs(marquee.x1 - marquee.x0),
                height: Math.abs(marquee.y1 - marquee.y0),
                borderWidth: 1,
                borderColor: COLOR,
                backgroundColor: tint(COLOR, 0.1),
              }}
            />
          ) : null}
          {!win && sel && multi.size === 0 && !move && !wire && tools.length ? (
            <View style={[s.row, { position: "absolute", left: sel.x, top: Math.max(0, sel.y - 36), gap: 0, borderRadius: 8, borderWidth: 1, borderColor: tint(COLOR, 0.5), backgroundColor: s.c.surface1 }]}>
              {tools.map(([icon, label, fn, tone]) => (
                <IconButton key={label} icon={icon} label={label} tone={tone ?? COLOR} onPress={fn} s={s} />
              ))}
            </View>
          ) : null}
        </View>
      </Viewport>
      </ZoomCtx.Provider>
    </View>
  );
}
