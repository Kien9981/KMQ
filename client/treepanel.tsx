// Bảng rời "Test tree" cạnh một chat: gắn chat với một tree, xem và sửa tree đầy đủ công cụ.
// Chat có tool kmq_tree_update: bạn bảo "update … vào test tree" thì tree trên bảng này đổi ngay.
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { labLinkedRpc, labLinkRpc } from "../shared/lab";
import { LabWorkbench, NewLabButton, useLab } from "./lab";
import { COLOR } from "./labgraph";
import { useStyles, tint } from "./styles";
import { IconButton } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const SAY = [
  "update cách làm bước UV vừa chốt vào test tree",
  "ghi bài học này vào test tree",
  "thêm cổng kiểm đếm tris sau bước dựng mesh",
  "đổi ngưỡng chấm điểm texture lên 8",
];

export function TreePanel({ theme, params, navigation, layout }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  const s = useStyles(theme, true);
  const qc = useQueryClient();
  const toast = useToast();
  const linkedRpc = useRpc(labLinkedRpc);
  const linkRpc = useRpc(labLinkRpc);
  const lab = useLab();
  const key = ["kmq", "lab-link", agentId];
  // Chat có thể tự gắn (kmq_tree_link) nên hỏi lại định kỳ.
  const linked = useQuery({ queryKey: key, queryFn: () => linkedRpc({ agentId }), refetchInterval: 4_000, enabled: !!agentId });
  const [choosing, setChoosing] = useState(false);
  const link = useMutation({
    mutationFn: (labId: string | null) => linkRpc({ agentId, labId }),
    onSuccess: (r) => {
      qc.setQueryData(key, r);
      setChoosing(false);
    },
    onError: (e) => toast.error(errText(e)),
  });

  if (!agentId) return <Text style={[s.muted, { padding: 12 }]}>Mở một chat để gắn test tree.</Text>;
  if (lab.error) return <Text style={[s.error, { padding: 12 }]}>{errText(lab.error)}</Text>;
  const d = lab.data;
  if (!d || !linked.data) return <Text style={[s.muted, { padding: 12 }]}>Đang tải…</Text>;
  const current = d.labs.find((l) => l.id === linked.data.labId) ?? null;

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.body, { gap: 12 }]}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={[s.title, { color: COLOR }]}>🧪 Test tree</Text>
        <View style={s.grow} />
        {current && !choosing ? (
          <>
            <IconButton icon="Repeat" text="Đổi tree" label="Gắn chat này với tree khác" onPress={() => setChoosing(true)} s={s} />
            <IconButton icon="Unlink" text="Gỡ" label="Gỡ tree khỏi chat này" onPress={() => link.mutate(null)} s={s} />
          </>
        ) : null}
      </View>

      {!current || choosing ? (
        <View style={[s.card, { gap: 8, borderWidth: 1, borderColor: tint(COLOR, 0.4) }]}>
          <Text style={s.strong}>{current ? "Đổi sang tree khác" : "Gắn chat này với một test tree"}</Text>
          <Text style={s.muted}>
            Gắn xong, bảng này hiện tree cạnh chat. Khi hai bên chốt được gì, bạn nói trong chat, vd "update … vào test tree", chat sẽ sửa đúng hộp và tree đổi ngay tại đây (có lịch sử để hoàn tác).
          </Text>
          <View style={s.wrap}>
            {d.labs.map((l) => (
              <Pressable
                key={l.id}
                accessibilityRole="button"
                disabled={link.isPending}
                onPress={() => link.mutate(l.id)}
                style={[s.chip, l.id === current?.id ? { backgroundColor: COLOR, borderColor: COLOR } : null]}
              >
                <Text style={l.id === current?.id ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>
                  {l.icon} {l.name}
                </Text>
              </Pressable>
            ))}
            <NewLabButton onCreated={(id) => link.mutate(id)} s={s} />
          </View>
          {choosing ? <IconButton icon="X" text="Thôi" label="Giữ tree đang gắn" onPress={() => setChoosing(false)} s={s} /> : null}
        </View>
      ) : null}

      {current ? (
        <>
          <View style={[s.card, { gap: 4, backgroundColor: tint("#EC4899", 0.08) }]}>
            <Text style={[s.text, { fontSize: 12 }]}>
              Chat này đọc/sửa được tree <Text style={{ fontWeight: "700" }}>{current.icon} {current.name}</Text>. Nói trong chat, vd:
            </Text>
            {SAY.map((t) => (
              <Text key={t} selectable style={[s.muted, { fontSize: 11.5 }]}>
                • "{t}"
              </Text>
            ))}
            <Text style={[s.muted, { fontSize: 10.5 }]}>Chat mở trước khi cập nhật KMQ chưa có tool sửa tree: mở lại chat (hoặc chat mới) là có.</Text>
          </View>
          <LabWorkbench d={d} current={current} s={s} navigation={navigation} panel onDeleted={() => void linked.refetch()} />
        </>
      ) : null}
      {layout.compact ? null : <View style={{ height: 24 }} />}
    </ScrollView>
  );
}
