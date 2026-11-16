// Tab "Xây dựng kiến trúc": Thử nghiệm (tìm workflow khả thi) → Kiến trúc (thêm cổng kiểm, chạy thật).
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ArchitectureTab } from "./architecture";
import { LabTab } from "./lab";
import { useStyles, tint } from "./styles";

type Navigation = PluginScreenProps["navigation"];

const STAGES = [
  { id: "lab", label: "① Thử nghiệm workflow", color: "#A855F7", sub: "tìm cách làm khả thi" },
  { id: "arch", label: "② Kiến trúc", color: "#06B6D4", sub: "thêm cổng kiểm, chạy thật" },
] as const;

export function BuildTab({ theme, compact, navigation }: { theme: PluginTheme; compact: boolean; navigation?: Navigation }) {
  const s = useStyles(theme, compact);
  const [stage, setStage] = useState<"lab" | "arch">("lab");
  const [focus, setFocus] = useState<string | null>(null);
  return (
    <View style={{ gap: 12 }}>
      <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
        {STAGES.map((t, i) => {
          const on = stage === t.id;
          return (
            <View key={t.id} style={[s.row, { gap: 8 }]}>
              {i ? <Text style={s.muted}>→</Text> : null}
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                onPress={() => setStage(t.id)}
                style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: on ? t.color : s.c.border, backgroundColor: on ? tint(t.color, 0.14) : "transparent" }}
              >
                <Text style={{ color: on ? t.color : s.c.foreground, fontSize: 14, fontWeight: on ? "700" : "500" }}>{t.label}</Text>
                <Text style={[s.muted, { fontSize: 11 }]}>{t.sub}</Text>
              </Pressable>
            </View>
          );
        })}
      </View>
      {stage === "lab" ? (
        <LabTab
          theme={theme}
          compact={compact}
          navigation={navigation}
          onPromoted={(id) => {
            setFocus(id);
            setStage("arch");
          }}
        />
      ) : (
        <ArchitectureTab theme={theme} compact={compact} navigation={navigation} focusId={focus} />
      )}
    </View>
  );
}
