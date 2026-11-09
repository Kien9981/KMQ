import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  orchDeleteStyleRpc,
  orchOverviewRpc,
  orchSaveStyleRpc,
  orchSetDefaultRpc,
  orchSetProjectRpc,
  type OrchestrationOverview,
  type Style,
  type StyleTarget,
} from "../shared/orchestration";
import { useStyles, ZONE, type Styles } from "./styles";
import { IconButton, Pill, Section, ZoneButton } from "./ui";

export const ORCH_KEY = ["kmq", "orchestration"];
const ICONS = ["👑", "🤝", "🎨", "🧪", "🔍", "⚡", "🧠", "🛠️", "📐", "🎮"];
const TARGETS: { id: StyleTarget; label: string }[] = [
  { id: "claude", label: "Agent Claude" },
  { id: "codex", label: "Agent Codex" },
  { id: "all", label: "Mọi agent" },
];
type Draft = Omit<Style, "id"> & { id?: string };

export function useOrchestration() {
  const overview = useRpc(orchOverviewRpc);
  return useQuery({ queryKey: ORCH_KEY, queryFn: () => overview({}) });
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function label(s: Style | undefined): string {
  return s ? `${s.icon} ${s.name}` : "không dùng";
}

/** Text for a project's Điều phối cell. */
export function orchCellText(pick: string, d: OrchestrationOverview): string {
  if (pick === "none") return "Không dùng";
  if (pick === "default") return `Mặc định · ${label(d.styles.find((s) => s.id === d.defaultStyle))}`;
  return label(d.styles.find((s) => s.id === pick));
}

function Chip({ text, on, onPress, s }: { text: string; on: boolean; onPress(): void; s: Styles }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={[s.chip, on ? { backgroundColor: ZONE.orchestration, borderColor: ZONE.orchestration } : null]}
      onPress={onPress}
    >
      <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{text}</Text>
    </Pressable>
  );
}

/** Chips for one project's pick: [Mặc định] [Không dùng] then one per style. */
export function StylePicker({ d, value, onChange, s }: { d: OrchestrationOverview; value: string; onChange(pick: string): void; s: Styles }) {
  return (
    <View style={s.wrap}>
      <Chip text={`Mặc định (${label(d.styles.find((x) => x.id === d.defaultStyle))})`} on={value === "default"} onPress={() => onChange("default")} s={s} />
      <Chip text="Không dùng" on={value === "none"} onPress={() => onChange("none")} s={s} />
      <Text style={s.muted}>│</Text>
      {d.styles.map((x) => (
        <Chip key={x.id} text={`${x.icon} ${x.name}`} on={value === x.id} onPress={() => onChange(x.id)} s={s} />
      ))}
    </View>
  );
}

export function useSetProjectStyle() {
  const qc = useQueryClient();
  const set = useRpc(orchSetProjectRpc);
  return useMutation({
    mutationFn: (input: { projectRoot: string; pick: string }) => set(input),
    onSuccess: (d) => qc.setQueryData(ORCH_KEY, d),
  });
}

function StyleCard({ x, isDefault, usedBy, onEdit, onDelete, s }: { x: Style; isDefault: boolean; usedBy: string[]; onEdit(): void; onDelete(): void; s: Styles }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={{ fontSize: 18 }}>{x.icon}</Text>
        <Text style={s.strong}>{x.name}</Text>
        <Pill text={TARGETS.find((t) => t.id === x.target)?.label ?? ""} color={s.c.foregroundMuted} s={s} />
        {isDefault ? <Pill text="Mặc định" color={ZONE.orchestration} s={s} /> : null}
        <View style={s.grow} />
        <IconButton icon="Pencil" label={`Sửa ${x.name}`} onPress={onEdit} s={s} />
        <IconButton icon="Trash2" label={`Xoá ${x.name}`} tone="danger" onPress={onDelete} s={s} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={open ? "Thu gọn hướng dẫn" : "Xem cả hướng dẫn"} onPress={() => setOpen(!open)}>
        <Text style={s.muted} numberOfLines={open ? undefined : 2}>
          {x.note}
        </Text>
        <Text style={{ color: ZONE.orchestration, fontSize: 12 }}>{open ? "Thu gọn" : "Xem cả hướng dẫn"}</Text>
      </Pressable>
      {usedBy.length ? <Text style={s.muted}>Gắn riêng: {usedBy.join(", ")}</Text> : null}
    </View>
  );
}

/** The global Điều phối tab: styles, and which one every project gets by default. */
export function OrchestrationTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const data = useOrchestration();
  const save = useRpc(orchSaveStyleRpc);
  const del = useRpc(orchDeleteStyleRpc);
  const setDefault = useRpc(orchSetDefaultRpc);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Style | null>(null);

  const put = (d: OrchestrationOverview) => qc.setQueryData(ORCH_KEY, d);
  const saving = useMutation({
    mutationFn: (x: Draft) => save({ style: x }),
    onSuccess: (d, x) => {
      put(d);
      setDraft(null);
      toast.show(`Đã lưu ${x.icon} ${x.name}. Áp dụng cho agent mở sau đó.`, { variant: "success" });
    },
    onError: (e) => setError(errText(e)),
  });
  const removing = useMutation({
    mutationFn: (id: string) => del({ id }),
    onSuccess: (d) => {
      put(d);
      setDeleting(null);
    },
  });
  const settingDefault = useMutation({ mutationFn: (id: string | null) => setDefault({ id }), onSuccess: put });

  const d = data.data;
  if (!d) return <Text style={s.muted}>{data.error ? errText(data.error) : "Đang tải…"}</Text>;
  const usedBy = (id: string) => d.projects.filter((p) => p.pick === id).map((p) => p.name);
  const ph = theme.colors.foregroundMuted;

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Mặc định cho mọi project"
        color={ZONE.orchestration}
        hint="Kiểu điều phối là bản hướng dẫn KMQ thêm vào system prompt của agent mới: ai làm leader, giao việc gì cho ai, gọi thế nào. Project nào muốn khác thì chỉnh ở khung Theo project."
        s={s}
      >
        <View style={s.wrap}>
          <Chip text="Không dùng" on={d.defaultStyle === null} onPress={() => settingDefault.mutate(null)} s={s} />
          {d.styles.map((x) => (
            <Chip key={x.id} text={`${x.icon} ${x.name}`} on={d.defaultStyle === x.id} onPress={() => settingDefault.mutate(x.id)} s={s} />
          ))}
        </View>
      </Section>

      <Section
        title="Các kiểu điều phối"
        color={ZONE.orchestration}
        count={d.styles.length}
        right={
          <ZoneButton
            label="Kiểu mới"
            icon="Plus"
            color={ZONE.orchestration}
            onPress={() => {
              setError(null);
              setDraft({ name: "", icon: "🤝", target: "claude", note: "" });
            }}
            s={s}
          />
        }
        s={s}
      >
        {d.styles.map((x) => (
          <StyleCard
            key={x.id}
            x={x}
            isDefault={d.defaultStyle === x.id}
            usedBy={usedBy(x.id)}
            onEdit={() => {
              setError(null);
              setDraft({ ...x });
            }}
            onDelete={() => setDeleting(x)}
            s={s}
          />
        ))}
      </Section>

      <Modal title={draft?.id ? "Sửa kiểu điều phối" : "Kiểu điều phối mới"} open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <Modal.Content>
          {draft ? (
            <View style={{ gap: 10 }}>
              <View style={s.row}>
                <TextInput
                  style={s.input}
                  value={draft.name}
                  onChangeText={(name) => setDraft({ ...draft, name })}
                  placeholder="Tên kiểu, vd Leader + Codex vẽ"
                  placeholderTextColor={ph}
                  accessibilityLabel="Tên kiểu điều phối"
                />
              </View>
              <View style={s.wrap}>
                <Text style={s.muted}>Icon:</Text>
                {ICONS.map((icon) => (
                  <Pressable
                    key={icon}
                    accessibilityRole="button"
                    accessibilityLabel={`Icon ${icon}`}
                    style={[s.chip, draft.icon === icon ? s.chipOn : null]}
                    onPress={() => setDraft({ ...draft, icon })}
                  >
                    <Text style={{ fontSize: 15 }}>{icon}</Text>
                  </Pressable>
                ))}
              </View>
              <View style={s.wrap}>
                <Text style={s.muted}>Áp dụng cho:</Text>
                {TARGETS.map((t) => (
                  <Chip key={t.id} text={t.label} on={draft.target === t.id} onPress={() => setDraft({ ...draft, target: t.id })} s={s} />
                ))}
              </View>
              <TextInput
                style={[s.input, { minHeight: 200, textAlignVertical: "top" }]}
                value={draft.note}
                onChangeText={(note) => setDraft({ ...draft, note })}
                multiline
                placeholder="Hướng dẫn cho agent, vd: Bạn là leader. Việc vẽ ảnh, texture giao cho Codex bằng lệnh codex exec…"
                placeholderTextColor={ph}
                accessibilityLabel="Hướng dẫn cho agent"
              />
              {error ? <Text style={s.error}>{error}</Text> : null}
              <View style={[s.row, { justifyContent: "flex-end" }]}>
                <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setDraft(null)}>
                  <Text style={s.chipText}>Huỷ</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.button} disabled={saving.isPending} onPress={() => saving.mutate(draft)}>
                  <Text style={s.buttonText}>{saving.isPending ? "Đang lưu…" : "Lưu"}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>

      <Modal title={`Xoá ${deleting ? label(deleting) : ""}?`} open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <Modal.Content>
          {deleting ? (
            <View style={{ gap: 10 }}>
              <Text style={s.text}>
                {d.defaultStyle === deleting.id ? "Đây là kiểu mặc định; sau khi xoá, mặc định thành Không dùng. " : ""}
                {usedBy(deleting.id).length ? `Các project gắn riêng (${usedBy(deleting.id).join(", ")}) sẽ về Mặc định.` : ""}
              </Text>
              <View style={[s.row, { justifyContent: "flex-end" }]}>
                <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setDeleting(null)}>
                  <Text style={s.chipText}>Huỷ</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.danger} onPress={() => removing.mutate(deleting.id)}>
                  <Text style={s.buttonText}>Xoá</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </View>
  );
}
