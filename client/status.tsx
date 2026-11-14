import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { kmqStatusRpc, mcpDismissLostRpc, mcpReconnectRpc } from "../shared/accounts";
import type { useStyles } from "./styles";

export const STATUS_KEY = ["kmq", "status"];

/** What needs the user now: MCP servers that are down, chats that lost an MCP server. */
export function useStatus() {
  const status = useRpc(kmqStatusRpc);
  return useQuery({ queryKey: STATUS_KEY, queryFn: () => status({}), refetchInterval: 30_000 });
}

/** Chats that opened without one of their MCP servers, each with a button that reopens it. */
export function LostMcpList({ s }: { s: ReturnType<typeof useStyles> }) {
  const status = useStatus();
  const qc = useQueryClient();
  const toast = useToast();
  const rpc = useRpc(mcpReconnectRpc);
  const fix = useMutation({
    mutationFn: (agentId: string) => rpc({ agentId }),
    onSuccess: () => {
      toast.show("Đã mở lại chat, MCP đang nối lại. Lịch sử chat giữ nguyên.", { variant: "success" });
      setTimeout(() => void qc.invalidateQueries({ queryKey: STATUS_KEY }), 15_000);
    },
    onError: (e) => toast.show(String(e instanceof Error ? e.message : e), { variant: "error" }),
  });
  const dismissRpc = useRpc(mcpDismissLostRpc);
  const skip = useMutation({
    mutationFn: (l: { agentId: string; servers: string[] }) => dismissRpc(l),
    onSuccess: () => void qc.invalidateQueries({ queryKey: STATUS_KEY }),
    onError: (e) => toast.show(String(e instanceof Error ? e.message : e), { variant: "error" }),
  });
  const lost = (status.data?.mcpLost ?? []).filter((l) => !(skip.isPending && skip.variables?.agentId === l.agentId));
  if (!lost.length) return null;
  return (
    <View style={{ gap: 6 }}>
      {lost.map((l) => (
        <View key={l.agentId} style={[s.row, { gap: 8 }]}>
          <Text style={[s.text, s.grow]} numberOfLines={2}>
            <Text style={s.error}>● </Text>
            {l.title} · mất {l.servers.join(", ")}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={s.button}
            disabled={fix.isPending}
            onPress={() => fix.mutate(l.agentId)}
          >
            <Text style={s.buttonText}>{fix.isPending && fix.variables === l.agentId ? "Đang nối…" : "Nối lại"}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bỏ qua cảnh báo mất ${l.servers.join(", ")}`}
            style={s.ghost}
            disabled={skip.isPending}
            onPress={() => skip.mutate({ agentId: l.agentId, servers: l.servers })}
          >
            <Text style={s.text}>Bỏ qua</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
