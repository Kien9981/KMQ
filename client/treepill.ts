// Nút "Work tree" trên thanh ô nhập của mọi chat + lệnh /tree: bấm là mở bảng Work tree bên cạnh chat đó.
import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";

export function contributeTreeOpeners(client: PluginClientContext) {
  const pills = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();
  const register = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    const agentId = agent.id;
    const workspaceId = agent.workspaceId;
    pills.get(agentId)?.remove();
    pills.set(
      agentId,
      client.addComposerPill({
        id: "kmq-tree",
        workspaceId,
        agentId,
        button: {
          title: "Mở bảng Work tree bên cạnh chat này",
          icon: "Workflow",
          label: "Work tree",
          behavior: { kind: "action", onPress: () => client.openPanel("kmq-tree", { workspaceId, agentId }) },
        },
      }),
    );
  };
  const removeAll = () => {
    for (const p of pills.values()) p.remove();
    pills.clear();
  };
  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          removeAll();
          for (const { agent } of entries) register(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const u = message.payload;
          if (u.kind === "upsert") return register(u.agent);
          pills.get(u.agentId)?.remove();
          pills.delete(u.agentId);
        },
      });
      return undefined;
    })
    .catch((e) => {
      if (!lifetime.signal.aborted) console.error("KMQ: không theo dõi được danh sách chat", e);
    });
  const slash = client.addSlashCommand({
    name: "tree",
    description: "Mở bảng Work tree bên cạnh chat này",
    argumentHint: "",
    context: "agent",
    onSubmit: ({ openPanel }) => openPanel("kmq-tree"),
  });
  return () => {
    lifetime.abort();
    removeAll();
    slash();
  };
}
