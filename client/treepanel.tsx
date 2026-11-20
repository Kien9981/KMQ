// Bảng rời "Test tree" cạnh một chat. Mọi việc làm trong chat; bảng để xem tổng thể, sửa hộp, bấm A/B và 🔒 chốt.
// Chat có tool kmq_tree_update / kmq_box_result: tree trên bảng này đổi ngay khi chat sửa hoặc ghi kết quả.
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { labLinkedRpc, labLinkRpc, labStartRpc } from "../shared/lab";
import { LabWorkbench, useLab } from "./lab";
import { COLOR } from "./labgraph";
import { useStyles, tint } from "./styles";
import { IconButton } from "./ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));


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
  const [idea, setIdea] = useState("");
  const startRpc = useRpc(labStartRpc);
  const start = useMutation({
    mutationFn: () => startRpc({ agentId, idea, cwd: "", labId: "" }),
    onSuccess: (r) => {
      qc.setQueryData(["kmq", "lab"], r.overview);
      qc.setQueryData(key, { labId: r.id });
      setChoosing(false);
      setIdea("");
    },
    onError: (e) => toast.error(errText(e)),
  });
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
        <View style={[s.card, { gap: 10, borderWidth: 1, borderColor: tint(COLOR, 0.4) }]}>
          <Text style={s.strong}>🌱 Chat này là một test tree</Text>
          <Text style={s.muted}>Đi từng mục tiêu một: chat hỏi bạn mục tiêu quan trọng đầu tiên, đề xuất 2-3 cách thử (kèm kiểm công cụ đã đủ chưa), bạn đồng ý thì chạy, so A/B, bạn 🔒 chốt rồi mới sang mục tiêu sau. Chặng nào tắc thì biết ngay.</Text>
          <TextInput
            style={[s.input, { minHeight: 52, textAlignVertical: "top" }]}
            multiline
            value={idea}
            onChangeText={setIdea}
            placeholder="Ý tưởng (tuỳ chọn), vd: xe tăng stylized cho tower defense. Ảnh concept thì gửi trong chat."
            placeholderTextColor={s.c.foregroundMuted}
          />
          <View style={s.row}>
            <IconButton icon="Sprout" text={start.isPending ? "Đang tạo…" : "Bắt đầu tree trong chat này"} label="Tạo tree trống, gắn vào chat này và để chat dẫn dắt" tone={COLOR} disabled={start.isPending} onPress={() => start.mutate()} s={s} />
            {choosing ? <IconButton icon="X" text="Thôi" label="Giữ tree đang gắn" onPress={() => setChoosing(false)} s={s} /> : null}
          </View>
          {d.labs.length ? (
            <>
              <Text style={s.th}>Hoặc gắn tree có sẵn</Text>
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
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {current ? (
        <>
          <LabWorkbench d={d} current={current} s={s} navigation={navigation} onDeleted={() => void linked.refetch()} />
        </>
      ) : null}
      {layout.compact ? null : <View style={{ height: 24 }} />}
    </ScrollView>
  );
}
