// Tab "Workflow tree": mọi test tree, mỗi tree một dòng: các chặng (🔒 / ⛔ / đang làm), chat của nó,
// chạy tự động khi đã chốt hết. Tree đã chốt hết chính là workflow (thay cho "kiến trúc" cũ).
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { goalsInOrder, goalState, isReady, KINDS, labRunRpc, labStartRpc, type Lab, type LabOverview } from "../shared/lab";
import { errText, KEY, LabWorkbench, StagesBar, useLab } from "./lab";
import { COLOR } from "./labgraph";
import { tint, useStyles, type Styles } from "./styles";
import { IconButton, ModalActions, Section, ZoneButton } from "./ui";

type Navigation = PluginScreenProps["navigation"];

function summary(lab: Lab): { text: string; color: string } {
  const goals = goalsInOrder(lab);
  if (!goals.length) return { text: "chưa có mục tiêu", color: "#94A3B8" };
  const locked = goals.filter((g) => goalState(lab, g.id) === "locked").length;
  const stuck = goals.filter((g) => goalState(lab, g.id) === "stuck").length;
  if (isReady(lab)) return { text: `✅ workflow sẵn sàng · ${goals.length} chặng`, color: KINDS.lock.color };
  return { text: `🔒 ${locked}/${goals.length} chặng${stuck ? ` · ⛔ ${stuck} tắc` : ""}`, color: stuck ? KINDS.stuck.color : "#F59E0B" };
}

function TreeRow({ d, lab, open, onOpen, navigation, s }: { d: LabOverview; lab: Lab; open: boolean; onOpen(): void; navigation?: Navigation; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const startRpc = useRpc(labStartRpc);
  const runRpc = useRpc(labRunRpc);
  const chats = d.chats[lab.id] ?? [];
  const sum = summary(lab);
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
        {isReady(lab) ? <IconButton icon="Play" text={run.isPending ? "Đang mở…" : "Chạy tự động"} label="Chạy cả workflow đã chốt trong chat mới" tone="#10B981" disabled={run.isPending} onPress={() => run.mutate()} s={s} /> : null}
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
        title="Workflow tree"
        color={COLOR}
        count={d.labs.length}
        hint="Mỗi tree đi từ con số 0 tới workflow tự động, từng mục tiêu một: 🎯 mục tiêu → 🧪 các cách thử → 🚦 kiểm máy → ⚖️ so (bạn bấm A/B) → 🔒 chốt (hoặc ⛔ tắc). Làm việc trong chat; bảng cạnh chat (nút Test tree) để xem và bấm. Tree đã chốt hết mục tiêu là một workflow: bấm Chạy tự động để làm lại cả chuỗi cho asset mới."
        right={<ZoneButton label="Tree mới" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />}
        s={s}
      >
        {!d.labs.length ? <Text style={s.muted}>Chưa có tree. Trong một chat bấm nút "Test tree" rồi "Bắt đầu", hoặc bấm "Tree mới" ở đây.</Text> : null}
        {ready.length ? <Text style={[s.th, { color: KINDS.lock.color }]}>✅ Workflow đã chốt ({ready.length})</Text> : null}
        {ready.map((l) => (
          <TreeRow key={l.id} d={d} lab={l} open={openId === l.id} onOpen={() => setOpenId(openId === l.id ? null : l.id)} navigation={navigation} s={s} />
        ))}
        {doing.length ? <Text style={[s.th, { color: "#F59E0B" }]}>🧪 Đang thử ({doing.length})</Text> : null}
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
