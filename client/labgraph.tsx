// Canvas thử nghiệm kiểu Figma: hộp đặt tự do, kéo nốt phải của một hộp sang hộp khác để nối dây.
// Một nốt cắm được nhiều dây: 1 hộp nối ra 2 hộp = rẽ nhánh; 2 hộp nối vào 1 hộp = 2 việc chạy song song.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { agentColor, childrenOf, isCheck, KINDS, makesCycle, outputsOf, parentsOf, type Lab, type LabStep, type StepHeat, type StepKind } from "../shared/lab";
import { tint, type Styles } from "./styles";
import { Icon } from "@getpaseo/plugin/client/ui";
import { IconButton } from "./ui";

export const COLOR = "#A855F7";
export const OUT = "#22C55E";
export const IN = "#3B82F6";
/** Màu tag công cụ: đậm ngang tag agent để hai loại nổi như nhau. */
export const TOOL = "#6366F1";
/** Màu "đang chạy": line sáng + vòng sáng trên hộp đang làm. */
export const LIVE = "#22D3EE";
/** Màu đường gióng khi kéo hộp thẳng hàng với hộp khác. */
const GUIDE_C = "#F472B6";
/** Khoảng hút vào đường gióng (px màn hình). */
const GUIDE_TOL = 6;
import { H, hOf, RV, straighten, W, wOf } from "./layout";
const PORT = 14;
const SNAP = 10;
/** Chiều cao khung nhìn canvas mặc định; kéo thanh dưới canvas để đổi, nhớ cho lần sau. */
const VIEW_H = 520;
const SIZE_KEY = "kmq-labgraph-size";
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const store = (): Store | undefined => {
  try {
    return (globalThis as { localStorage?: Store }).localStorage;
  } catch {
    return undefined;
  }
};
/** Cỡ khung đã chỉnh lần trước (chiều cao canvas, bề rộng bảng thông tin). */
type ViewPrefs = { h: number; side: number; bg: string };
function loadSize(): ViewPrefs {
  try {
    const v = JSON.parse(store()?.getItem(SIZE_KEY) ?? "null") as { h?: unknown; side?: unknown; bg?: unknown } | null;
    if (v && typeof v.h === "number" && typeof v.side === "number") return { h: v.h, side: v.side, bg: typeof v.bg === "string" ? v.bg : "" };
  } catch {
    // Không đọc được: dùng cỡ mặc định.
  }
  return { h: VIEW_H, side: 360, bg: "" };
}
/** Màu nền canvas chọn được ("" = theo theme). */
const BG_SWATCHES = ["", "#161616", "#1E1E1E", "#26282C", "#1A2230", "#1D2A24", "#272033", "#E9EBEF", "#F7F5F0"];
function saveSize(v: ViewPrefs) {
  try {
    store()?.setItem(SIZE_KEY, JSON.stringify(v));
  } catch {
    // Không lưu được thì thôi, lần sau về cỡ mặc định.
  }
}

/** Trộn 2 màu hex (#rrggbb hoặc #rrggbbaa): t=0 ra a, t=1 ra b. Màu không phải hex thì giữ a. */
export function mixHex(a: string, b: string, t: number): string {
  const p = (h: string) => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h) ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : null);
  const x = p(a);
  const y = p(b);
  if (!x || !y) return a;
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}
const BG_ID = "kmq-labgraph-bg";
const SIDE_ID = "kmq-labgraph-side";
/** Bảng thông tin đặt thành cột bên phải khi khung đủ rộng, hẹp hơn thì nổi đè bên phải canvas. */
const SIDE_MIN_ROW = 860;

/** Tiến độ các lượt đang chạy, vẽ thẳng lên đồ thị. */
export interface LiveView {
  /** Hộp đang làm → nhãn lượt chạy. */
  current: Map<string, string>;
  /** Hộp đã xong trong lượt đang chạy. */
  done: Set<string>;
  /** "from>to" → đã đi qua / đang đi vào hộp đang làm. */
  edges: Map<string, "done" | "active">;
}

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
      style={{ position: "absolute", left: (x1 + x2) / 2 - len / 2, top: (y1 + y2) / 2 - w / 2, width: len, height: w, borderRadius: w / 2, backgroundColor: color, transform: [{ rotate: `${angle}rad` }] }}
    />
  );
}

/** Đường cong Bezier kiểu Figma/node editor: ra ngang từ nốt phải, vào ngang nốt trái.
 *  Tay cầm dài theo khoảng cách nên dây đi lùi tự uốn thành chữ S, không gãy khúc hay nhảy đường khi kéo hộp. */
type Vec = readonly [number, number];
/** Hình học một dây: 2 đầu, hướng ra của mép nguồn (n1) và hướng ra của mép đích (n2), độ dài tay cầm k. */
export type WireGeo = { x1: number; y1: number; x2: number; y2: number; n1?: Vec; n2?: Vec; k?: number };

function bez(x1: number, y1: number, x2: number, y2: number, n1?: Vec, n2?: Vec, kk?: number) {
  let c1x: number, c1y: number, c2x: number, c2y: number;
  if (n1 && n2) {
    // Tay cầm theo hướng mép: ra vuông góc khỏi mép nguồn, vào vuông góc vào mép đích.
    const k = kk ?? Math.min(140, Math.max(30, Math.hypot(x2 - x1, y2 - y1) * 0.45));
    c1x = x1 + n1[0] * k;
    c1y = y1 + n1[1] * k;
    c2x = x2 + n2[0] * k;
    c2y = y2 + n2[1] * k;
  } else {
    const dx = x2 - x1;
    const k = dx >= 0 ? Math.max(40, dx * 0.5) : Math.min(160, 60 + Math.abs(dx) * 0.35 + Math.abs(y2 - y1) * 0.15);
    c1x = x1 + k;
    c1y = y1;
    c2x = x2 - k;
    c2y = y2;
  }
  return (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2,
      y: u * u * u * y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y2,
    };
  };
}
export const wireMid = (g: WireGeo) => bez(g.x1, g.y1, g.x2, g.y2, g.n1, g.n2, g.k)(0.5);

type Side = "l" | "r" | "t" | "b";
const NORMAL: Record<Side, Vec> = { l: [-1, 0], r: [1, 0], t: [0, -1], b: [0, 1] };

/** Dây kiểu node editor Blender: cong mượt (nhiều đoạn, đầu tròn), màu chuyển dần từ nốt ra sang nốt vào, viền tối cho nổi trên nền. */
function Wire({ x1, y1, x2, y2, n1, n2, k, color, color2, outline, arrow, w = 2 }: WireGeo & { color: string; color2?: string; outline?: string; arrow?: boolean; w?: number }) {
  const f = bez(x1, y1, x2, y2, n1, n2, k);
  const n = Math.min(56, Math.max(14, Math.round((Math.abs(x2 - x1) + Math.abs(y2 - y1)) / 9)));
  const pts = Array.from({ length: n + 1 }, (_, i) => f(i / n));
  const seg = pts.slice(1);
  return (
    <>
      {outline
        ? seg.map((p, i) => <Line key={`o${i}`} x1={pts[i].x} y1={pts[i].y} x2={p.x} y2={p.y} color={outline} w={w + 2.5} />)
        : null}
      {seg.map((p, i) => (
        <Line key={i} x1={pts[i].x} y1={pts[i].y} x2={p.x} y2={p.y} color={color2 ? mixHex(color, color2, (i + 0.5) / n) : color} w={w} />
      ))}
      {arrow ? <Arrow pts={pts} color={color2 ?? color} outline={outline} w={w} /> : null}
    </>
  );
}

/** Mũi tên ở đầu dây vào hộp đích, chỉ chiều chạy (dây không còn luôn đi trái → phải). */
function Arrow({ pts, color, outline, w }: { pts: { x: number; y: number }[]; color: string; outline?: string; w: number }) {
  const a = pts[pts.length - 1];
  const b = pts[Math.max(0, pts.length - 3)];
  const len = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const ux = (a.x - b.x) / len;
  const uy = (a.y - b.y) / len;
  // Mũi nằm lùi ra khỏi mép một chút để không bị nốt nối che.
  const tip = { x: a.x - ux * 8, y: a.y - uy * 8 };
  const L = 8 + w;
  const wing = (sgn: number) => ({ x: tip.x - ux * L + -uy * sgn * L * 0.6, y: tip.y - uy * L + ux * sgn * L * 0.6 });
  const l = wing(1);
  const r = wing(-1);
  return (
    <>
      {outline ? <Line x1={tip.x} y1={tip.y} x2={l.x} y2={l.y} color={outline} w={w + 2.5} /> : null}
      {outline ? <Line x1={tip.x} y1={tip.y} x2={r.x} y2={r.y} color={outline} w={w + 2.5} /> : null}
      <Line x1={tip.x} y1={tip.y} x2={l.x} y2={l.y} color={color} w={w + 0.5} />
      <Line x1={tip.x} y1={tip.y} x2={r.x} y2={r.y} color={color} w={w + 0.5} />
    </>
  );
}

/** Chấm sáng chạy dọc dây đang dẫn vào hộp đang làm. */
function FlowDot({ x1, y1, x2, y2, n1, n2, k, t }: WireGeo & { t: Animated.Value }) {
  const f = bez(x1, y1, x2, y2, n1, n2, k);
  const n = 16;
  const ins = Array.from({ length: n + 1 }, (_, i) => i / n);
  const pts = ins.map(f);
  const tx = t.interpolate({ inputRange: ins, outputRange: pts.map((p) => p.x - 5) });
  const ty = t.interpolate({ inputRange: ins, outputRange: pts.map((p) => p.y - 5) });
  return (
    <Animated.View
      pointerEvents="none"
      style={{ position: "absolute", left: 0, top: 0, width: 10, height: 10, borderRadius: 5, backgroundColor: "#fff", borderWidth: 2, borderColor: LIVE, shadowColor: LIVE, shadowOpacity: 1, shadowRadius: 8, transform: [{ translateX: tx }, { translateY: ty }] }}
    />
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

/** Lục giác đặc (không viền), vẽ bằng 2 tam giác + 1 khối giữa. */
function Hex({ w, h, inset, color }: { w: number; h: number; inset: number; color: string }) {
  const hh = h - inset * 2;
  const t = hh * 0.36;
  const tri = (side: "l" | "r") => ({
    width: 0,
    height: 0,
    borderTopWidth: hh / 2,
    borderBottomWidth: hh / 2,
    borderTopColor: "transparent",
    borderBottomColor: "transparent",
    ...(side === "l" ? { borderRightWidth: t, borderRightColor: color } : { borderLeftWidth: t, borderLeftColor: color }),
  });
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: inset, top: inset, width: w - inset * 2, height: hh, flexDirection: "row" }}>
      <View style={tri("l")} />
      <View style={{ flex: 1, backgroundColor: color }} />
      <View style={tri("r")} />
    </View>
  );
}

/** Hình riêng để nhận ra ngay: 🚦 cổng kiểm = lục giác; 👤 người duyệt = nút tròn nhỏ. */
function ShapeCard({
  step,
  heat,
  selected,
  target,
  bottleneck,
  hovered,
  candidate,
  live,
  body,
  s,
}: {
  step: LabStep;
  heat: HeatView;
  selected: boolean;
  target: boolean;
  bottleneck: boolean;
  hovered?: boolean;
  candidate?: boolean;
  live?: boolean;
  body: string;
  s: Styles;
}) {
  const k = KINDS[step.kind];
  const kc = k.color;
  const edge = live ? LIVE : target || candidate ? COLOR : selected ? s.c.foreground : hovered ? mixHex(kc, "#ffffff", 0.25) : kc;
  const bw = live ? 3 : selected || target ? 2.5 : 1.75;
  const fill = target ? mixHex(body, COLOR, 0.25) : live ? body : mixHex(body, kc, 0.12);
  const status = [step.retries && step.kind === "gate" ? `trượt→sửa ≤${step.retries}` : "", heat.text].filter(Boolean).join(" · ");
  if (step.kind === "gate") {
    const pad = H * 0.36 + 2;
    return (
      <View style={{ width: W, height: H }}>
        <Hex w={W} h={H} inset={0} color={edge} />
        <Hex w={W} h={H} inset={bw} color={fill} />
        <View pointerEvents="none" style={{ position: "absolute", left: pad, right: pad, top: 0, bottom: 0, justifyContent: "center", alignItems: "center", gap: 2 }}>
          <Text style={{ color: s.c.foreground, fontSize: 11.5, fontWeight: "700" }} numberOfLines={1}>
            {k.icon} {step.title}
            {bottleneck ? " 🔥" : ""}
          </Text>
          <Text style={{ color: kc, fontSize: 9.5, fontWeight: "700" }} numberOfLines={1}>
            {k.label}
            {step.tools.length ? ` · ${step.tools.join(", ")}` : ""}
          </Text>
          {status ? (
            <Text style={{ color: heat.color, fontSize: 9.5, fontWeight: "600" }} numberOfLines={1}>
              {status}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }
  // Người duyệt: chỉ một nút tròn màu với icon; tên hiện khi rê chuột, thông tin đầy đủ khi bấm.
  return (
    <View style={{ width: RV, height: RV }}>
      <View
        style={{
          width: RV,
          height: RV,
          borderRadius: RV / 2,
          backgroundColor: live ? LIVE : target ? COLOR : kc,
          borderWidth: selected || target || candidate || live ? 3 : 0,
          borderStyle: candidate && !target ? "dashed" : "solid",
          borderColor: selected ? s.c.foreground : COLOR,
          alignItems: "center",
          justifyContent: "center",
          shadowColor: kc,
          shadowOpacity: hovered ? 0.6 : 0,
          shadowRadius: 10,
        }}
      >
        <Icon name="UserCheck" size={20} color="#ffffff" />
      </View>
      {bottleneck ? <Text style={{ position: "absolute", right: -6, top: -8, fontSize: 12 }}>🔥</Text> : null}
      {hovered || selected ? (
        <View pointerEvents="none" style={{ position: "absolute", top: RV + 4, left: RV / 2 - 90, width: 180, alignItems: "center" }}>
          <Text style={{ color: s.c.foreground, fontSize: 11, fontWeight: "600", backgroundColor: s.c.surface2, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: "hidden" }} numberOfLines={1}>
            👤 {step.title}
            {heat.text ? ` · ${heat.text}` : ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** Màu "loại" của hộp: dùng cho thanh tiêu đề, nốt và dây (như màu socket của Blender). */
export function kindColor(st: LabStep): string {
  return st.kind === "output" ? OUT : st.kind === "input" ? IN : isCheck(st.kind) ? KINDS[st.kind].color : COLOR;
}

/** Hộp kiểu node Blender: thanh tiêu đề màu theo loại, thân tối, viền sáng khi chọn. */
function BoxCard({
  step,
  lab,
  heat,
  selected,
  target,
  bottleneck,
  hovered,
  candidate,
  live,
  s,
}: {
  /** Bước đang làm: thanh tiêu đề và thân nhuộm màu sáng. */
  live?: boolean;
  step: LabStep;
  lab: Lab;
  heat: HeatView;
  selected: boolean;
  target: boolean;
  bottleneck: boolean;
  /** Chuột đang lướt qua: viền rõ hơn để biết bấm/kéo được. */
  hovered?: boolean;
  /** Đang kéo dây và hộp này nhận được dây: viền nét đứt gợi ý chỗ thả. */
  candidate?: boolean;
  s: Styles;
}) {
  const kind = step.kind;
  const check = isCheck(kind);
  const k = KINDS[kind];
  const kc = kindColor(step);
  const body = live ? mixHex(mixHex(s.c.surface1, "#000000", 0.08), LIVE, 0.2) : mixHex(s.c.surface1, "#000000", 0.08);
  // Hộp việc thường: tiêu đề dịu (chỉ ánh màu), để hộp kiểm/đầu vào/đầu ra và bước đang làm nổi hơn.
  const head = live ? LIVE : kind === "step" ? mixHex(kc, body, 0.8) : mixHex(kc, body, 0.45);
  if (kind === "gate" || kind === "review") return <ShapeCard step={step} heat={heat} selected={selected} target={target} bottleneck={bottleneck} hovered={hovered} candidate={candidate} live={live} body={body} s={s} />;
  const headText = live ? "#06202A" : s.c.foreground;
  const border = live ? LIVE : target ? COLOR : selected ? s.c.foreground : candidate ? COLOR : hovered ? mixHex(s.c.foregroundMuted, body, 0.3) : mixHex("#000000", body, 0.35);
  const status =
    kind === "input"
      ? lab.input
        ? "Ảnh concept + mục tiêu"
        : "Chỉ có ý tưởng (chưa có concept)"
      : kind === "output"
        ? `1 kết quả thử${heat.text ? ` · ${heat.text}` : ""}`
        : [step.mode === "free" && kind === "step" ? "tự do" : "", step.retries ? (check ? `trượt→sửa ≤${step.retries}` : `↻${step.retries}`) : "", step.review ? "👤 duyệt" : "", heat.text].filter(Boolean).join(" · ");
  return (
    <View
      style={{
        width: W,
        height: H,
        borderRadius: 7,
        borderWidth: live ? 2.5 : selected || target ? 2 : 1,
        borderStyle: candidate && !target ? "dashed" : "solid",
        borderColor: border,
        backgroundColor: target ? mixHex(body, COLOR, 0.25) : body,
        overflow: "hidden",
      }}
    >
      {/* Thanh tiêu đề */}
      <View style={{ height: 22, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 7, backgroundColor: head }}>
        <Icon name={live ? "Play" : "ChevronDown"} size={11} color={headText} />
        <Text style={{ color: headText, fontSize: 11.5, fontWeight: live ? "800" : kind === "step" ? "500" : "600", flex: 1 }} numberOfLines={1}>
          {kind === "step" ? "" : `${k.icon} `}
          {step.title}
        </Text>
        {bottleneck ? <Text style={{ fontSize: 10 }}>🔥</Text> : null}
        {kind !== "input" && kind !== "output" ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: heat.color }} /> : null}
      </View>
      {/* Thân: dòng "ai làm / công cụ" và dòng trạng thái */}
      <View style={{ flex: 1, paddingHorizontal: 9, paddingVertical: 5, gap: 4, justifyContent: "center" }}>
        {check ? (
          <Text style={{ color: kc, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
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
        ) : (
          <Text style={{ color: kc, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
            {kind === "output" ? "Đầu ra" : "Đầu vào"}
          </Text>
        )}
        <Text style={{ color: kind === "step" || check ? heat.color : s.c.foregroundMuted, fontSize: 10, fontWeight: "600" }} numberOfLines={1}>
          {status || " "}
        </Text>
      </View>
    </View>
  );
}

function Box({
  step,
  lifted,
  onTap,
  onMove,
  onEnd,
  onHover,
  children,
}: {
  step: LabStep;
  /** Đang bị kéo: nhấc lên (đổ bóng, phóng nhẹ, nằm trên cùng). */
  lifted: boolean;
  onTap(add: boolean): void;
  onMove(dx: number, dy: number): void;
  onEnd(dx: number, dy: number): void;
  onHover(on: boolean): void;
  children: React.ReactNode;
}) {
  const pan = useDrag(onTap, onMove, onEnd);
  return (
    <View
      {...pan}
      {...({ onPointerEnter: () => onHover(true), onPointerLeave: () => onHover(false) } as object)}
      style={
        {
          position: "absolute",
          left: step.x,
          top: step.y,
          cursor: lifted ? "grabbing" : "grab",
          userSelect: "none",
          zIndex: lifted ? 30 : undefined,
          transform: [{ scale: lifted ? 1.03 : 1 }],
          shadowColor: "#000",
          shadowOpacity: lifted ? 0.35 : 0,
          shadowRadius: lifted ? 18 : 0,
          shadowOffset: { width: 0, height: lifted ? 10 : 0 },
          borderRadius: step.kind === "review" ? RV / 2 : 7,
        } as object
      }
    >
      {children}
    </View>
  );
}

function Port({
  x,
  y,
  color,
  active,
  hot,
  dim,
  small,
  label,
  onMove,
  onEnd,
}: {
  /** Làm mờ theo hộp của nó (chế độ tập trung). */
  dim?: number;
  /** Hộp nhỏ (nút tròn người duyệt): vùng bắt chuột hẹp hơn, chừa chỗ bấm/kéo chính nút. */
  small?: boolean;
  x: number;
  y: number;
  color: string;
  active: boolean;
  /** Hộp của nốt đang được trỏ / đang kéo dây: nốt to ra cho dễ bắt. */
  hot: boolean;
  label: string;
  onMove(dx: number, dy: number): void;
  onEnd(dx: number, dy: number): void;
}) {
  const pan = useDrag(() => {}, onMove, onEnd);
  const [over, setOver] = useState(false);
  const size = over ? 16 : hot ? 13 : 11;
  return (
    <View
      {...pan}
      {...({ onPointerEnter: () => setOver(true), onPointerLeave: () => setOver(false) } as object)}
      accessibilityLabel={label}
      style={
        {
          position: "absolute",
          // Vùng bắt chuột rộng hơn chấm vẽ: không phải nhắm thật trúng mới kéo được dây.
          left: x - (small ? 9 : 14),
          top: y - (small ? 9 : 14),
          width: small ? 18 : 28,
          height: small ? 18 : 28,
          alignItems: "center",
          justifyContent: "center",
          cursor: "crosshair",
          userSelect: "none",
          zIndex: 25,
          opacity: over ? 1 : dim ?? 1,
        } as object
      }
    >
      <View
        pointerEvents="none"
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          // Socket kiểu Blender: chấm màu đặc, viền tối; chưa nối thì tối hơn một chút.
          borderWidth: 1.5,
          borderColor: "#111111",
          backgroundColor: active || over ? color : mixHex(color, "#000000", 0.35),
          alignItems: "center",
          justifyContent: "center",
          shadowColor: color,
          shadowOpacity: over ? 0.8 : 0,
          shadowRadius: over ? 8 : 0,
        }}
      >
        {over ? <Text style={{ color: "#fff", fontSize: 11, fontWeight: "800", lineHeight: 12 }}>+</Text> : null}
      </View>
    </View>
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
  height,
  children,
}: {
  height: number;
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
      style={[frame, { height, overflow: "hidden", cursor: panning ? "grabbing" : "default", userSelect: "none" } as object]}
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
function ContextMenu({ x, y, maxX, maxY, items, close, s }: { x: number; y: number; maxX: number; maxY: number; items: MenuItem[]; close(): void; s: Styles }) {
  const rows = items.filter((it, i) => it || (i > 0 && items[i - 1])); // bỏ vạch ngăn đôi
  const h = rows.reduce((a, it) => a + (it ? 28 : 9), 8);
  return (
    <View
      {...({ onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onContextMenu: (e: { preventDefault(): void; stopPropagation(): void }) => (e.preventDefault(), e.stopPropagation()) } as object)}
      style={{
        position: "absolute",
        left: Math.max(4, Math.min(x, maxX - 232)),
        top: Math.max(4, Math.min(y, maxY - h - 4)),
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

/** Nút icon nhỏ trên thanh công cụ góc canvas; rê chuột hiện chú thích. */
function ToolBtn({ icon, label, on, onPress, s }: { icon: string; label: string; on?: boolean; onPress(): void; s: Styles }) {
  const [over, setOver] = useState(false);
  return (
    <View {...({ onPointerEnter: () => setOver(true), onPointerLeave: () => setOver(false) } as object)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={{ width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: on || over ? tint(COLOR, 0.2) : "transparent" }}
      >
        <Icon name={icon} size={15} color={on || over ? COLOR : s.c.foregroundMuted} />
      </Pressable>
      {over ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 32, right: 0, width: 200, alignItems: "flex-end" }}>
          <Text style={{ color: s.c.foreground, fontSize: 11, backgroundColor: s.c.surface2, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, overflow: "hidden" }}>{label}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Thanh kéo để giãn khung: "row" = kéo dọc đổi chiều cao, "col" = kéo ngang đổi bề rộng. */
function Grip({ dir, onStart, onDrag, onDone, s, style }: { dir: "row" | "col"; onStart(): void; onDrag(dx: number, dy: number): void; onDone(): void; s: Styles; style?: object }) {
  const [over, setOver] = useState(false);
  const [on, setOn] = useState(false);
  if (!win) return null;
  return (
    <View
      accessibilityLabel={dir === "row" ? "Kéo để đổi chiều cao canvas" : "Kéo để đổi bề rộng bảng thông tin"}
      {...({
        onPointerDown: (e: { nativeEvent: Ptr; preventDefault(): void; stopPropagation(): void }) => {
          const ev = e.nativeEvent;
          if (ev.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          setOn(true);
          onStart();
          track(ev.clientX, ev.clientY, (dx, dy) => onDrag(dx, dy), () => (setOn(false), onDone()), 0);
        },
        onPointerEnter: () => setOver(true),
        onPointerLeave: () => setOver(false),
      } as object)}
      style={[{ cursor: dir === "row" ? "ns-resize" : "ew-resize", alignItems: "center", justifyContent: "center", userSelect: "none" } as object, style]}
    >
      <View style={{ width: dir === "row" ? 48 : 4, height: dir === "row" ? 4 : 48, borderRadius: 2, backgroundColor: over || on ? COLOR : s.c.border }} />
    </View>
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
  progress,
  onProgress,
  inspector,
  s,
}: {
  /** Đánh dấu tay tiến độ: bước đang làm / xong / bỏ đánh dấu. */
  onProgress?(step: string | null, status: "doing" | "done" | "clear" | "reset"): void;
  /** Tiến độ lượt đang chạy: hộp đang làm sáng lên, dây đã đi qua tô màu. */
  progress?: LiveView;
  /** Bảng thông tin hộp đang chọn: cột bên phải (khung rộng) hoặc nổi đè bên phải canvas (khung hẹp). */
  inspector?: React.ReactNode;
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
  const zoomBy = (f: number) => zoomAt(pan.z * f, 300, viewH / 2);
  // Lăn chuột: Ctrl/⌘ + lăn (hoặc pinch trên touchpad) = zoom quanh con trỏ; lăn thường = cuộn khung nhìn, Shift = cuộn ngang.
  useEffect(() => {
    const el = viewRef.current as { addEventListener?(t: string, f: (e: WheelLike) => void, o?: object): void; removeEventListener?(t: string, f: (e: WheelLike) => void): void } | null;
    if (!win || !el?.addEventListener) return;
    type WheelLike = Ptr & { deltaX: number; deltaY: number; deltaMode: number; preventDefault(): void };
    const onWheel = (e: WheelLike) => {
      if (!focused.current) return; // chưa bấm vào bảng: để trang cuộn bình thường
      // Lăn trong bảng thông tin nổi: để bảng tự cuộn, không kéo canvas.
      if ((e as unknown as { target?: { closest?(q: string): unknown } }).target?.closest?.(`#${SIDE_ID}`)) return;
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
  /** Đường gióng đang hiện khi kéo (toạ độ canvas). */
  const [guides, setGuides] = useState<{ gx: number | null; gy: number | null }>({ gx: null, gy: null });
  /** Hộp chuột đang lướt qua. */
  const [hover, setHover] = useState<string | null>(null);
  /** Bề rộng cả khối để chọn chỗ đặt bảng thông tin. */
  const [boxW, setBoxW] = useState(0);
  /** Cỡ khung do người dùng kéo giãn: chiều cao canvas, bề rộng bảng thông tin (nhớ cho lần sau). */
  const [size, setSize] = useState(loadSize);
  const viewH = Math.min(1600, Math.max(260, size.h));
  /** Màu nền canvas: theo theme hoặc màu bạn chọn. */
  const bgc = size.bg || s.c.surface0;
  const [palette, setPalette] = useState(false);
  const sizeAt = useRef(size);
  const viewRef = useRef<{ getBoundingClientRect?(): { left: number; top: number; width: number; height: number } } | null>(null);
  /** Bảng chỉ "bắt" lăn chuột/phím tắt sau khi được bấm vào; bấm ra ngoài thì nhả, lăn qua chỉ cuộn trang như thường. */
  const focused = useRef(false);
  const [active, setActive] = useState(false);
  const live = useRef({ lab, multi, selected, pan });
  live.current = { lab, multi, selected, pan };

  const dock: "side" | "overlay" | "below" | null = !inspector ? null : !win ? "below" : boxW >= SIDE_MIN_ROW ? "side" : "overlay";
  const sideW = dock === "side" ? Math.min(Math.max(260, boxW - 320), Math.max(260, size.side)) : Math.min(Math.max(240, boxW - 80), Math.max(240, size.side));
  const resizeSide = {
    onStart: () => (sizeAt.current = { ...size, side: sideW }),
    onDrag: (dx: number) => setSize({ ...sizeAt.current, side: Math.round(sizeAt.current.side - dx) }),
    onDone: () => setSize((v) => (saveSize(v), v)),
  };

  /** Lướt khung nhìn (có chuyển động ngắn) để hộp nằm trong vùng thấy được, chừa phần bảng nổi bên phải. */
  const reveal = (id: string, rightInset: number) => {
    const st = live.current.lab.steps.find((q) => q.id === id);
    const r = viewRef.current?.getBoundingClientRect?.();
    if (!st || !r || !win) return;
    const p = live.current.pan;
    const left = st.x * p.z + p.x;
    const top = st.y * p.z + p.y;
    const right = left + wOf(st) * p.z;
    const bottom = top + hOf(st) * p.z;
    const maxR = r.width - rightInset - 24;
    let dx = 0;
    let dy = 0;
    if (right > maxR) dx = maxR - right;
    if (left + dx < 24) dx = 24 - left;
    if (top < 28) dy = 28 - top;
    else if (bottom > viewH - 36) dy = viewH - 36 - bottom;
    if (!dx && !dy) return;
    const t0 = Date.now();
    let gone = 0;
    let gy = 0;
    const step = () => {
      const k = Math.min(1, (Date.now() - t0) / 220);
      const e = 1 - (1 - k) * (1 - k);
      const nx = dx * e - gone;
      const ny = dy * e - gy;
      gone += nx;
      gy += ny;
      setPan((q) => ({ ...q, x: q.x + nx, y: q.y + ny }));
      if (k < 1) win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  };
  // Chọn hộp khi bảng thông tin nổi bên phải: đẩy khung nhìn để hộp không bị che.
  useEffect(() => {
    if (dock === "overlay" && selected) reveal(selected, sideW);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, dock]);

  // Hiệu ứng "đang chạy": vòng sáng nhịp thở + chấm sáng chạy dọc dây.
  const pulse = useRef(new Animated.Value(0)).current;
  const flow = useRef(new Animated.Value(0)).current;
  const liveOn = !!progress && (progress.current.size > 0 || progress.edges.size > 0);
  /** Chế độ tập trung: có bước đang làm thì làm tối các hộp khác (tắt được). */
  const [focusOn, setFocusOn] = useState(true);
  const focus = focusOn && !!progress && progress.current.size > 0;
  /** Độ sáng của một hộp khi đang tập trung: đang làm 1, đã xong vừa, còn lại tối; chọn/rê chuột thì sáng lên để vẫn sửa được. */
  const dimOf = (id: string) => {
    if (!focus) return 1;
    if (progress!.current.has(id)) return 1;
    const base = progress!.done.has(id) ? 0.55 : 0.2;
    return chosen(id) ? Math.max(base, 0.9) : hover === id ? Math.max(base, 0.75) : base;
  };
  useEffect(() => {
    // Bỏ hiệu ứng động theo yêu cầu: vòng sáng tĩnh. Giữ cờ để bật lại khi cần.
    const ANIMATE = false;
    if (!liveOn || !ANIMATE) return;
    const a = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.timing(pulse, { toValue: 0, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
      ]),
    );
    const b = Animated.loop(Animated.timing(flow, { toValue: 1, duration: 1400, easing: Easing.linear, useNativeDriver: false }));
    a.start();
    b.start();
    return () => {
      a.stop();
      b.stop();
    };
  }, [liveOn, pulse, flow]);
  const glow = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });
  // Tự theo bước đang làm: bước mới bắt đầu mà nằm ngoài khung nhìn thì lướt tới.
  const liveKey = progress ? [...progress.current.keys()].join(",") : "";
  useEffect(() => {
    const first = liveKey.split(",")[0];
    if (first) reveal(first, dock === "overlay" ? sideW : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);

  /** Độ dời khi kéo: hút vào đường gióng của hộp khác (kéo 1 hộp), không thì theo lưới; không cho ra ngoài mép trái/trên. */
  const snapMove = (ids: Set<string>, dx: number, dy: number) => {
    const l = live.current.lab;
    const group = l.steps.filter((q) => ids.has(q.id));
    if (!group.length) return { dx, dy, gx: null as number | null, gy: null as number | null };
    let sx = Math.round(dx / SNAP) * SNAP;
    let sy = Math.round(dy / SNAP) * SNAP;
    let gx: number | null = null;
    let gy: number | null = null;
    if (group.length === 1) {
      const g = group[0];
      const tol = GUIDE_TOL / live.current.pan.z;
      let bx = tol;
      let by = tol;
      for (const o of l.steps) {
        if (ids.has(o.id)) continue;
        const gw = wOf(g);
        const ow = wOf(o);
        const gh = hOf(g);
        const oh = hOf(o);
        for (const [a, b] of [[0, 0], [gw / 2, ow / 2], [gw, ow], [0, ow], [gw, 0]] as const) {
          const d = o.x + b - (g.x + dx + a);
          if (Math.abs(d) < bx) {
            bx = Math.abs(d);
            sx = dx + d;
            gx = o.x + b;
          }
        }
        for (const [a, b] of [[0, 0], [gh / 2, oh / 2], [gh, oh]] as const) {
          const d = o.y + b - (g.y + dy + a);
          if (Math.abs(d) < by) {
            by = Math.abs(d);
            sy = dy + d;
            gy = o.y + b;
          }
        }
      }
    }
    return { dx: sx, dy: sy, gx, gy };
  };
  /** Lưu vị trí mới. Hộp ra ngoài mép trái/trên (toạ độ âm) thì dời gốc canvas, bù khung nhìn để không thấy nhảy: kéo đi đâu cũng được. */
  const commitMoved = (l2: Lab, now = true) => {
    const mx = Math.min(...l2.steps.map((q) => q.x));
    const my = Math.min(...l2.steps.map((q) => q.y));
    const ox = mx < 0 ? -mx : 0;
    const oy = my < 0 ? -my : 0;
    if (ox || oy) {
      const z = live.current.pan.z;
      setPan((q) => ({ ...q, x: q.x - ox * z, y: q.y - oy * z }));
      l2 = { ...l2, steps: l2.steps.map((q) => ({ ...q, x: q.x + ox, y: q.y + oy })) };
    }
    onChange(l2, now);
  };

  // Kéo hộp/dây sát mép khung nhìn: khung tự trôi theo, hộp vẫn dính con trỏ.
  const dragging = !!move || !!wire;
  useEffect(() => {
    if (!win || !dragging) return;
    let ptr: { x: number; y: number } | null = null;
    const onMv = (e: Ptr) => {
      ptr = { x: e.clientX, y: e.clientY };
    };
    win.addEventListener("pointermove", onMv);
    let stop = false;
    const tick = () => {
      if (stop) return;
      const r = viewRef.current?.getBoundingClientRect?.();
      if (r && ptr) {
        const E = 40;
        const sp = (d: number) => Math.round(14 * (1 - Math.max(0, d) / E));
        let vx = 0;
        let vy = 0;
        if (ptr.x < r.left + E) vx = sp(ptr.x - r.left);
        else if (ptr.x > r.left + r.width - E) vx = -sp(r.left + r.width - ptr.x);
        if (ptr.y < r.top + E) vy = sp(ptr.y - r.top);
        else if (ptr.y > r.top + r.height - E) vy = -sp(r.top + r.height - ptr.y);
        if (vx || vy) {
          const z = live.current.pan.z;
          setPan((q) => ({ ...q, x: q.x + vx, y: q.y + vy }));
          setMove((m) => (m ? { ...m, dx: m.dx - vx / z, dy: m.dy - vy / z } : m));
          setWire((w0) => (w0 ? { ...w0, x: w0.x - vx / z, y: w0.y - vy / z } : w0));
        }
      }
      win.requestAnimationFrame(tick);
    };
    win.requestAnimationFrame(tick);
    return () => {
      stop = true;
      win.removeEventListener("pointermove", onMv);
    };
  }, [dragging]);

  const chosen = (id: string) => multi.has(id) || (multi.size === 0 && selected === id);
  const steps = lab.steps.map((st) => (move?.ids.has(st.id) ? { ...st, x: st.x + move.dx, y: st.y + move.dy } : st));
  const byId = new Map(steps.map((x) => [x.id, x]));
  const w = Math.max(900, ...steps.map((p) => p.x + wOf(p) + 120));
  const h = Math.max(380, ...steps.map((p) => p.y + hOf(p) + 120));
  const outPt = (st: LabStep) => ({ x: st.x + wOf(st), y: st.y + hOf(st) / 2 });
  const inPt = (st: LabStep) => ({ x: st.x, y: st.y + hOf(st) / 2 });
  /** Dây luôn gắn đúng nốt đã nối: ra từ nốt phải hộp nguồn, vào nốt trái hộp đích. */
  const edgeGeo = (a: LabStep, b: LabStep): WireGeo => {
    const p = outPt(a);
    const q = inPt(b);
    return { x1: p.x, y1: p.y, x2: q.x, y2: q.y };
  };


  const hitBox = (x: number, y: number, not: string) => steps.find((q) => q.id !== not && x >= q.x - 16 && x <= q.x + wOf(q) + 16 && y >= q.y - 16 && y <= q.y + hOf(q) + 16);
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
    let x = base ? base.x + wOf(base) + 50 : 40;
    let y = base ? base.y : 40;
    while (steps.some((q) => Math.abs(q.x - x) < W && Math.abs(q.y - y) < H)) y += H + 24;
    const n = newStep(Math.round(x / SNAP) * SNAP, Math.round(y / SNAP) * SNAP, patch);
    onChange({ ...lab, steps: [...lab.steps, n], edges: from && from.kind !== "output" ? [...lab.edges, { from: from.id, to: n.id }] : lab.edges }, true);
    onSelect(n.id);
  };
  /** Chèn hộp ngay sau `from`: các dây đi ra của `from` chuyển sang đi ra từ hộp mới, các hộp sau dịch phải. */
  const insertAfter = (from: LabStep, patch: Partial<LabStep>) => {
    const n = newStep(from.x + wOf(from) + 50, from.y + (hOf(from) - hOf({ kind: patch.kind ?? "step" })) / 2, patch);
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
      } else if (e.key?.startsWith("Arrow") && (m.size || sl)) {
        // Mũi tên: nhích hộp đang chọn 1 ô lưới, giữ Shift nhích 5 ô.
        (e as unknown as { preventDefault(): void }).preventDefault();
        const ids = m.size ? m : new Set([sl!]);
        const d = e.shiftKey ? SNAP * 5 : SNAP;
        const [ax, ay] = e.key === "ArrowLeft" ? [-d, 0] : e.key === "ArrowRight" ? [d, 0] : e.key === "ArrowUp" ? [0, -d] : [0, d];
        const l = live.current.lab;
        commitMoved({ ...l, steps: l.steps.map((q) => (ids.has(q.id) ? { ...q, x: q.x + ax, y: q.y + ay } : q)) }, false);
      }
    };
    // Linux: bấm chuột giữa = dán đoạn chữ đang bôi đen (primary selection) vào ô nhập dưới con trỏ.
    // Chuột giữa ở đây dùng để pan, nên chặn kiểu dán này để chữ lạ không tự chui vào các ô (vd ô Nhờ AI).
    // Chuột giữa bắt đầu trong canvas (để pan): Chromium trên Linux dán "primary selection" (chữ vừa bôi đen ở bất cứ đâu)
    // vào ô đang focus khi NHẢ chuột giữa, kể cả ô chat. Chặn trong suốt lúc giữ và 1,5 giây sau khi nhả.
    // Chuột giữa bắt đầu ngoài canvas thì không đụng tới: dán bằng chuột giữa vào ô chat vẫn dùng được.
    let midHeld = false;
    let midUpAt = 0;
    const inCanvas = (t: unknown) => !!(viewRef.current as { contains?(n: unknown): boolean } | null)?.contains?.(t);
    const midGuard = () => midHeld || Date.now() - midUpAt < 1500;
    const onDown = (e: Ptr & { preventDefault(): void; target?: unknown }) => {
      // Bấm trong bảng thông tin nổi không tính là bấm canvas: Backspace/mũi tên ở đó không được đụng tới hộp.
      const inSide = !!(e.target as { closest?(q: string): unknown } | undefined)?.closest?.(`#${SIDE_ID}`);
      focused.current = inCanvas(e.target) && !inSide;
      setActive(focused.current);
      if (e.button === 1 && inCanvas(e.target)) {
        midHeld = true;
        e.preventDefault();
      }
    };
    /** mousedown/mouseup/auxclick chuột giữa của một lần pan: huỷ hành động mặc định (dán, tự cuộn). */
    const onMid = (e: Ptr & { type?: string; preventDefault(): void; stopPropagation(): void; target?: unknown }) => {
      if (e.button !== 1) return;
      if (e.type === "mousedown") {
        if (!inCanvas(e.target)) return;
        midHeld = true;
      } else if (!midGuard()) return;
      e.preventDefault();
      // pointerup phải đi tiếp: kéo khung (track) cần nó để biết đã nhả chuột.
      if (e.type === "auxclick") e.stopPropagation();
      if (e.type === "mouseup" || e.type === "pointerup") {
        midHeld = false;
        midUpAt = Date.now();
      }
    };
    const onPaste = (e: Ptr & { preventDefault(): void; stopImmediatePropagation?(): void }) => {
      if (!midGuard()) return;
      e.preventDefault();
      e.stopImmediatePropagation?.();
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
    const cap = win as unknown as { addEventListener(t: string, f: unknown, o?: object): void; removeEventListener(t: string, f: unknown, o?: object): void };
    const midEvents = ["mousedown", "pointerup", "mouseup", "auxclick"];
    for (const t of midEvents) cap.addEventListener(t, onMid, { capture: true });
    cap.addEventListener("paste", onPaste, { capture: true });
    return () => {
      win.removeEventListener("keydown", onKey as (e: Ptr) => void);
      cap.removeEventListener("pointerdown", onDown, { capture: true });
      win.removeEventListener("focusin", onFocusIn as (e: Ptr) => void);
      for (const t of midEvents) cap.removeEventListener(t, onMid, { capture: true });
      cap.removeEventListener("paste", onPaste, { capture: true });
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
        for (const st of live.current.lab.steps) if (st.x < bx && st.x + wOf(st) > ax && st.y < by && st.y + hOf(st) > ay) base.add(st.id);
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

  /** Vừa khung: zoom/pan để thấy hết các hộp (không vượt 100%). */
  const fitView = (l: Lab = live.current.lab) => {
    const r = viewRef.current?.getBoundingClientRect?.();
    if (!r || !l.steps.length) return;
    const vw = r.width - (dock === "overlay" ? sideW + 16 : 0);
    const x0 = Math.min(...l.steps.map((q) => q.x));
    const y0 = Math.min(...l.steps.map((q) => q.y)) - 26;
    const x1 = Math.max(...l.steps.map((q) => q.x + wOf(q))) + 30;
    const y1 = Math.max(...l.steps.map((q) => q.y + hOf(q)));
    const z = Math.max(ZMIN, Math.min(1, (vw - 60) / (x1 - x0), (viewH - 70) / (y1 - y0)));
    setPan({ x: (vw - (x1 - x0) * z) / 2 - x0 * z, y: (viewH - (y1 - y0) * z) / 2 - y0 * z, z });
  };
  /** Làm thẳng dây, giữ bố cục bạn đã xếp (không xếp lại theo mẫu):
   *  - Cột: các hộp gần thẳng hàng dọc (lệch < 40px) được căn cùng một trục giữa.
   *  - Hàng: đi theo thứ tự làm, mỗi hộp cha giữ một dây thẳng ngang tới hộp con vốn gần nó nhất;
   *    các hộp con khác dời theo cha, giữ nguyên khoảng cách bạn đặt.
   *  - Hộp bị chồng nhau sau khi căn thì đẩy xuống vừa đủ. Hộp và dây giữ nguyên; Ctrl+Z để hoàn tác. */
  const arrange = () => {
    const l = live.current.lab;
    if (l.steps.length) commitMoved(straighten(l));
  };

  const sel = selected ? byId.get(selected) : undefined;
  const outPatch = (): Partial<LabStep> => ({ kind: "output", title: `Kết quả ${outputsOf(lab.steps).length + 1}` });
  /** Thêm hộp ngay tại chỗ bấm chuột phải (toạ độ canvas). */
  const addAt = (x: number, y: number, patch: Partial<LabStep>) => {
    const n = newStep(Math.round((x - wOf({ kind: patch.kind ?? "step" }) / 2) / SNAP) * SNAP, Math.round((y - hOf({ kind: patch.kind ?? "step" }) / 2) / SNAP) * SNAP, patch);
    commitMoved({ ...lab, steps: [...lab.steps, n] });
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
      if (box.kind !== "input" && onProgress) {
        const isCur = !!progress?.current.has(box.id);
        const isDone = !!progress?.done.has(box.id);
        // Tiến độ do chat tự báo; ở đây chỉ để sửa khi chat báo nhầm.
        if (isCur || isDone) {
          it.push({ icon: "CircleSlash", text: "Bỏ đánh dấu tiến độ bước này", run: () => onProgress(box.id, "clear") });
          it.push(null);
        }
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
      it.push({ icon: "LayoutGrid", text: "Làm thẳng dây (giữ bố cục)", run: arrange });
      if (onProgress && progress && (progress.current.size || progress.done.size > 1)) it.push({ icon: "RotateCcw", text: "Xoá đánh dấu tiến độ", run: () => onProgress(null, "reset") });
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
    const hit = [...steps].reverse().find((q) => cx >= q.x && cx <= q.x + wOf(q) && cy >= q.y && cy <= q.y + hOf(q));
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
    <View style={{ gap: 6 }} onLayout={(e) => setBoxW(e.nativeEvent.layout.width)}>
      {win ? null : (
        <View style={[s.row, { flexWrap: "wrap", gap: 6 }]}>
          <IconButton icon="Plus" text="Hộp việc" label="Thêm hộp việc (nối sau hộp đang chọn nếu có)" tone={COLOR} onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, {})} s={s} />
          <IconButton icon="Target" text="Hộp đầu ra" label="Thêm hộp đầu ra: mỗi hộp là một kết quả sẽ chạy thử" tone={OUT} onPress={() => addAfter(sel && sel.kind !== "output" ? sel : null, outPatch())} s={s} />
          <IconButton icon="LayoutGrid" text="Xếp gọn" label="Tự xếp các hộp theo thứ tự làm" onPress={arrange} s={s} />
        </View>
      )}
      <View style={{ flexDirection: dock === "side" ? "row" : "column", gap: 10, alignItems: "stretch" }}>
      <View style={{ flex: dock === "side" ? 1 : undefined, minWidth: 0 }}>
      <ZoomCtx.Provider value={zoomRef}>
      <Viewport
        web={!!win}
        viewRef={viewRef}
        onDown={onViewDown}
        onMenu={onMenu}
        overlay={
          <>
            {/* Đang chạy: dải trạng thái góc trên, bấm để lướt tới bước đang làm. */}
            {progress && progress.current.size ? (
              <View pointerEvents="box-none" style={{ position: "absolute", left: 8, top: 8, right: (dock === "overlay" ? sideW + 24 : 8) + 110, flexDirection: "row", flexWrap: "wrap", gap: 6, zIndex: 40 }}>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: focusOn }}
                  accessibilityLabel="Làm tối các hộp không phải bước đang làm"
                  onPress={() => setFocusOn((v) => !v)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12, backgroundColor: focusOn ? mixHex(s.c.surface1, LIVE, 0.25) : s.c.surface1, borderWidth: 1, borderColor: focusOn ? LIVE : s.c.border }}
                >
                  <Icon name={focusOn ? "Eye" : "EyeOff"} size={12} color={focusOn ? LIVE : s.c.foregroundMuted} />
                  <Text style={{ color: focusOn ? s.c.foreground : s.c.foregroundMuted, fontSize: 11.5 }}>Tập trung {focusOn ? "bật" : "tắt"}</Text>
                </Pressable>
                {[...progress.current].map(([id, label]) => {
                  const st = byId.get(id);
                  if (!st) return null;
                  return (
                    <Pressable
                      key={id}
                      accessibilityRole="button"
                      accessibilityLabel={`Lướt tới bước đang làm: ${st.title}`}
                      onPress={() => reveal(id, dock === "overlay" ? sideW : 0)}
                      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: s.c.surface1, borderWidth: 1, borderColor: LIVE }}
                    >
                      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: LIVE }} />
                      <Text style={{ color: s.c.foreground, fontSize: 11.5, fontWeight: "600" }} numberOfLines={1}>
                        {label} đang làm: {st.title}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            {dock === "overlay" ? (
              <View
                nativeID={SIDE_ID}
                {...({ onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onContextMenu: (e: { stopPropagation(): void }) => e.stopPropagation() } as object)}
                style={{ position: "absolute", right: 8, top: 8, bottom: 8, width: sideW, borderRadius: 12, borderWidth: 1, borderColor: tint(COLOR, 0.45), backgroundColor: s.c.surface1, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: -4, height: 6 }, overflow: "hidden", zIndex: 45 }}
              >
                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
                  {inspector}
                </ScrollView>
                <Grip dir="col" s={s} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 10 }} {...resizeSide} onDrag={(dx) => resizeSide.onDrag(dx)} />
              </View>
            ) : null}
            {win ? (
              <View pointerEvents="box-none" style={{ position: "absolute", top: 8, right: dock === "overlay" ? sideW + 16 : 8, alignItems: "flex-end", gap: 6, zIndex: 42 }}>
                <View style={{ flexDirection: "row", gap: 2, padding: 3, borderRadius: 9, backgroundColor: s.c.surface1, borderWidth: 1, borderColor: s.c.border }}>
                  <ToolBtn icon="LayoutGrid" label="Làm thẳng dây: giữ bố cục của bạn, chỉ căn thẳng hàng/cột (Ctrl+Z hoàn tác)" onPress={arrange} s={s} />
                  <ToolBtn icon="Maximize2" label="Vừa khung: thấy hết các hộp" onPress={() => fitView()} s={s} />
                  <ToolBtn icon="Palette" label="Màu nền" on={palette} onPress={() => setPalette((v) => !v)} s={s} />
                </View>
                {palette ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", width: 172, gap: 6, padding: 8, borderRadius: 9, backgroundColor: s.c.surface1, borderWidth: 1, borderColor: s.c.border }}>
                    {BG_SWATCHES.map((c) => (
                      <Pressable
                        key={c || "theme"}
                        accessibilityRole="button"
                        accessibilityLabel={c ? `Nền ${c}` : "Nền theo theme"}
                        onPress={() => {
                          const v = { ...size, bg: c };
                          setSize(v);
                          saveSize(v);
                          setPalette(false);
                        }}
                        style={{ width: 28, height: 28, borderRadius: 6, backgroundColor: c || s.c.surface0, borderWidth: size.bg === c ? 2 : 1, borderColor: size.bg === c ? COLOR : s.c.border, alignItems: "center", justifyContent: "center" }}
                      >
                        {c ? null : <Text style={{ color: s.c.foregroundMuted, fontSize: 9 }}>Auto</Text>}
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
            {menu ? <ContextMenu x={menu.vx} y={menu.vy} maxX={menu.vw} maxY={viewH} items={menuItems} close={() => setMenu(null)} s={s} /> : null}
            {/* Góc dưới: mức zoom + gợi ý gọn, bấm để về 100%. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đặt zoom 100%"
              onPress={() => setPan((p) => ({ ...p, z: 1 }))}
              style={{ position: "absolute", right: dock === "overlay" ? sideW + 16 : 8, bottom: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: s.c.surface1, borderWidth: 1, borderColor: s.c.border }}
            >
              <Text style={[s.muted, { fontSize: 11 }]}>
                {multi.size > 1 ? `${multi.size} hộp đang chọn · ` : ""}
                {Math.round(pan.z * 100)}% · {move ? "thả để đặt · sát mép để trôi khung" : wire ? "thả lên hộp sáng để nối" : active ? "chuột phải xem lệnh · mũi tên nhích hộp" : "bấm vào bảng để lăn chuột cuộn/zoom"}
              </Text>
            </Pressable>
          </>
        }
        panning={panning}
        pan={pan}
        height={viewH}
        frame={{ borderRadius: 10, borderWidth: 1, borderColor: active ? tint(COLOR, 0.7) : s.c.border, backgroundColor: bgc }}
        bg={
          <View nativeID={BG_ID} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        }
      >
        <View pointerEvents="box-none" style={{ width: w, height: h }}>
          {win ? null : <Pressable accessibilityLabel="Bỏ chọn" onPress={() => (onSelect(null), setEdgeSel(null))} style={{ position: "absolute", left: 0, top: 0, width: w, height: h }} />}
          {/* Đường gióng khi kéo hộp thẳng hàng với hộp khác. */}
          {move && guides.gx != null ? <View pointerEvents="none" style={{ position: "absolute", left: guides.gx, top: 0, width: 1, height: h, backgroundColor: GUIDE_C }} /> : null}
          {move && guides.gy != null ? <View pointerEvents="none" style={{ position: "absolute", left: 0, top: guides.gy, width: w, height: 1, backgroundColor: GUIDE_C }} /> : null}
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const g = edgeGeo(a, b);
            const on = edgeSel === ek(e);
            const lv = progress?.edges.get(ek(e));
            if (lv === "active" && !on) {
              // Dây dẫn vào bước đang làm: quầng sáng nhịp thở + nét sáng + chấm chạy.
              return (
                <View key={`w${i}`} pointerEvents="none" style={{ position: "absolute", left: 0, top: 0 }}>
                  <Wire {...g} color={LIVE} outline={mixHex("#000000", bgc, 0.25)} arrow w={3} />
                </View>
              );
            }
            const outline = mixHex("#000000", bgc, 0.25);
            if (on) return <Wire key={`w${i}`} {...g} color="#EF4444" outline={outline} arrow w={3} />;
            if (lv === "done") return <Wire key={`w${i}`} {...g} color={mixHex(LIVE, bgc, 0.15)} outline={outline} arrow w={2.5} />;
            // Màu chuyển từ màu hộp nguồn sang màu hộp đích; dây nối với hộp đang chọn sáng hơn.
            const hl = chosen(a.id) || chosen(b.id) || hover === a.id || hover === b.id;
            const k = focus ? (hl ? 0.45 : 0.82) : hl ? 0.05 : 0.38;
            return <Wire key={`w${i}`} {...g} arrow color={mixHex(kindColor(a), bgc, k)} color2={mixHex(kindColor(b), bgc, k)} outline={outline} w={hl ? 2.5 : 2} />;
          })}
          {lab.edges.map((e, i) => {
            const a = byId.get(e.from);
            const b = byId.get(e.to);
            if (!a || !b) return null;
            const { x: mx, y: my } = wireMid(edgeGeo(a, b));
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
                style={(({ hovered }: { hovered?: boolean }) => ({ position: "absolute", left: mx - 6, top: my - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: hovered ? "#EF4444" : s.c.surface1, borderWidth: 1.5, borderColor: hovered ? "#EF4444" : mixHex("#94A3B8", bgc, 0.3), opacity: hovered ? 1 : 0.7 })) as never}
              />
            );
          })}
          {drawn ? <Wire {...drawn} color={wireTarget ? COLOR : mixHex(COLOR, bgc, 0.35)} outline={mixHex("#000000", bgc, 0.25)} w={2.5} /> : null}
          {steps.map((st) => {
            const lifted = !!move?.ids.has(st.id);
            const cur = progress?.current.get(st.id);
            const done = !!progress?.done.has(st.id) && st.kind !== "input";
            const me = wire ? byId.get(wire.id) : undefined;
            const cand = !!me && me.id !== st.id && (wire!.side === "out" ? canWire(me, st) : canWire(st, me));
            const r = st.kind === "step" ? 10 : isCheck(st.kind) ? 4 : H / 2;
            return (
              <Box
                key={st.id}
                step={st}
                lifted={lifted}
                onHover={(on) => setHover((h0) => (on ? st.id : h0 === st.id ? null : h0))}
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
                // Kéo một hộp thuộc nhóm chọn thì cả nhóm đi theo, giữ nguyên khoảng cách; vị trí hút lưới/đường gióng ngay khi kéo nên thả ra không bị nhảy.
                onMove={(dx, dy) => {
                  const ids = live.current.multi.has(st.id) ? live.current.multi : new Set([st.id]);
                  const sn = snapMove(ids, dx, dy);
                  setGuides({ gx: sn.gx, gy: sn.gy });
                  setMove({ ids, dx: sn.dx, dy: sn.dy });
                }}
                onEnd={(dx, dy) => {
                  setMove(null);
                  setGuides({ gx: null, gy: null });
                  const l = live.current.lab;
                  const ids = live.current.multi.has(st.id) ? live.current.multi : new Set([st.id]);
                  const sn = snapMove(ids, dx, dy);
                  if (sn.dx || sn.dy) commitMoved({ ...l, steps: l.steps.map((q) => (ids.has(q.id) ? { ...q, x: q.x + sn.dx, y: q.y + sn.dy } : q)) });
                }}
              >
                {cur ? (
                  <>
                    {/* Một vòng sáng tĩnh quanh bước đang làm. */}
                    <View
                      pointerEvents="none"
                      style={{ position: "absolute", left: -6, top: -6, width: wOf(st) + 12, height: hOf(st) + 12, borderRadius: st.kind === "review" ? (RV + 12) / 2 : 11, borderWidth: 3, borderColor: LIVE, shadowColor: LIVE, shadowOpacity: 0.55, shadowRadius: 10 }}
                    />
                    <View pointerEvents="none" style={{ position: "absolute", left: 10, top: -22, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 9, backgroundColor: LIVE }}>
                      <Text style={{ color: "#0B1220", fontSize: 10.5, fontWeight: "800" }} numberOfLines={1}>
                        ▶ Đang làm · {cur}
                      </Text>
                    </View>
                  </>
                ) : null}
                <View style={{ opacity: wire && !cand && wire.id !== st.id ? 0.45 : dimOf(st.id), filter: focus && !cur && dimOf(st.id) < 0.7 ? "grayscale(0.85)" : undefined } as object}>
                  <BoxCard
                    step={st}
                    lab={lab}
                    heat={st.kind === "input" ? { color: IN, text: "" } : heatOf(heat[st.id])}
                    selected={chosen(st.id)}
                    target={wireTarget === st.id}
                    bottleneck={bottleneck === st.id}
                    hovered={hover === st.id && !move && !wire}
                    candidate={cand}
                    live={!!cur}
                    s={s}
                  />
                </View>
                {done && !cur ? (
                  <View pointerEvents="none" style={{ position: "absolute", right: -7, top: -7, width: 18, height: 18, borderRadius: 9, backgroundColor: LIVE, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: bgc }}>
                    <Text style={{ color: "#0B1220", fontSize: 10, fontWeight: "900", lineHeight: 11 }}>✓</Text>
                  </View>
                ) : null}
              </Box>
            );
          })}
          {/* Nốt: đầu vào chỉ có nốt phải, đầu ra chỉ có nốt trái. */}
          {steps.map((st) => {
            const nodes = [];
            const hot = hover === st.id || wire?.id === st.id || wireTarget === st.id;
            const dim = dimOf(st.id);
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
            if (move?.ids.has(st.id)) return null;
            if (st.kind !== "input") {
              const p = inPt(st);
              nodes.push(<Port key={`i${st.id}`} x={p.x} y={p.y} hot={hot} dim={dim} small={st.kind === "review"} color={st.kind === "output" ? OUT : "#94A3B8"} active={parentsOf(lab, st.id).length > 0} label={`Nốt vào của ${st.title}: kéo sang hộp trước để nối`} onMove={startWire("in")} onEnd={endWire("in")} />);
            }
            if (st.kind !== "output") {
              const p = outPt(st);
              nodes.push(<Port key={`o${st.id}`} x={p.x} y={p.y} hot={hot} dim={dim} small={st.kind === "review"} color={st.kind === "input" ? IN : COLOR} active={childrenOf(lab, st.id).length > 0} label={`Nốt ra của ${st.title}: kéo sang hộp sau để nối`} onMove={startWire("out")} onEnd={endWire("out")} />);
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
      {/* Thanh dưới canvas: kéo để đổi chiều cao. */}
      <Grip
        dir="row"
        s={s}
        style={{ height: 12, marginTop: 2 }}
        onStart={() => (sizeAt.current = { ...size, h: viewH })}
        onDrag={(_dx, dy) => setSize({ ...sizeAt.current, h: Math.round(Math.min(1600, Math.max(260, sizeAt.current.h + dy))) })}
        onDone={() => setSize((v) => (saveSize(v), v))}
      />
      </View>
      {dock === "side" ? <Grip dir="col" s={s} style={{ width: 10, height: viewH, marginHorizontal: -6 }} {...resizeSide} onDrag={(dx) => resizeSide.onDrag(dx)} /> : null}
      {dock === "side" ? (
        <View nativeID={SIDE_ID} style={{ width: sideW, height: viewH }}>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
            {inspector}
          </ScrollView>
        </View>
      ) : null}
      </View>
      {dock === "below" ? inspector : null}
    </View>
  );
}
