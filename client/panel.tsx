import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useWorkspace } from "@getpaseo/plugin/client";
import { ScrollView, Text } from "react-native";
import { ArchPicker, useArchitecture, useSetProjectArch } from "./architecture";
import { TagChips, useFolders, useSetProjectTags } from "./folders";
import { StylePicker, useOrchestration, useSetProjectStyle } from "./orchestration";
import { LostMcpList, useStatus } from "./status";
import { useStyles } from "./styles";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Workspace panel: this project's folder tags, orchestration style, and MCP trouble. */
export function KmqPanel({ theme, workspaceId }: PluginWorkspacePanelProps) {
  const s = useStyles(theme, true);
  const projectRoot = useWorkspace(workspaceId, (w) => w.projectRootPath);
  const projectName = useWorkspace(workspaceId, (w) => w.projectDisplayName);
  const status = useStatus();
  const folders = useFolders();
  const setTags = useSetProjectTags();
  const orch = useOrchestration();
  const setStyle = useSetProjectStyle();
  const arch = useArchitecture();
  const setArch = useSetProjectArch();
  if (!projectRoot) return <Text style={[s.muted, { padding: 12 }]}>Mở một project để tuỳ chỉnh.</Text>;
  const myTags = folders.data?.projects.find((p) => same(p.path, projectRoot))?.tags ?? [];
  const myPick = orch.data?.projects.find((p) => same(p.path, projectRoot))?.pick ?? "default";
  const myArch = arch.data?.projects.find((p) => same(p.path, projectRoot))?.arch ?? null;
  const name = String(projectName ?? "");
  const down = status.data?.mcpDown ?? [];
  const lost = status.data?.mcpLost ?? [];

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.body}>
      <Text style={s.title}>{name}</Text>
      <Text style={s.heading}>ĐÍNH KÈM</Text>
      {folders.data ? (
        <TagChips tags={folders.data.tags} value={myTags} onChange={(tags) => setTags.mutate({ projectRoot, tags })} s={s} />
      ) : (
        <Text style={s.muted}>Đang tải…</Text>
      )}
      <Text style={s.heading}>KIẾN TRÚC</Text>
      {arch.data ? (
        <ArchPicker d={arch.data} value={myArch} onChange={(archId) => setArch.mutate({ projectRoot, archId })} s={s} />
      ) : (
        <Text style={s.muted}>Đang tải…</Text>
      )}
      <Text style={s.heading}>VAI TRÒ</Text>
      {orch.data ? (
        <StylePicker d={orch.data} value={myPick} onChange={(pick) => setStyle.mutate({ projectRoot, pick })} s={s} />
      ) : (
        <Text style={s.muted}>Đang tải…</Text>
      )}
      <Text style={s.muted}>Đính kèm, kiến trúc và vai trò áp dụng cho agent mở sau đó.</Text>
      <Text style={s.heading}>MCP</Text>
      {status.data ? (
        down.length ? (
          <Text style={s.error}>● Không chạy: {down.join(", ")}</Text>
        ) : lost.length ? null : (
          <Text style={s.muted}>Mọi MCP server đều chạy.</Text>
        )
      ) : null}
      {lost.length ? <Text style={s.muted}>Chat mở lúc MCP chưa kịp khởi động nên không có công cụ của nó:</Text> : null}
      <LostMcpList s={s} />
    </ScrollView>
  );
}
