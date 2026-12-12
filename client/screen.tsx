import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, ScrollView, Text, View } from "react-native";
import { AccountsTab } from "./accounts";
import { WorkflowsTab } from "./workflows";
import { FoldersTab } from "./folders";
import { McpTab } from "./mcp";
import { HandbookTab } from "./handbook";
import { ProjectsTab } from "./projects";
import { SkillsTab } from "./skills";
import { CleanupButton } from "./cleanup";
import { LostMcpList, useStatus } from "./status";
import { useStyles, ZONE, tint } from "./styles";

const TABS = [
  { id: "handbook", label: "Sổ tay", icon: "BookOpen" },
  { id: "accounts", label: "Tài khoản", icon: "Users" },
  { id: "folders", label: "Đính kèm", icon: "Paperclip" },
  { id: "architecture", label: "Work tree", icon: "Workflow" },
  { id: "mcp", label: "MCP", icon: "Plug" },
  { id: "skills", label: "Skill", icon: "Sparkles" },
] as const;

type TabId = (typeof TABS)[number]["id"];
const isTab = (v: unknown): v is TabId => TABS.some((t) => t.id === v);

// The tab last opened, kept while the app runs and, where the platform has it, across restarts.
// A screen keeps its params when the app redraws it, so a tab asked for once (command center,
// sidebar dot) is remembered as handled and doesn't pull the user back later.
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const storage = () => (globalThis as { localStorage?: Store }).localStorage;
const mem: Record<string, string> = {};
function get(key: string): string | null {
  if (mem[key]) return mem[key];
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function put(key: string, value: string) {
  mem[key] = value;
  try {
    storage()?.setItem(key, value);
  } catch {
    // No storage here.
  }
}

function initialTab(asked: unknown, nonce: unknown): TabId {
  const askKey = `${String(asked)}|${String(nonce ?? "")}`;
  if (isTab(asked) && get("kmq.askedTab") !== askKey) {
    put("kmq.askedTab", askKey);
    put("kmq.lastTab", asked);
    return asked;
  }
  const last = get("kmq.lastTab");
  return isTab(last) ? last : "accounts";
}

export function KmqScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const s = useStyles(theme, layout.compact);
  const status = useStatus();
  const [tab, setTabState] = useState<TabId>(() => initialTab(params.tab, params.at));
  const setTab = (t: TabId) => {
    setTabState(t);
    put("kmq.lastTab", t);
  };
  // A new request while the screen is already open (command center, sidebar dot) still lands on its tab.
  useEffect(() => {
    const next = initialTab(params.tab, params.at);
    if (next !== tab) setTabState(next);
  }, [params.tab, params.at]);

  const down = status.data?.mcpDown ?? [];
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.body}>
      {down.length ? (
        <Pressable
          accessibilityRole="button"
          style={[s.row, { padding: 10, borderRadius: 10, backgroundColor: tint("#F59E0B", 0.12) }]}
          onPress={() => setTab("mcp")}
        >
          <Icon name="TriangleAlert" size={16} color={s.c.statusWarning} />
          <Text style={[s.text, s.grow]} numberOfLines={1}>
            MCP không chạy: {down.join(", ")}
          </Text>
          <Text style={{ color: s.c.statusWarning, fontSize: 12, fontWeight: "600" }}>Xem</Text>
        </Pressable>
      ) : null}
      {status.data?.mcpLost.length ? (
        <View style={[{ gap: 6, padding: 10, borderRadius: 10, backgroundColor: tint("#F59E0B", 0.12) }]}>
          <Text style={s.strong}>Chat bị mất kết nối MCP</Text>
          <Text style={s.muted}>MCP chưa kịp khởi động khi chat mở. Nối lại sẽ mở lại chat, lịch sử giữ nguyên.</Text>
          <LostMcpList s={s} />
        </View>
      ) : null}
      {/* Projects sit above the tabs: one place to set a project's Đính kèm and Work tree together. */}
      <ProjectsTab theme={theme} compact={layout.compact} />
      <View style={[s.row, { gap: 6, flexWrap: "wrap" }]}>
        {TABS.map((t) => {
          const on = tab === t.id;
          const color = ZONE[t.id];
          return (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={[
                s.row,
                {
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 9,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: on ? color : s.c.border,
                  backgroundColor: on ? tint(color, 0.14) : "transparent",
                },
              ]}
              onPress={() => setTab(t.id)}
            >
              <Icon name={t.icon} size={15} color={on ? color : s.c.foregroundMuted} />
              <Text style={{ color: on ? color : s.c.foreground, fontSize: 14, fontWeight: on ? "700" : "500" }}>{t.label}</Text>
              {t.id === "mcp" && down.length ? <View style={[s.dot, { backgroundColor: s.c.statusWarning }]} /> : null}
            </Pressable>
          );
        })}
      </View>
      {tab === "mcp" ? (
        <McpTab theme={theme} compact={layout.compact} navigation={navigation} />
      ) : tab === "accounts" ? (
        <AccountsTab theme={theme} compact={layout.compact} />
      ) : tab === "skills" ? (
        <SkillsTab theme={theme} compact={layout.compact} />
      ) : tab === "handbook" ? (
        <HandbookTab theme={theme} compact={layout.compact} />
      ) : tab === "architecture" ? (
        <WorkflowsTab theme={theme} compact={layout.compact} navigation={navigation} />
      ) : (
        <FoldersTab theme={theme} compact={layout.compact} />
      )}
      <CleanupButton s={s} />
    </ScrollView>
  );
}
