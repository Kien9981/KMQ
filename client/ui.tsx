// Building blocks every KMQ tab shares, so the zones look the same everywhere.
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { tint, type Styles } from "./styles";

/**
 * A titled block in one zone color. Explanations sit behind the "?" so the page stays quiet;
 * actions go on the right of the title.
 */
export function Section({
  title,
  color,
  count,
  hint,
  right,
  children,
  s,
}: {
  title: string;
  color: string;
  count?: number | string;
  hint?: string;
  right?: ReactNode;
  children?: ReactNode;
  s: Styles;
}) {
  const [help, setHelp] = useState(false);
  return (
    <View style={{ gap: 10, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: tint(color, 0.35), backgroundColor: tint(color, 0.05) }}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <View style={{ width: 4, height: 18, borderRadius: 2, backgroundColor: color }} />
        <Text style={{ color: s.c.foreground, fontSize: 15, fontWeight: "700" }}>{title}</Text>
        {count != null ? (
          <View style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 10, backgroundColor: tint(color, 0.18) }}>
            <Text style={{ color, fontSize: 12, fontWeight: "700" }}>{count}</Text>
          </View>
        ) : null}
        {hint ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={help ? "Ẩn giải thích" : "Giải thích"}
            onPress={() => setHelp(!help)}
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              borderColor: help ? color : s.c.border,
              backgroundColor: help ? tint(color, 0.15) : "transparent",
            }}
          >
            <Text style={{ color: help ? color : s.c.foregroundMuted, fontSize: 11, fontWeight: "700" }}>?</Text>
          </Pressable>
        ) : null}
        <View style={s.grow} />
        {right}
      </View>
      {help && hint ? <Text style={[s.muted, { lineHeight: 18 }]}>{hint}</Text> : null}
      {children}
    </View>
  );
}

/** Main action of a zone, filled with the zone color. */
export function ZoneButton({ label, icon, color, onPress, disabled, s }: { label: string; icon?: string; color: string; onPress(): void; disabled?: boolean; s: Styles }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[s.iconBtn, { backgroundColor: color, paddingHorizontal: 12, opacity: disabled ? 0.5 : 1 }]}
    >
      {icon ? <Icon name={icon} size={14} color="#fff" /> : null}
      <Text style={{ color: "#fff", fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** Small icon action; text is optional, the label always reaches screen readers. */
export function IconButton({
  icon,
  label,
  text,
  tone = "default",
  onPress,
  disabled,
  s,
}: {
  icon: string;
  label: string;
  text?: string;
  tone?: "default" | "danger" | string;
  onPress(): void;
  disabled?: boolean;
  s: Styles;
}) {
  const color = tone === "danger" ? s.c.statusDanger : tone === "default" ? s.c.foregroundMuted : tone;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[s.iconBtn, { opacity: disabled ? 0.4 : 1 }]}>
      <Icon name={icon} size={15} color={color} />
      {text ? <Text style={{ color, fontSize: 12 }}>{text}</Text> : null}
    </Pressable>
  );
}

/** A small pill in a given color: status, counts, labels. */
export function Pill({ text, color, s }: { text: string; color: string; s: Styles }) {
  return (
    <View style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 10, backgroundColor: tint(color, 0.15) }}>
      <Text style={{ color, fontSize: 11, fontWeight: "600" }} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** Cancel + confirm row at the bottom of a modal. */
export function ModalActions({
  onCancel,
  confirm,
  onConfirm,
  busy,
  disabled,
  danger,
  s,
}: {
  onCancel(): void;
  confirm: string;
  onConfirm(): void;
  busy?: boolean;
  disabled?: boolean;
  danger?: boolean;
  s: Styles;
}) {
  return (
    <View style={[s.row, { justifyContent: "flex-end" }]}>
      <Pressable accessibilityRole="button" style={s.ghost} onPress={onCancel}>
        <Text style={s.chipText}>Huỷ</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={[danger ? s.danger : s.button, disabled || busy ? { opacity: 0.5 } : null]} disabled={disabled || busy} onPress={onConfirm}>
        <Text style={s.buttonText}>{confirm}</Text>
      </Pressable>
    </View>
  );
}
