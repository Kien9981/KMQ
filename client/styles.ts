import type { PluginTheme } from "@getpaseo/plugin";
import { useMemo } from "react";

/** One color per area, so each tab reads as its own zone. */
export const ZONE = {
  accounts: "#3B82F6",
  folders: "#F59E0B",
  architecture: "#06B6D4",
  orchestration: "#8B5CF6",
  mcp: "#10B981",
  skills: "#EC4899",
  project: "#64748B",
} as const;
export type Zone = keyof typeof ZONE;

/** #rrggbb plus an alpha 0..1. */
export function tint(hex: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  return hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

export function useStyles(theme: PluginTheme, compact: boolean) {
  const c = theme.colors;
  return useMemo(
    () => ({
      c,
      screen: { flex: 1, backgroundColor: c.surface0 },
      body: { padding: compact ? 12 : 20, gap: 16 },
      title: { color: c.foreground, fontSize: compact ? 18 : 20, fontWeight: "700" as const },
      heading: { color: c.foregroundMuted, fontSize: 12, fontWeight: "600" as const, marginTop: 8 },
      text: { color: c.foreground, fontSize: 14 },
      strong: { color: c.foreground, fontSize: 14, fontWeight: "600" as const },
      muted: { color: c.foregroundMuted, fontSize: 12 },
      error: { color: c.statusDanger, fontSize: 12 },
      dangerText: { color: c.statusDanger, fontSize: 12 },
      danger: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: c.statusDanger },
      th: { color: c.foregroundMuted, fontSize: 11, fontWeight: "600" as const },
      tr: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingVertical: 8, paddingHorizontal: 10 },
      trLine: { borderTopWidth: 1, borderColor: c.border },
      table: { borderRadius: 8, borderWidth: 1, borderColor: c.border, overflow: "hidden" as const },
      grow: { flex: 1 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      wrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, alignItems: "center" as const },
      card: { gap: 6, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: c.surface1 },
      tabs: { flexDirection: "row" as const, gap: 4, borderBottomWidth: 1, borderColor: c.border, paddingBottom: 6 },
      tab: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
      tabActive: { backgroundColor: c.surface2 },
      button: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: c.accent },
      buttonText: { color: c.accentForeground, fontSize: 13, fontWeight: "600" as const },
      ghost: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: c.border },
      chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1, borderColor: c.border },
      chipOn: { backgroundColor: c.accent, borderColor: c.accent },
      chipText: { color: c.foreground, fontSize: 12 },
      chipTextOn: { color: c.accentForeground, fontSize: 12 },
      badge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: c.surface2 },
      badgeText: { color: c.foregroundMuted, fontSize: 11 },
      dot: { width: 9, height: 9, borderRadius: 5 },
      input: {
        flex: 1,
        color: c.foreground,
        fontSize: 13,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface0,
      },
      iconBtn: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 8,
      },
      columns: { flexDirection: (compact ? "column" : "row") as "column" | "row", gap: 16, alignItems: "flex-start" as const },
    }),
    [theme, compact],
  );
}

export type Styles = ReturnType<typeof useStyles>;
