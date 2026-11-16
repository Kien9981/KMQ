// Thử nghiệm: cây workflow, làn công cụ, bản đồ điểm yếu. Tìm cách làm khả thi trước khi xây kiến trúc.
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  childrenOf,
  LAB_TEMPLATES,
  labCreateRpc,
  labDeleteRpc,
  labOverviewRpc,
  labPreviewRpc,
  labPromoteRpc,
  labRunRpc,
  labSaveRpc,
  labScoreRpc,
  leavesOf,
  pathTo,
  skillSlug,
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
const CARD_W = 168;
const CARD_H = 66;
const COL = 200;
const ROW = 84;

const STATUS = {
  ok: { color: "#10B981", label: "Đạt ngay", mark: "✓" },
  retry: { color: "#F59E0B", label: "Đạt sau khi sửa", mark: "↻" },
  fail: { color: "#EF4444", label: "Không đạt", mark: "✗" },
  skip: { color: "#94A3B8", label: "Dùng lại", mark: "↷" },
} as const;

const LANE_COLORS = ["#F43F5E", "#8B5CF6", "#0EA5E9", "#F59E0B", "#10B981", "#EC4899", "#06B6D4", "#64748B", "#84CC16"];
const laneColor = (lab: Lab, lane: string) => LANE_COLORS[Math.max(0, lab.lanes.indexOf(lane)) % LANE_COLORS.length];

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

// ---------- step card ----------

function StepCard({
  lab,
  step,
  heat,
  selected,
  bottleneck,
  onPress,
  s,
}: {
  lab: Lab;
  step: LabStep;
  heat: StepHeat | undefined;
  selected: boolean;
  bottleneck: boolean;
  onPress(): void;
  s: Styles;
}) {
  const h = heatOf(heat);
  const lane = laneColor(lab, step.lane);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Bước ${step.title}`}
      onPress={onPress}
      style={{
        width: CARD_W,
        height: CARD_H,
        borderRadius: 10,
        borderWidth: selected ? 2 : 1.5,
        borderColor: selected ? COLOR : h.color,
        backgroundColor: selected ? tint(COLOR, 0.16) : tint(h.color, 0.1),
        paddingLeft: 10,
        paddingRight: 6,
        paddingVertical: 5,
        gap: 1,
      }}
    >
      <View style={{ position: "absolute", left: 0, top: 6, bottom: 6, width: 4, borderRadius: 2, backgroundColor: lane }} />
      <Text style={{ color: s.c.foreground, fontSize: 12.5, fontWeight: "600" }} numberOfLines={1}>
        {step.title}
      </Text>
      <View style={[s.row, { gap: 4 }]}>
        <Text style={{ color: lane, fontSize: 10, fontWeight: "700" }} numberOfLines={1}>
          {step.lane}
        </Text>
        {step.mode === "free" ? <Text style={{ color: COLOR, fontSize: 10, fontWeight: "700" }}>· tự do</Text> : null}
        {step.retries ? <Text style={{ color: s.c.foregroundMuted, fontSize: 10 }}>· ↻{step.retries}</Text> : null}
        {step.review ? <Text style={{ fontSize: 10 }}>· 👤</Text> : null}
      </View>
      <Text style={{ color: h.color, fontSize: 10.5, fontWeight: "700" }} numberOfLines={1}>
        {bottleneck ? "🔥 Nút thắt · " : ""}
        {h.text}
      </Text>
    </Pressable>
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

// ---------- tree view ----------

interface Placed {
  step: LabStep;
  x: number;
  y: number;
}

/** Mỗi lá một hàng; bước cha nằm ở hàng của con đầu tiên, cột theo độ sâu. */
function layoutTree(steps: LabStep[]): Placed[] {
  const out: Placed[] = [];
  let row = 0;
  const walk = (s: LabStep, depth: number): number => {
    const kids = childrenOf(steps, s.id);
    let y: number;
    if (!kids.length) y = row++;
    else {
      const ys = kids.map((k) => walk(k, depth + 1));
      y = ys[0];
    }
    out.push({ step: s, x: depth, y });
    return y;
  };
  for (const r of childrenOf(steps, null)) walk(r, 0);
  return out;
}

function TreeView({
  lab,
  heat,
  selected,
  bottleneck,
  picked,
  onSelect,
  onPick,
  s,
}: {
  lab: Lab;
  heat: Record<string, StepHeat>;
  selected: string | null;
  bottleneck: string | null;
  picked: Set<string>;
  onSelect(id: string): void;
  onPick(id: string): void;
  s: Styles;
}) {
  const placed = layoutTree(lab.steps);
  const pos = new Map(placed.map((p) => [p.step.id, p]));
  const px = (p: Placed) => 12 + p.x * COL;
  const py = (p: Placed) => 12 + p.y * ROW;
  const w = Math.max(600, ...placed.map((p) => px(p) + CARD_W + 60));
  const h = Math.max(120, ...placed.map((p) => py(p) + CARD_H + 16));
  const leaves = new Set(leavesOf(lab.steps).map((l) => l.id));
  return (
    <ScrollView horizontal style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
      <View style={{ width: w, height: h }}>
        {placed.map((p) => {
          const parent = p.step.parent ? pos.get(p.step.parent) : undefined;
          if (!parent) return null;
          const c = heatOf(heat[p.step.id]).color;
          return <Elbow key={`w-${p.step.id}`} x1={px(parent) + CARD_W} y1={py(parent) + CARD_H / 2} x2={px(p)} y2={py(p) + CARD_H / 2} color={tint(c, 0.6)} />;
        })}
        {placed.map((p) => (
          <View key={p.step.id} style={{ position: "absolute", left: px(p), top: py(p) }}>
            <StepCard lab={lab} step={p.step} heat={heat[p.step.id]} selected={selected === p.step.id} bottleneck={bottleneck === p.step.id} onPress={() => onSelect(p.step.id)} s={s} />
          </View>
        ))}
        {placed
          .filter((p) => leaves.has(p.step.id))
          .map((p) => {
            const on = picked.has(p.step.id);
            return (
              <Pressable
                key={`pick-${p.step.id}`}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`Chọn nhánh ${p.step.title} để chạy thử`}
                onPress={() => onPick(p.step.id)}
                style={{
                  position: "absolute",
                  left: px(p) + CARD_W + 8,
                  top: py(p) + CARD_H / 2 - 12,
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  borderWidth: 1.5,
                  borderColor: on ? COLOR : s.c.border,
                  backgroundColor: on ? COLOR : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: "#fff", fontSize: 13, fontWeight: "800" }}>{on ? "✓" : ""}</Text>
              </Pressable>
            );
          })}
      </View>
    </ScrollView>
  );
}

// ---------- lane view ----------

/** Một nhánh (gốc → lá), mỗi làn một công cụ; nhìn là biết việc đang ở app nào, chỗ nào chuyển app. */
function LaneView({
  lab,
  leaf,
  heat,
  selected,
  bottleneck,
  onSelect,
  s,
}: {
  lab: Lab;
  leaf: string;
  heat: Record<string, StepHeat>;
  selected: string | null;
  bottleneck: string | null;
  onSelect(id: string): void;
  s: Styles;
}) {
  const path = pathTo(lab.steps, leaf);
  const lanes = lab.lanes.filter((l) => path.some((p) => p.lane === l));
  const LABEL_W = 92;
  const LANE_H = CARD_H + 18;
  const pts = path.map((p, i) => ({ step: p, x: LABEL_W + 12 + i * (CARD_W + 26), y: Math.max(0, lanes.indexOf(p.lane)) * LANE_H + 9 }));
  const w = Math.max(600, LABEL_W + 24 + path.length * (CARD_W + 26));
  const h = Math.max(LANE_H, lanes.length * LANE_H);
  return (
    <ScrollView horizontal style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
      <View style={{ width: w, height: h }}>
        {lanes.map((l, i) => (
          <View
            key={l}
            style={{
              position: "absolute",
              left: 0,
              top: i * LANE_H,
              width: w,
              height: LANE_H,
              backgroundColor: i % 2 ? "transparent" : tint(laneColor(lab, l), 0.05),
              borderTopWidth: i ? 1 : 0,
              borderColor: s.c.border,
              justifyContent: "center",
              paddingLeft: 10,
            }}
          >
            <Text style={{ color: laneColor(lab, l), fontSize: 12, fontWeight: "700", width: LABEL_W - 10 }} numberOfLines={2}>
              {l}
            </Text>
          </View>
        ))}
        {pts.slice(1).map((p, i) => {
          const a = pts[i];
          return <Elbow key={`l-${p.step.id}`} x1={a.x + CARD_W} y1={a.y + CARD_H / 2} x2={p.x} y2={p.y + CARD_H / 2} color={tint(heatOf(heat[p.step.id]).color, 0.6)} />;
        })}
        {pts.map((p) => (
          <View key={p.step.id} style={{ position: "absolute", left: p.x, top: p.y }}>
            <StepCard lab={lab} step={p.step} heat={heat[p.step.id]} selected={selected === p.step.id} bottleneck={bottleneck === p.step.id} onPress={() => onSelect(p.step.id)} s={s} />
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

// ---------- step inspector ----------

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
  const set = (patch: Partial<LabStep>) => onChange({ ...lab, steps: lab.steps.map((x) => (x.id === step.id ? { ...x, ...patch } : x)) });
  const add = (parent: string | null) => {
    const n: LabStep = { id: uid(), parent, title: "Bước mới", lane: step.lane, mode: "fixed", how: "", retries: 0, review: false };
    onChange({ ...lab, steps: [...lab.steps, n] }, true);
    onSelect(n.id);
  };
  const remove = () => {
    const gone = new Set([step.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of lab.steps) if (x.parent && gone.has(x.parent) && !gone.has(x.id)) gone.add(x.id), (grew = true);
    }
    onChange({ ...lab, steps: lab.steps.filter((x) => !gone.has(x.id)) }, true);
    onSelect(step.parent);
  };
  const h = heatOf(heat);
  const lane = laneColor(lab, step.lane);
  const label = (runId: string) => runs.find((r) => r.id === runId)?.label ?? runId;
  const mine = results.filter((r) => r.step === step.id).slice(-6).reverse();
  return (
    <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(COLOR, 0.45) }]}>
      <View style={s.row}>
        <View style={{ width: 4, height: 20, borderRadius: 2, backgroundColor: lane }} />
        <TextInput style={[s.input, { fontWeight: "600" }]} value={step.title} onChangeText={(title) => set({ title })} />
        <IconButton icon="X" label="Đóng" onPress={() => onSelect(null)} s={s} />
      </View>
      <View style={{ gap: 4 }}>
        <Text style={s.th}>Làm bằng (làn công cụ)</Text>
        <View style={s.wrap}>
          {lab.lanes.map((l) => {
            const on = step.lane === l;
            const c = laneColor(lab, l);
            return (
              <Pressable key={l} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => set({ lane: l })} style={[s.chip, on ? { backgroundColor: c, borderColor: c } : { borderColor: tint(c, 0.5) }]}>
                <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{l}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={s.th}>Cách làm</Text>
        <View style={s.wrap}>
          {(
            [
              ["fixed", "Cố định: làm đúng như ghi"],
              ["free", "Tự do: AI tự suy luận cách làm"],
            ] as const
          ).map(([m, t]) => (
            <Pressable key={m} accessibilityRole="button" accessibilityState={{ selected: step.mode === m }} onPress={() => set({ mode: m })} style={[s.chip, step.mode === m ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
              <Text style={step.mode === m ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{t}</Text>
            </Pressable>
          ))}
        </View>
        <TextInput
          style={[s.input, { minHeight: 64, textAlignVertical: "top" }]}
          multiline
          value={step.how}
          onChangeText={(how) => set({ how })}
          placeholder={step.mode === "free" ? "Mục tiêu của bước, vd: texture sơn mờ giống concept, dùng app nào cũng được" : "Làm thế nào, công cụ/skill nào, thông số…"}
          placeholderTextColor={s.c.foregroundMuted}
        />
      </View>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.th}>Tự sửa tối đa</Text>
        {[0, 1, 2, 3, 5].map((n) => (
          <Pressable key={n} accessibilityRole="button" accessibilityState={{ selected: step.retries === n }} onPress={() => set({ retries: n })} style={[s.chip, step.retries === n ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
            <Text style={step.retries === n ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{n ? `${n} lần` : "Không"}</Text>
          </Pressable>
        ))}
        <View style={{ width: 10 }} />
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: step.review }} onPress={() => set({ review: !step.review })} style={[s.chip, step.review ? { backgroundColor: "#F43F5E", borderColor: "#F43F5E" } : null]}>
          <Text style={step.review ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>👤 Dừng cho tôi xem</Text>
        </Pressable>
      </View>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <ZoneButton label="Bước tiếp theo" icon="ArrowRight" color={COLOR} onPress={() => add(step.id)} s={s} />
        <IconButton icon="GitBranch" label="Thêm cách làm khác cho bước này (nhánh mới cùng gốc)" text="Nhánh khác ở đây" tone={COLOR} onPress={() => add(step.parent)} s={s} />
        <IconButton icon="RotateCcw" label="Chạy lại từ bước này, dùng lại kết quả các bước trước" text="Chạy lại từ đây" tone={COLOR} onPress={() => onRerun(step.id)} s={s} />
        <View style={s.grow} />
        <IconButton icon="Trash2" label="Xoá bước này và các bước sau nó" tone="danger" onPress={remove} s={s} />
      </View>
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
          <Text style={s.muted}>Chưa có lượt nào chạy qua bước này.</Text>
        )}
      </View>
    </View>
  );
}

// ---------- runs ----------

function RunRow({ run, lab, results, onOpen, onPromote, s }: { run: LabRun; lab: Lab; results: StepResult[]; onOpen(): void; onPromote(): void; s: Styles }) {
  const qc = useQueryClient();
  const scoreRpc = useRpc(labScoreRpc);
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
          <Text selectable style={[s.muted, { fontSize: 11 }]} numberOfLines={1}>
            📁 {run.dir}
          </Text>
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
  onStarted,
  s,
}: {
  lab: Lab;
  picked: string[];
  rerun: string | null;
  runs: LabRun[];
  providers: string[];
  onClear(): void;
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
      : leavesOf(lab.steps)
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
        <Text style={s.muted}>{leaves.length ? `${leaves.length} nhánh: ${names.join(", ")}` : "Tích ô ☐ cạnh các nhánh trên cây để chọn"}</Text>
        <View style={s.grow} />
        {leaves.length || rerun ? <IconButton icon="X" label="Bỏ chọn" text="Bỏ chọn" onPress={onClear} s={s} /> : null}
      </View>
      {rerun ? (
        <Text style={s.muted}>
          {reuse ? `Các bước trước dùng lại kết quả của "${reuse.label}" (${reuse.dir}).` : "Chưa có lượt nào đi qua bước này: sẽ chạy từ đầu."}
        </Text>
      ) : null}
      <TextInput style={s.input} value={input} onChangeText={setInput} placeholder="Đầu vào: đường dẫn ảnh concept…" placeholderTextColor={s.c.foregroundMuted} />
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.th}>Chạy bằng</Text>
        {providers.map((p) => (
          <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: provider === p }} onPress={() => setProvider(p)} style={[s.chip, provider === p ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
            <Text style={provider === p ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{p}</Text>
          </Pressable>
        ))}
        <View style={s.grow} />
        <IconButton icon="FileText" label="Xem hướng dẫn agent sẽ nhận" text="Xem" disabled={!leaves.length} onPress={() => look.mutate()} s={s} />
        <ZoneButton label={m.isPending ? "Đang mở…" : `Chạy ${leaves.length || ""} nhánh`} icon="Play" color={COLOR} disabled={!leaves.length || m.isPending} onPress={() => m.mutate()} s={s} />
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
          Các bước của nhánh "{tail?.title}" thành khối, xếp theo làn công cụ. Sau đó bạn thêm cổng kiểm và ngưỡng ở tab Kiến trúc.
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
  const [view, setView] = useState<"tree" | "lanes">("tree");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rerun, setRerun] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [promoteLeaf, setPromoteLeaf] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newLane, setNewLane] = useState("");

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
  // Làn công cụ hiện nhánh của bước đang chọn (đi tiếp theo con đầu tiên tới lá).
  const laneLeaf = (() => {
    if (!draft || !draft.steps.length) return null;
    let cur = step ?? leavesOf(draft.steps)[0];
    for (;;) {
      const k = childrenOf(draft.steps, cur.id)[0];
      if (!k) return cur.id;
      cur = k;
    }
  })();

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Thử nghiệm workflow"
        color={COLOR}
        count={d.labs.length}
        hint="Tìm cách làm khả thi trước khi xây kiến trúc. Mỗi thử nghiệm là một cây: đi từ gốc tới một lá là một workflow, các nhánh dùng chung phần đầu. Muốn thử cách khác thì mọc nhánh mới từ bước tốt nhất, không phải làm lại từ đầu. Bước 'Cố định' làm đúng như ghi, bước 'Tự do' để AI tự suy luận. Tích nhiều nhánh rồi Chạy để thử song song, mỗi nhánh một chat. Màu mỗi bước là bản đồ điểm yếu từ các lượt chạy thật: xanh ổn, vàng phải sửa nhiều, đỏ hay hỏng, 🔥 là nút thắt. Nhánh nào gần đạt thì bấm 'Thành kiến trúc'."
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
            <TextInput
              style={[s.input, { minHeight: 44, textAlignVertical: "top" }]}
              multiline
              value={draft.goal}
              onChangeText={(goal) => change({ ...draft, goal })}
              placeholder="Mục tiêu / thế nào là đạt"
              placeholderTextColor={s.c.foregroundMuted}
            />
            <View style={[s.row, { flexWrap: "wrap" }]}>
              <TextInput style={s.input} value={draft.input} onChangeText={(input) => change({ ...draft, input })} placeholder="Ảnh concept mặc định" placeholderTextColor={s.c.foregroundMuted} />
              <TextInput style={s.input} value={draft.dir} onChangeText={(dir) => change({ ...draft, dir })} placeholder="Thư mục lưu kết quả các lượt" placeholderTextColor={s.c.foregroundMuted} />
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
              {(
                [
                  ["tree", "🌳 Cây thử nghiệm"],
                  ["lanes", "🏊 Làn công cụ (nhánh đang chọn)"],
                ] as const
              ).map(([v, t]) => (
                <Pressable key={v} accessibilityRole="tab" accessibilityState={{ selected: view === v }} onPress={() => setView(v)} style={[s.chip, view === v ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
                  <Text style={view === v ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{t}</Text>
                </Pressable>
              ))}
              <View style={s.grow} />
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
                  const n: LabStep = { id: uid(), parent: null, title: "Bước 1", lane: draft.lanes[0] ?? "AI tự chọn", mode: "fixed", how: "", retries: 0, review: false };
                  change({ ...draft, steps: [n] }, true);
                  setSelected(n.id);
                }}
                s={s}
              />
            ) : view === "tree" ? (
              <TreeView
                lab={draft}
                heat={heat}
                selected={selected}
                bottleneck={bottleneck}
                picked={picked}
                onSelect={(id) => setSelected(selected === id ? null : id)}
                onPick={(id) => {
                  const next = new Set(picked);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  setPicked(next);
                }}
                s={s}
              />
            ) : laneLeaf ? (
              <LaneView lab={draft} leaf={laneLeaf} heat={heat} selected={selected} bottleneck={bottleneck} onSelect={(id) => setSelected(selected === id ? null : id)} s={s} />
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

            <View style={[s.row, { flexWrap: "wrap" }]}>
              <Text style={s.th}>Làn công cụ</Text>
              {draft.lanes.map((l) => (
                <Pressable
                  key={l}
                  accessibilityRole="button"
                  accessibilityLabel={`Bỏ làn ${l}`}
                  onLongPress={() => !draft.steps.some((x) => x.lane === l) && change({ ...draft, lanes: draft.lanes.filter((x) => x !== l) }, true)}
                  style={[s.chip, { borderColor: tint(laneColor(draft, l), 0.6) }]}
                >
                  <Text style={{ color: laneColor(draft, l), fontSize: 12, fontWeight: "600" }}>{l}</Text>
                </Pressable>
              ))}
              <TextInput
                style={[s.input, { flex: 0, width: 150 }]}
                value={newLane}
                onChangeText={setNewLane}
                placeholder="+ công cụ mới (Enter)"
                placeholderTextColor={s.c.foregroundMuted}
                onSubmitEditing={() => {
                  const v = newLane.trim();
                  if (v && !draft.lanes.includes(v)) change({ ...draft, lanes: [...draft.lanes, v] }, true);
                  setNewLane("");
                }}
              />
            </View>

            <RunBox
              lab={draft}
              picked={[...picked]}
              rerun={rerun}
              runs={runs}
              providers={d.providers}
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
