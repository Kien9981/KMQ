import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { archCellText, ArchPicker, useArchitecture, useSetProjectArch } from "./architecture";
import { labCellText, LabPicker, useLab, useSetProjectLabs } from "./lab";
import { folderCellText, TagChips, useFolders, useSetProjectTags } from "./folders";
import { orchCellText, StylePicker, useOrchestration, useSetProjectStyle } from "./orchestration";
import { useStyles, ZONE, tint, type Styles } from "./styles";
import { Section } from "./ui";

/** Rows shown before the project list starts to scroll. */
const VISIBLE = 10;

/** One cell: a small zone-colored label over the value, muted when it just follows the default. */
function Cell({ label, value, color, own, s }: { label: string; value: string; color: string; own: boolean; s: Styles }) {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text style={{ color: tint(color, 0.8), fontSize: 10, fontWeight: "700", letterSpacing: 0.4 }}>{label}</Text>
      <Text style={{ color: own ? color : s.c.foregroundMuted, fontSize: 13, fontWeight: own ? "600" : "400" }} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

/**
 * Every project with its settings side by side (Đính kèm, Kiến trúc, Vai trò), so one place sets a project up.
 * Tap a row to change it.
 */
export function ProjectsTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const folders = useFolders();
  const setTags = useSetProjectTags();
  const orch = useOrchestration();
  const setStyle = useSetProjectStyle();
  const arch = useArchitecture();
  const setArch = useSetProjectArch();
  const lab = useLab();
  const setLabs = useSetProjectLabs();
  const [open, setOpen] = useState<string | null>(null);
  // Height of one closed row, measured, so the list shows 10 rows and scrolls past that.
  const [rowH, setRowH] = useState(0);

  const f = folders.data;
  const o = orch.data;
  const ar = arch.data;
  if (!f || !o || !ar) return <Text style={s.muted}>Đang tải…</Text>;
  const pickOf = (path: string) => o.projects.find((p) => p.path === path)?.pick ?? "default";
  const archOf = (path: string) => ar.projects.find((p) => p.path === path)?.arch ?? null;
  // KMQ's own work folders (e.g. the "Cài MCP" chat's mcp-setup) aren't the user's projects.
  const projects = f.projects.filter((p) => !/[\\/]\.paseo[\\/]kmq([\\/]|$)/i.test(p.path));
  const own = projects.filter((p) => p.tags.length > 0 || pickOf(p.path) !== "default" || archOf(p.path) !== null).length;
  const color = ZONE.project;

  return (
    <Section
      title="Project"
      color={color}
      count={projects.length}
      hint="Mỗi project chọn thẻ đính kèm (agent mới thấy các thư mục trong thẻ), thử nghiệm (chạy thử trong project, kết quả vào thư mục output) và kiến trúc (agent mới đi theo quy trình đó khi làm asset) và vai trò (để trống thì dùng mặc định ở tab Vai trò). Bấm vào project để đổi."
      right={own ? <Text style={s.muted}>{own} project chỉnh riêng</Text> : null}
      s={s}
    >
      {projects.length === 0 ? <Text style={s.muted}>Chưa có project nào trong Paseo.</Text> : null}
      <ScrollView
        style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, maxHeight: rowH ? rowH * VISIBLE + VISIBLE : undefined }}
        nestedScrollEnabled
        showsVerticalScrollIndicator
      >
        {projects.map((p, i) => {
          const isOpen = open === p.path;
          const pick = pickOf(p.path);
          const archId = archOf(p.path);
          return (
            <View
              key={p.path}
              style={{
                borderTopWidth: i ? 1 : 0,
                borderColor: s.c.border,
                backgroundColor: isOpen ? tint(color, 0.12) : i % 2 ? s.c.surface1 : "transparent",
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: isOpen }}
                onLayout={i === 0 && !rowH ? (e) => setRowH(e.nativeEvent.layout.height) : undefined}
                style={[s.row, { paddingVertical: 10, paddingHorizontal: 12, gap: 12 }]}
                onPress={() => setOpen(isOpen ? null : p.path)}
              >
                <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} size={14} color={s.c.foregroundMuted} />
                <Text style={[s.strong, { flex: compact ? 1 : 1.2, minWidth: 0 }]} numberOfLines={1}>
                  {p.name}
                </Text>
                <Cell label="ĐÍNH KÈM" value={folderCellText(p.tags, f.tags)} color={ZONE.folders} own={p.tags.length > 0} s={s} />
                <Cell
                  label="THỬ NGHIỆM & KIẾN TRÚC"
                  value={[labCellText(p.path, lab.data), archId !== null ? archCellText(archId, ar) : ""].filter(Boolean).join(" · ") || "—"}
                  color={ZONE.architecture}
                  own={archId !== null || !!labCellText(p.path, lab.data)}
                  s={s}
                />
                <Cell label="VAI TRÒ" value={orchCellText(pick, o)} color={ZONE.orchestration} own={pick !== "default"} s={s} />
              </Pressable>
              {isOpen ? (
                <View style={{ gap: 12, paddingHorizontal: 12, paddingBottom: 12, paddingLeft: 38 }}>
                  <Text style={s.muted} numberOfLines={1}>
                    {p.path}
                  </Text>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: ZONE.folders, fontSize: 12, fontWeight: "700" }}>Đính kèm</Text>
                    <TagChips tags={f.tags} value={p.tags} onChange={(next) => setTags.mutate({ projectRoot: p.path, tags: next })} s={s} />
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: ZONE.architecture, fontSize: 12, fontWeight: "700" }}>
                      Thử nghiệm <Text style={[s.muted, { fontWeight: "400" }]}>· chat chạy thử làm trong project này, kết quả vào thư mục output</Text>
                    </Text>
                    {lab.data ? <LabPicker d={lab.data} path={p.path} onChange={(ids) => setLabs.mutate({ projectRoot: p.path, labIds: ids })} s={s} /> : <Text style={s.muted}>Đang tải…</Text>}
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: ZONE.architecture, fontSize: 12, fontWeight: "700" }}>Kiến trúc</Text>
                    <ArchPicker d={ar} value={archId} onChange={(next) => setArch.mutate({ projectRoot: p.path, archId: next })} s={s} />
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: ZONE.orchestration, fontSize: 12, fontWeight: "700" }}>Vai trò</Text>
                    <StylePicker d={o} value={pick} onChange={(next) => setStyle.mutate({ projectRoot: p.path, pick: next })} s={s} />
                  </View>
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
    </Section>
  );
}
