import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { skillDeleteRpc, skillRestoreRpc, skillsOverviewRpc, type Skill } from "../shared/skills";
import { useStyles, ZONE } from "./styles";
import { IconButton, Pill, Section } from "./ui";

const KEY = ["kmq", "skills"];
const KIND: Record<Skill["kind"], { label: string; color: string }> = {
  local: { label: "Claude", color: "#D97706" },
  cloud: { label: "claude.ai", color: "#3B82F6" },
  codex: { label: "Codex", color: "#10B981" },
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SkillsTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const toast = useToast();
  const qc = useQueryClient();
  const overview = useRpc(skillsOverviewRpc);
  const del = useRpc(skillDeleteRpc);
  const restore = useRpc(skillRestoreRpc);
  const q = useQuery({ queryKey: KEY, queryFn: () => overview({}) });
  const [filter, setFilter] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);

  const done = (d: Awaited<ReturnType<typeof overview>>) => qc.setQueryData(KEY, d);
  const remove = useMutation({
    mutationFn: (sk: Skill) => del({ id: sk.id }),
    onSuccess: (d, sk) => {
      done(d);
      setConfirm(null);
      toast.show(sk.kind === "cloud" ? `Đã gỡ ${sk.name} khỏi các tài khoản` : `Đã xoá ${sk.name} (còn bản sao lưu)`);
    },
    onError: (e) => toast.show(errText(e)),
  });
  const back = useMutation({
    mutationFn: (sk: Skill) => restore({ id: sk.id }),
    onSuccess: done,
    onError: (e) => toast.show(errText(e)),
  });

  const all = q.data?.skills ?? [];
  const f = filter.trim().toLowerCase();
  const list = f ? all.filter((x) => x.name.toLowerCase().includes(f) || x.description.toLowerCase().includes(f)) : all;

  return (
    <Section
      s={s}
      title="Skill của bạn"
      color={ZONE.skills}
      count={all.filter((x) => !x.hidden).length}
      hint={
        "Chỉ hiện skill bạn tự tạo, không có skill mặc định của Claude/Codex. " +
        "Skill tạo trên claude.ai được KMQ tự chép vào ~/.claude/skills để mọi tài khoản và mọi chat mới đều gọi được bằng /tên-skill (5 phút kiểm tra một lần). " +
        "Xoá skill máy: chuyển thư mục vào bản sao lưu " +
        (q.data?.backups ?? "") +
        ". Gỡ skill claude.ai: KMQ thôi chép nó sang các tài khoản; muốn xoá hẳn thì xoá trên claude.ai."
      }
      right={<IconButton s={s} icon="RefreshCw" label="Tải lại" onPress={() => q.refetch()} />}
    >
      <TextInput style={[s.input, { flex: 0 }]} placeholder="Tìm skill…" placeholderTextColor={s.c.foregroundMuted} value={filter} onChangeText={setFilter} />
      {q.isLoading ? <Text style={s.muted}>Đang đọc…</Text> : null}
      {q.error ? <Text style={s.error}>{errText(q.error)}</Text> : null}
      {q.data && list.length === 0 ? <Text style={s.muted}>Không có skill nào.</Text> : null}
      {list.length ? (
        <View style={s.table}>
          {list.map((sk, i) => {
            const k = KIND[sk.kind];
            const asking = confirm === sk.id;
            return (
              <View key={sk.id} style={[s.tr, i ? s.trLine : null, { alignItems: "flex-start", opacity: sk.hidden ? 0.55 : 1 }]}>
                <View style={[s.grow, { gap: 3 }]}>
                  <View style={s.wrap}>
                    <Text style={s.strong}>/{sk.name}</Text>
                    <Pill s={s} text={k.label} color={k.color} />
                    {sk.hidden ? <Pill s={s} text="Đã gỡ" color={s.c.foregroundMuted} /> : null}
                    {sk.kind === "cloud" && sk.accounts && sk.accounts > 1 ? <Pill s={s} text={`${sk.accounts} tài khoản`} color={k.color} /> : null}
                  </View>
                  {sk.description ? (
                    <Text style={s.muted} numberOfLines={2}>
                      {sk.description}
                    </Text>
                  ) : null}
                </View>
                {sk.hidden ? (
                  <IconButton s={s} icon="RotateCcw" label={`Khôi phục ${sk.name}`} text="Khôi phục" tone={k.color} disabled={back.isPending} onPress={() => back.mutate(sk)} />
                ) : asking ? (
                  <View style={s.row}>
                    <IconButton s={s} icon="X" label="Huỷ" onPress={() => setConfirm(null)} />
                    <IconButton
                      s={s}
                      icon="Trash2"
                      tone="danger"
                      label={`Xác nhận xoá ${sk.name}`}
                      text={sk.kind === "cloud" ? "Gỡ" : "Xoá"}
                      disabled={remove.isPending}
                      onPress={() => remove.mutate(sk)}
                    />
                  </View>
                ) : (
                  <IconButton s={s} icon="Trash2" label={`Xoá ${sk.name}`} onPress={() => setConfirm(sk.id)} />
                )}
              </View>
            );
          })}
        </View>
      ) : null}
    </Section>
  );
}
