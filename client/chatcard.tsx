import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { accountLoginRpc, chatAuthStateRpc, chatSwitchRpc, isAuthNotice, isLimitNotice } from "../shared/accounts";
import { useStyles } from "./styles";

const KIND = "kmq-auth";
const schema = z.object({ text: z.string() });

/** The CLI's "Not logged in" / "OAuth expired" line, replaced by a card that fixes this one chat. */
function AuthCard({ agentId, item, theme }: PluginTimelineItemProps<z.infer<typeof schema>>) {
  const s = useStyles(theme, true);
  const qc = useQueryClient();
  const toast = useToast();
  const stateRpc = useRpc(chatAuthStateRpc);
  const switchRpc = useRpc(chatSwitchRpc);
  const login = useRpc(accountLoginRpc);
  const key = ["kmq", "chat-auth", agentId];
  const state = useQuery({ queryKey: key, queryFn: () => stateRpc({ agentId }), refetchInterval: 20_000 });
  const [pick, setPick] = useState<string | null>(null);
  const [paidOk, setPaidOk] = useState(false);
  const onError = (e: unknown) => toast.show(String(e instanceof Error ? e.message : e), { variant: "error" });
  const switching = useMutation({
    mutationFn: (to: string) => switchRpc({ agentId, accountId: to }),
    onSuccess: (r) => {
      toast.show(r.resent ? "Đã đổi tài khoản, chat đang chạy tiếp." : "Đã đổi tài khoản. Nhắn tiếp để chat chạy.", { variant: "success" });
      void qc.invalidateQueries({ queryKey: ["kmq"] });
    },
    onError,
  });
  const signingIn = useMutation({
    mutationFn: (id: string) => login({ id }),
    onSuccess: () => toast.show("Đã mở trang đăng nhập trên trình duyệt của máy tính chạy Paseo.", { variant: "info" }),
    onError,
  });

  const d = state.data;
  // Fixed already (moved, or signed back in): leave a quiet line where the error was.
  if (!d || !d.failing) {
    return (
      <Text style={[s.muted, { paddingVertical: 4 }]}>
        {d
          ? isLimitNotice(item.data.text)
            ? `Hết limit ở lượt này · chat đang dùng ${d.label}. ${item.data.text.trim()}`
            : `Lỗi đăng nhập ở lượt này đã xử lý · chat đang dùng ${d.label}. Nhắn tiếp nếu chat chưa chạy lại.`
          : isLimitNotice(item.data.text) ? "Tài khoản hết limit." : "Lỗi đăng nhập tài khoản."}
      </Text>
    );
  }
  // Never preselect a paid account: it must be tapped on purpose.
  const chosen = pick && d.targets.some((t) => t.id === pick) ? pick : (d.targets.find((t) => !t.paid)?.id ?? null);
  const chosenPaid = !!d.targets.find((t) => t.id === chosen)?.paid;
  const busy = switching.isPending || signingIn.isPending;

  return (
    <View style={[s.card, { gap: 8, borderWidth: 1, borderColor: s.c.statusDanger, marginVertical: 4 }]}>
      <Text style={s.strong}>⚠ {d.label} {d.reason === "limit" ? "hết limit" : "mất đăng nhập"}, chat này dừng lại.</Text>
      {d.family === "codex" ? (
        <Text style={s.text}>Chat Codex không đổi được tài khoản giữa chừng. Đăng nhập lại rồi nhắn tiếp.</Text>
      ) : d.targets.length ? (
        <>
          <Text style={s.text}>Chọn tài khoản để chat chạy tiếp:</Text>
          <View style={s.wrap}>
            {d.targets.map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: chosen === t.id }}
                style={[s.chip, chosen === t.id ? s.chipOn : null]}
                disabled={busy}
                onPress={() => {
                  setPick(t.id);
                  setPaidOk(false);
                }}
              >
                <Text style={chosen === t.id ? s.chipTextOn : s.chipText}>{t.paid ? `${t.label} · tính phí` : t.label}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : (
        <Text style={s.text}>{d.reason === "limit" ? "Chưa có tài khoản Claude nào khác còn room. Chờ limit hồi rồi nhắn tiếp." : "Chưa có tài khoản Claude nào khác đang dùng được. Đăng nhập lại để chạy tiếp."}</Text>
      )}
      <View style={s.wrap}>
        {chosen ? (
          <Pressable
            accessibilityRole="button"
            style={[s.button, chosenPaid && !paidOk ? { backgroundColor: s.c.statusDanger } : null]}
            disabled={busy || d.running}
            onPress={() => (chosenPaid && !paidOk ? setPaidOk(true) : switching.mutate(chosen))}
          >
            <Text style={s.buttonText}>
              {switching.isPending ? "Đang đổi…" : chosenPaid && !paidOk ? "Dùng tài khoản tính phí?" : chosenPaid ? "Chắc chắn, đổi và chạy tiếp" : "Đổi và chạy tiếp"}
            </Text>
          </Pressable>
        ) : null}
        {d.reason === "auth" ? (
          <Pressable accessibilityRole="button" style={s.ghost} disabled={busy} onPress={() => signingIn.mutate(d.accountId)}>
            <Text style={s.chipText}>Đăng nhập lại {d.label}</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={s.muted} numberOfLines={2}>
        {chosenPaid ? "Tài khoản API key bị tính tiền theo lượng dùng, và có thể dùng model khác. " : ""}
        {chosen ? "Lịch sử chat giữ nguyên; tin nhắn cuối được gửi lại trên tài khoản mới. " : ""}
        Lỗi gốc: {item.data.text}
      </Text>
    </View>
  );
}

const replace = (text: string | undefined) =>
  text && (isAuthNotice(text) || isLimitNotice(text)) ? { items: [{ type: "plugin" as const, kind: KIND, version: 1, data: { text: text.trim() } }] } : undefined;

/** Puts the card in place of the sign-in error, whichever way the CLI reports it. */
export function contributeChatCard(client: PluginClientContext) {
  return [
    client.addTimelineRenderer({ kind: KIND, version: 1, schema, Component: AuthCard }),
    client.addTimelineTransformer({ id: "kmq-auth-error", query: { itemType: "error" }, transform: ({ item }) => replace(item.message) }),
    client.addTimelineTransformer({ id: "kmq-auth-notice", query: { itemType: "notification" }, transform: ({ item }) => replace(item.message) }),
    client.addTimelineTransformer({
      id: "kmq-auth-reply",
      query: { itemType: "assistant_message" },
      transform: ({ item, phase }) => (phase === "complete" ? replace(item.text) : undefined),
    }),
  ];
}
