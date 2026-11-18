import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { contributeChatCard } from "./client/chatcard";
import { contributeTreeOpeners } from "./client/treepill";
import { KmqPanel } from "./client/panel";
import { KmqScreen } from "./client/screen";
import { useStatus } from "./client/status";
import { TreePanel } from "./client/treepanel";

function KmqItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const status = useStatus();
  const down = status.data?.mcpDown ?? [];
  const lost = status.data?.mcpLost ?? [];
  const color = down.length || lost.length ? theme.colors.statusWarning : null;
  return (
    <SidebarRow
      icon="Boxes"
      active={currentScreen?.screenId === "main"}
      onPress={() => openScreen({ screenId: "main", params: down.length ? { tab: "mcp", at: String(Date.now()) } : undefined })}
      trailing={color ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color, marginRight: 6 }} /> : undefined}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const stops = [
    ...contributeChatCard(client),
    contributeTreeOpeners(client),
    client.addScreen({ id: "main", title: "KMQ", Component: KmqScreen }),
    client.addSidebarHeaderItem({ id: "main", title: "KMQ", Component: KmqItem }),
    client.addWorkspacePanel({
      id: "kmq-mcp",
      title: "KMQ",
      icon: "Boxes",
      locations: ["explorer", "workspace"],
      Component: KmqPanel,
    }),
    client.addAgentPanel({ id: "kmq-tree", title: "Test tree", icon: "Workflow", locations: ["workspace", "explorer"], Component: TreePanel }),
    client.addCommandCenterItem({
      id: "open-kmq-tree",
      title: "KMQ: Test tree cạnh chat này",
      icon: "Workflow",
      keywords: ["test tree", "thử nghiệm", "workflow", "quy trình", "kmq"],
      context: "agent",
      onSelect({ openPanel }) {
        openPanel("kmq-tree");
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-mcp",
      title: "KMQ: MCP server",
      icon: "Plug",
      keywords: ["mcp", "kmq"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "main", params: { tab: "mcp", at: String(Date.now()) } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-folders",
      title: "KMQ: Đính kèm thư mục",
      icon: "FolderPlus",
      keywords: ["also included", "folder", "thư mục", "đính kèm", "kmq"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "main", params: { tab: "folders", at: String(Date.now()) } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-orchestration",
      title: "KMQ: Vai trò",
      icon: "UserCog",
      keywords: ["vai trò", "leader", "phối hợp", "điều phối", "orchestration", "kmq"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "main", params: { tab: "orchestration", at: String(Date.now()) } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-architecture",
      title: "KMQ: Xây dựng kiến trúc",
      icon: "Workflow",
      keywords: ["kiến trúc", "thử nghiệm", "workflow", "architecture", "pipeline", "quy trình", "kmq"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "main", params: { tab: "architecture", at: String(Date.now()) } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-accounts",
      title: "KMQ: Tài khoản",
      icon: "User",
      keywords: ["account", "tài khoản", "limit", "usage", "kmq"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "main", params: { tab: "accounts", at: String(Date.now()) } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-kmq-mcp-panel",
      title: "KMQ: tuỳ chỉnh workspace này",
      icon: "Plug",
      keywords: ["mcp", "kmq"],
      context: "workspace",
      onSelect({ openPanel }) {
        openPanel("kmq-mcp");
      },
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
