// Tab "Work tree": tổng quan mọi tree, mỗi tree một dòng: các chặng, độ ngon (lượt chạy đạt, chặng yếu), chat của nó.
// Làm asset mới thì vào chat bấm "Work tree" → Đi theo; ở đây cũng có nút Đi theo (mở chat mới).
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { goalsInOrder, goalState, isReady, KINDS, labNotifyRpc, labRunRpc, labStartRpc, lockedGoals, type Lab, type LabOverview } from "../shared/lab";
import { treeLine } from "./treepanel";
import { errText, KEY, LabWorkbench, StagesBar, useLab } from "./lab";
import { COLOR } from "./labgraph";
import { tint, useStyles, type Styles } from "./styles";
import { IconButton, ModalActions, Section, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];

function summary(lab: Lab, d: LabOverview): { text: string; color: string } {
  const goals = goalsInOrder(lab);
  const stuck = goals.filter((g) => goalState(lab, g.id) === "stuck").length;
  const text = `${treeLine(lab, d)}${stuck ? ` · ⛔ ${stuck} tắc` : ""}`;
  return { text, color: !goals.length ? "#94A3B8" : isReady(lab) ? KINDS.lock.color : stuck ? KINDS.stuck.color : "#F59E0B" };
}

function TreeRow({ d, lab, open, onOpen, navigation, s }: { d: LabOverview; lab: Lab; open: boolean; onOpen(): void; navigation?: Navigation; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const startRpc = useRpc(labStartRpc);
  const runRpc = useRpc(labRunRpc);
  const chats = d.chats[lab.id] ?? [];
  const sum = summary(lab, d);
  const project = d.projects.find((p) => p.path === lab.project)?.name ?? (lab.project ? lab.project.split(/[\\/]/).pop() : "");
  const chat = useMutation({
    mutationFn: () => startRpc({ agentId: "", idea: "", cwd: lab.project, labId: lab.id }),
    onSuccess: (r) => (qc.setQueryData(KEY, r.overview), navigation?.openAgent({ agentId: r.agentId })),
    onError: (e) => toast.error(errText(e)),
  });
  const run = useMutation({
    mutationFn: () => runRpc({ labId: lab.id, input: "" }),
    onSuccess: (r) => (qc.setQueryData(KEY, r.overview), navigation?.openAgent({ agentId: r.agentId })),
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: open ? COLOR : s.c.border, backgroundColor: open ? tint(COLOR, 0.06) : "transparent" }}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onOpen} style={[s.row, s.grow, { minWidth: 200 }]}>
          <Text style={{ fontSize: 16 }}>{lab.icon}</Text>
          <Text style={[s.strong, { flexShrink: 1 }]} numberOfLines={1}>
            {lab.name}
          </Text>
          {project ? <Text style={[s.muted, { fontSize: 11 }]}>· {project}</Text> : null}
          <Text style={{ color: sum.color, fontSize: 12, fontWeight: "600" }}>{sum.text}</Text>
        </Pressable>
        {chats.length ? (
          <IconButton icon="MessageSquare" text="Mở chat" label="Mở chat đang gắn tree này" onPress={() => navigation?.openAgent({ agentId: chats[chats.length - 1] })} s={s} />
        ) : null}
        <IconButton icon="MessageSquarePlus" text={chat.isPending ? "Đang mở…" : "Chat mới"} label="Mở chat mới gắn với tree này để làm tiếp" disabled={chat.isPending} onPress={() => chat.mutate()} s={s} />
        {lockedGoals(lab).length ? <IconButton icon="Play" text={run.isPending ? "Đang mở…" : "Đi theo (chat mới)"} label="Mở chat mới đi theo các chặng đã chốt của tree này cho asset mới" tone="#10B981" disabled={run.isPending} onPress={() => run.mutate()} s={s} /> : null}
      </View>
      <StagesBar lab={lab} onPick={() => onOpen()} s={s} />
    </View>
  );
}

export function WorkflowsTab({ theme, compact, navigation }: { theme: PluginTheme; compact: boolean; navigation?: Navigation }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useLab();
  const startRpc = useRpc(labStartRpc);
  const notifyRpc = useRpc(labNotifyRpc);
  const notify = useMutation({
    mutationFn: (on: boolean) => notifyRpc({ on }),
    onSuccess: (r) => qc.setQueryData(KEY, r),
    onError: (e) => toast.error(errText(e)),
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [idea, setIdea] = useState("");
  const [project, setProject] = useState("");
  const start = useMutation({
    mutationFn: () => startRpc({ agentId: "", idea, cwd: project, labId: "" }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r.overview);
      setAdding(false);
      setIdea("");
      setOpenId(r.id);
      navigation?.openAgent({ agentId: r.agentId });
    },
    onError: (e) => toast.error(errText(e)),
  });
  if (q.error) return <Text style={s.error}>{errText(q.error)}</Text>;
  const d = q.data;
  if (!d) return <Text style={s.muted}>Đang tải…</Text>;
  const ready = d.labs.filter(isReady);
  const doing = d.labs.filter((l) => !isReady(l));
  const current = d.labs.find((l) => l.id === openId) ?? null;
  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Work tree"
        color={COLOR}
        count={d.labs.length}
        hint="Mọi thứ là work tree, chỉ khác tree nào đã ngon và tree nào đang làm. Mỗi tree đi từng mục tiêu: 🎯 → 🧪 cách thử → 🚦 kiểm máy → ⚖️ so (bạn bấm A/B) → 🔒 chốt (hoặc ⛔ tắc). Làm asset mới: trong chat bấm nút Work tree → chọn tree → Đi theo. Độ ngon = số lượt chạy đạt."
        right={
          <View style={s.row}>
            <IconButton
              icon={d.notify ? "Bell" : "BellOff"}
              text={d.notify ? "Báo: bật" : "Báo: tắt"}
              label={d.notify ? "Đang bật: chat làm tree có việc chờ bạn (bấm A/B, chốt, duyệt…) thì Paseo báo. Bấm để tắt." : "Đang tắt thông báo khi tree chờ bạn. Bấm để bật."}
              disabled={notify.isPending}
              onPress={() => notify.mutate(!d.notify)}
              s={s}
            />
            <ZoneButton label="Tree mới" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />
          </View>
        }
        s={s}
      >
        {!d.labs.length ? <Text style={s.muted}>Chưa có tree. Trong một chat bấm nút "Work tree" rồi "Bắt đầu", hoặc bấm "Tree mới" ở đây.</Text> : null}
        {ready.length ? <Text style={[s.th, { color: KINDS.lock.color }]}>✅ Đã chốt hết ({ready.length})</Text> : null}
        {ready.map((l) => (
          <TreeRow key={l.id} d={d} lab={l} open={openId === l.id} onOpen={() => setOpenId(openId === l.id ? null : l.id)} navigation={navigation} s={s} />
        ))}
        {doing.length ? <Text style={[s.th, { color: "#F59E0B" }]}>🧪 Đang làm ({doing.length})</Text> : null}
        {doing.map((l) => (
          <TreeRow key={l.id} d={d} lab={l} open={openId === l.id} onOpen={() => setOpenId(openId === l.id ? null : l.id)} navigation={navigation} s={s} />
        ))}
      </Section>
      {current ? (
        <Section title={`${current.icon} ${current.name}`} color={COLOR} s={s}>
          <LabWorkbench d={d} current={current} s={s} navigation={navigation} onDeleted={() => setOpenId(null)} />
        </Section>
      ) : null}
      <Modal title="Tree mới" open={adding} onOpenChange={(o) => !o && setAdding(false)}>
        <Modal.Content>
          <Text style={s.muted}>Mở một chat mới gắn tree trống. Chat sẽ hỏi bạn mục tiêu quan trọng đầu tiên rồi đề xuất cách thử.</Text>
          <TextInput style={[s.input, { minHeight: 52, textAlignVertical: "top" }]} multiline value={idea} onChangeText={setIdea} placeholder="Ý tưởng (tuỳ chọn), vd: xe pháo stylized từ concept.png" placeholderTextColor={s.c.foregroundMuted} />
          <Text style={s.th}>Project</Text>
          <View style={s.wrap}>
            {d.projects.map((p) => (
              <Pressable key={p.path} accessibilityRole="radio" accessibilityState={{ checked: project === p.path }} onPress={() => setProject(project === p.path ? "" : p.path)} style={[s.chip, project === p.path ? { backgroundColor: COLOR, borderColor: COLOR } : null]}>
                <Text style={project === p.path ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{p.name}</Text>
              </Pressable>
            ))}
          </View>
          <ModalActions onCancel={() => setAdding(false)} confirm="Mở chat" busy={start.isPending} onConfirm={() => start.mutate()} s={s} />
        </Modal.Content>
      </Modal>
    </View>
  );
}
