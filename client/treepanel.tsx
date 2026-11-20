// Bảng rời "Work tree" cạnh một chat. Chat chọn một work tree: tree đã có chặng 🔒 thì chat ĐI THEO (làm asset mới đúng công thức,
// kết quả vào lượt chạy, không đè tree) rồi làm tiếp chặng chưa chốt; tree mới thì chat dẫn dắt từng mục tiêu.
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { goalsInOrder, isReady, KINDS, labFollowRpc, labLinkedRpc, labLinkRpc, labStartRpc, lockedGoals, treeStats, type Lab, type LabOverview, type LabRun } from "../shared/lab";
import { LabWorkbench, useLab } from "./lab";
import { COLOR } from "./labgraph";
import { useStyles, tint, type Styles } from "./styles";
import { IconButton } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const RUN_ST: Record<LabRun["stages"][number]["status"], { icon: string; color: string }> = {
  "": { icon: "○", color: "#94A3B8" },
  doing: { icon: "▶", color: "#22D3EE" },
  pass: { icon: "✓", color: "#10B981" },
  fail: { icon: "✗", color: "#EF4444" },
  stuck: { icon: "⛔", color: "#EF4444" },
};

/** Trạng thái ngắn của một tree: chặng đã chốt + độ ngon (số lượt chạy đạt). */
export function treeLine(lab: Lab, d: LabOverview): string {
  const goals = goalsInOrder(lab);
  const locked = lockedGoals(lab).length;
  const st = treeStats(lab, d.runs);
  const base = !goals.length ? "🌱 chưa có mục tiêu" : isReady(lab) ? `✅ chốt hết ${goals.length} chặng` : `🔒 ${locked}/${goals.length} chặng`;
  return [base, st.runs ? `chạy ${st.runs} lần, ${st.pass} đạt` : "", st.weak ? `yếu: ${st.weak.slice(0, 24)}` : ""].filter(Boolean).join(" · ");
}

/** Lượt chạy của chat này: từng chặng đã chốt ✓/✗ cho asset mới. */
function RunBar({ run, lab, s }: { run: LabRun; lab: Lab; s: Styles }) {
  const name = (id: string) => lab.steps.find((x) => x.id === id)?.title ?? id;
  const head = run.state === "doing" ? "▶ Đang đi theo tree" : run.state === "done" ? "✅ Đã đi hết các chặng đã chốt" : run.state === "fail" ? "⛔ Lượt chạy dừng" : "Lượt đã gỡ";
  return (
    <View style={[s.card, { gap: 6, borderWidth: 1, borderColor: tint("#22D3EE", 0.5) }]}>
      <Text style={s.strong}>
        {head} <Text style={s.muted}>· lượt {run.id}</Text>
      </Text>
      {run.input ? <Text style={[s.muted, { fontSize: 11.5 }]}>Đầu vào: {run.input}</Text> : null}
      {run.stages.map((x, i) => (
        <View key={x.goal} style={[s.row, { gap: 6 }]}>
          <Text style={{ color: RUN_ST[x.status].color, fontWeight: "800", width: 16 }}>{RUN_ST[x.status].icon}</Text>
          <Text style={[s.text, s.grow, { fontSize: 12 }]} numberOfLines={1}>
            {i + 1}. {KINDS.goal.icon} {name(x.goal)}
          </Text>
          {x.note ? (
            <Text style={[s.muted, { fontSize: 11, maxWidth: 200 }]} numberOfLines={1}>
              {x.note}
            </Text>
          ) : null}
        </View>
      ))}
      <Text style={[s.muted, { fontSize: 11 }]}>Kết quả của asset mới nằm ở lượt chạy, tree không bị đè. Đi hết các chặng đã chốt thì chat làm tiếp phần chưa chốt của tree.</Text>
    </View>
  );
}

export function TreePanel({ theme, params, navigation, layout }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  const s = useStyles(theme, true);
  const qc = useQueryClient();
  const toast = useToast();
  const linkedRpc = useRpc(labLinkedRpc);
  const linkRpc = useRpc(labLinkRpc);
  const followRpc = useRpc(labFollowRpc);
  const startRpc = useRpc(labStartRpc);
  const lab = useLab();
  const key = ["kmq", "lab-link", agentId];
  // Chat có thể tự gắn (kmq_tree_link) nên hỏi lại định kỳ.
  const linked = useQuery({ queryKey: key, queryFn: () => linkedRpc({ agentId }), refetchInterval: 4_000, enabled: !!agentId });
  const [choosing, setChoosing] = useState(false);
  const [idea, setIdea] = useState("");
  const [input, setInput] = useState("");
  const done = (labId: string, runId: string | null) => {
    qc.setQueryData(key, { labId, runId });
    setChoosing(false);
    setIdea("");
    setInput("");
  };
  const start = useMutation({
    mutationFn: () => startRpc({ agentId, idea, cwd: "", labId: "" }),
    onSuccess: (r) => (qc.setQueryData(["kmq", "lab"], r.overview), done(r.id, null)),
    onError: (e) => toast.error(errText(e)),
  });
  const follow = useMutation({
    mutationFn: (labId: string) => followRpc({ agentId, labId, input }).then((r) => ({ ...r, labId })),
    onSuccess: (r) => (qc.setQueryData(["kmq", "lab"], r.overview), done(r.labId, r.runId), toast.show("Chat đang đi theo tree", { variant: "success" })),
    onError: (e) => toast.error(errText(e)),
  });
  const build = useMutation({
    mutationFn: (labId: string) => startRpc({ agentId, idea: "", cwd: "", labId }).then((r) => ({ ...r, labId })),
    onSuccess: (r) => (qc.setQueryData(["kmq", "lab"], r.overview), done(r.labId, null)),
    onError: (e) => toast.error(errText(e)),
  });
  const unlink = useMutation({
    mutationFn: () => linkRpc({ agentId, labId: null }),
    onSuccess: () => (qc.setQueryData(key, { labId: null, runId: null }), setChoosing(false)),
    onError: (e) => toast.error(errText(e)),
  });
  const busy = start.isPending || follow.isPending || build.isPending;

  if (!agentId) return <Text style={[s.muted, { padding: 12 }]}>Mở một chat để chọn work tree.</Text>;
  if (lab.error) return <Text style={[s.error, { padding: 12 }]}>{errText(lab.error)}</Text>;
  const d = lab.data;
  if (!d || !linked.data) return <Text style={[s.muted, { padding: 12 }]}>Đang tải…</Text>;
  const current = d.labs.find((l) => l.id === linked.data.labId) ?? null;
  const run = linked.data.runId ? d.runs.find((r) => r.id === linked.data.runId) : undefined;
  // Tree có chặng đã chốt (đi theo được) lên trước, ngon nhất (nhiều lượt đạt) trước.
  const trees = [...d.labs].sort((a, b) => lockedGoals(b).length - lockedGoals(a).length || treeStats(b, d.runs).pass - treeStats(a, d.runs).pass || a.name.localeCompare(b.name));

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.body, { gap: 12 }]}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={[s.title, { color: COLOR }]}>🌳 Work tree</Text>
        <View style={s.grow} />
        {current && !choosing ? (
          <>
            <IconButton icon="Repeat" text="Đổi tree" label="Chọn work tree khác cho chat này" onPress={() => setChoosing(true)} s={s} />
            <IconButton icon="Unlink" text="Gỡ" label="Gỡ tree khỏi chat này" onPress={() => unlink.mutate()} s={s} />
          </>
        ) : null}
      </View>

      {!current || choosing ? (
        <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(COLOR, 0.4) }]}>
          <Text style={s.strong}>Chat này đi theo work tree nào?</Text>
          <Text style={s.muted}>Tree đã có chặng 🔒: chat làm asset mới đúng công thức đã chốt (kết quả để riêng, tree không bị đè), xong thì làm tiếp phần chưa chốt. Tree mới: chat hỏi từng mục tiêu, đề xuất cách thử, bạn so A/B và 🔒 chốt.</Text>
          {trees.some((l) => lockedGoals(l).length) ? (
            <TextInput
              style={[s.input, { minHeight: 40, textAlignVertical: "top" }]}
              multiline
              value={input}
              onChangeText={setInput}
              placeholder="Đầu vào của asset mới (tuỳ chọn, gửi trong chat sau cũng được), vd: concept library/xelan2.png, model mẫu xelan2.blend"
              placeholderTextColor={s.c.foregroundMuted}
            />
          ) : null}
          {trees.map((l) => {
            const can = lockedGoals(l).length > 0;
            return (
              <View key={l.id} style={[s.row, { flexWrap: "wrap", gap: 6, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: l.id === current?.id ? COLOR : s.c.border }]}>
                <View style={[s.grow, { minWidth: 160, gap: 2 }]}>
                  <Text style={s.strong} numberOfLines={1}>
                    {l.icon} {l.name}
                  </Text>
                  <Text style={[s.muted, { fontSize: 11 }]} numberOfLines={2}>
                    {treeLine(l, d)}
                    {l.project ? ` · ${l.project.split(/[\\/]/).pop()}` : ""}
                  </Text>
                </View>
                {can ? <IconButton icon="Play" text="Đi theo" label="Chat làm asset mới theo các chặng đã chốt của tree này" tone="#10B981" disabled={busy} onPress={() => follow.mutate(l.id)} s={s} /> : null}
                <IconButton icon="Pencil" text={can ? "Sửa tree" : "Làm tiếp"} label="Chat làm tiếp / sửa tree này (không làm asset mới)" disabled={busy} onPress={() => build.mutate(l.id)} s={s} />
              </View>
            );
          })}
          <View style={{ gap: 6, paddingTop: 4 }}>
            <Text style={s.th}>Hoặc tree mới</Text>
            <TextInput style={[s.input, { minHeight: 40, textAlignVertical: "top" }]} multiline value={idea} onChangeText={setIdea} placeholder="Ý tưởng (tuỳ chọn), vd: xe tăng stylized cho tower defense" placeholderTextColor={s.c.foregroundMuted} />
            <View style={s.row}>
              <IconButton icon="Sprout" text={start.isPending ? "Đang tạo…" : "+ Tree mới"} label="Tạo tree trống, chat dẫn dắt từng mục tiêu" tone={COLOR} disabled={busy} onPress={() => start.mutate()} s={s} />
              {choosing ? <IconButton icon="X" text="Thôi" label="Giữ tree đang gắn" onPress={() => setChoosing(false)} s={s} /> : null}
            </View>
          </View>
        </View>
      ) : null}

      {current ? (
        <>
          {run ? <RunBar run={run} lab={current} s={s} /> : null}
          <LabWorkbench d={d} current={current} s={s} navigation={navigation} onDeleted={() => void linked.refetch()} />
        </>
      ) : null}
      {layout.compact ? null : <View style={{ height: 24 }} />}
    </ScrollView>
  );
}
