import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  folderPickRpc,
  folderProjectSetRpc,
  folderTagDeleteRpc,
  folderTagSaveRpc,
  foldersOverviewRpc,
  type FoldersOverview,
} from "../shared/folders";
import { useStyles, ZONE, type Styles } from "./styles";
import { IconButton, Section, ZoneButton } from "./ui";

export const FOLDERS_KEY = ["kmq", "folders"];
const ICONS = ["🧠", "📚", "📁", "🎨", "🧊", "🎮", "🔊", "🎬", "📝", "⚙️", "🌐", "🗂️"];

type Tag = FoldersOverview["tags"][number];
type Draft = { id?: string; name: string; icon: string; folders: { path: string; rule: string }[] };

export function useFolders() {
  const overview = useRpc(foldersOverviewRpc);
  return useQuery({ queryKey: FOLDERS_KEY, queryFn: () => overview({}) });
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

/** Text for a project's folder cell: the icons and names of its tags. */
export function folderCellText(ids: string[], tags: Tag[]): string {
  const worn = ids.map((id) => tags.find((t) => t.id === id)).filter((t): t is Tag => !!t);
  if (worn.length === 0) return "—";
  if (worn.length <= 2) return worn.map((t) => `${t.icon} ${t.name}`).join(", ");
  return worn.map((t) => t.icon).join(" ") + ` · ${worn.length} thẻ`;
}

/** One chip per tag; tap to put it on or take it off the project. */
export function TagChips({ tags, value, onChange, s }: { tags: Tag[]; value: string[]; onChange(next: string[]): void; s: Styles }) {
  if (tags.length === 0) return <Text style={s.muted}>Chưa có thẻ nào. Tạo thẻ ở tab Đính kèm.</Text>;
  return (
    <View style={s.wrap}>
      {tags.map((t) => {
        const on = value.includes(t.id);
        return (
          <Pressable
            key={t.id}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={[s.chip, on ? { backgroundColor: ZONE.folders, borderColor: ZONE.folders } : null]}
            onPress={() => onChange(on ? value.filter((v) => v !== t.id) : [...value, t.id])}
          >
            <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>
              {t.icon} {t.name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Save a project's tags from anywhere (table row or workspace panel). */
export function useSetProjectTags() {
  const qc = useQueryClient();
  const set = useRpc(folderProjectSetRpc);
  return useMutation({
    mutationFn: (input: { projectRoot: string; tags: string[] }) => set(input),
    onSuccess: (d) => qc.setQueryData(FOLDERS_KEY, d),
  });
}

function TagEditor({
  draft,
  setDraft,
  projects,
  theme,
  s,
}: {
  draft: Draft;
  setDraft(d: Draft): void;
  projects: FoldersOverview["projects"];
  theme: PluginTheme;
  s: Styles;
}) {
  const ph = theme.colors.foregroundMuted;
  const pick = useRpc(folderPickRpc);
  const toast = useToast();
  const setFolder = (i: number, patch: Partial<Draft["folders"][number]>) =>
    setDraft({ ...draft, folders: draft.folders.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const picks = projects.filter((p) => !draft.folders.some((f) => f.path.toLowerCase() === p.path.toLowerCase()));
  return (
    <View style={{ gap: 10 }}>
      <View style={s.row}>
        <TextInput
          style={s.input}
          value={draft.name}
          onChangeText={(name) => setDraft({ ...draft, name })}
          placeholder="Tên thẻ, vd 3D_brain"
          placeholderTextColor={ph}
          accessibilityLabel="Tên thẻ"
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

      <Text style={s.heading}>THƯ MỤC TRONG THẺ</Text>
      {draft.folders.map((f, i) => (
        <View key={i} style={[s.card, { gap: 6 }]}>
          <View style={s.row}>
            <TextInput
              style={s.input}
              value={f.path}
              onChangeText={(path) => setFolder(i, { path })}
              placeholder={"Đường dẫn, vd E:\\AI_nghiencuu\\Obsidian_3Dbrain"}
              placeholderTextColor={ph}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Đường dẫn thư mục"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Chọn thư mục trên máy"
              style={s.ghost}
              onPress={async () => {
                try {
                  const r = await pick({ start: f.path.trim() || undefined });
                  if (r.path) setFolder(i, { path: r.path });
                } catch (e) {
                  toast.show(errText(e), { variant: "error" });
                }
              }}
            >
              <Text style={{ fontSize: 15 }}>📂</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Bỏ thư mục này"
              style={s.ghost}
              onPress={() => setDraft({ ...draft, folders: draft.folders.filter((_, j) => j !== i) })}
            >
              <Text style={s.dangerText}>Bỏ</Text>
            </Pressable>
          </View>
          <TextInput
            style={[s.input, { minHeight: 54, textAlignVertical: "top" }]}
            value={f.rule}
            onChangeText={(rule) => setFolder(i, { rule })}
            multiline
            placeholder="Rule cho agent, vd: chỉ đọc để lấy kiến thức, không tạo hay sửa file khi chưa được yêu cầu"
            placeholderTextColor={ph}
            accessibilityLabel="Rule cho thư mục này"
          />
        </View>
      ))}
      <View style={s.wrap}>
        <Pressable
          accessibilityRole="button"
          style={s.ghost}
          onPress={() => setDraft({ ...draft, folders: [...draft.folders, { path: "", rule: "" }] })}
        >
          <Text style={s.chipText}>+ Thêm thư mục</Text>
        </Pressable>
      </View>
      {picks.length > 0 ? (
        <>
          <Text style={s.muted}>Thêm nhanh một project khác:</Text>
          <View style={s.wrap}>
            {picks.map((p) => (
              <Pressable
                key={p.path}
                accessibilityRole="button"
                accessibilityLabel={`Thêm ${p.path}`}
                style={s.chip}
                onPress={() =>
                  setDraft({
                    ...draft,
                    name: draft.name || p.name,
                    folders: [...draft.folders.filter((f) => f.path.trim()), { path: p.path, rule: "" }],
                  })
                }
              >
                <Text style={s.chipText}>{p.name}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

function TagCard({ t, usedBy, onEdit, onDelete, s }: { t: Tag; usedBy: string[]; onEdit(): void; onDelete(): void; s: Styles }) {
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={{ fontSize: 18 }}>{t.icon}</Text>
        <Text style={[s.strong, s.grow]} numberOfLines={1}>
          {t.name}
        </Text>
        <Text style={usedBy.length ? { color: ZONE.folders, fontSize: 12, fontWeight: "600" } : s.muted}>
          {usedBy.length ? `${usedBy.length} project` : "chưa gắn"}
        </Text>
        <IconButton icon="Pencil" label={`Sửa thẻ ${t.name}`} onPress={onEdit} s={s} />
        <IconButton icon="Trash2" label={`Xoá thẻ ${t.name}`} tone="danger" onPress={onDelete} s={s} />
      </View>
      {t.folders.map((f) => (
        <View key={f.path} style={{ paddingLeft: 26 }}>
          <Text style={t.missing.includes(f.path) ? s.error : s.text} numberOfLines={1}>
            📂 {baseName(f.path)}
            {t.missing.includes(f.path) ? " · không tìm thấy" : ""}
            {f.rule ? <Text style={s.muted}> · {f.rule}</Text> : null}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The global Đính kèm tab: create, edit and delete folder tags. */
export function FoldersTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const data = useFolders();
  const save = useRpc(folderTagSaveRpc);
  const del = useRpc(folderTagDeleteRpc);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Tag | null>(null);

  const saving = useMutation({
    mutationFn: (d: Draft) => save({ tag: d }),
    onSuccess: (d, input) => {
      qc.setQueryData(FOLDERS_KEY, d);
      setDraft(null);
      setError(null);
      toast.show(`Đã lưu thẻ ${input.icon} ${input.name}. Áp dụng cho agent mở sau đó.`, { variant: "success" });
    },
    onError: (e) => setError(errText(e)),
  });
  const removing = useMutation({
    mutationFn: (id: string) => del({ id }),
    onSuccess: (d) => {
      qc.setQueryData(FOLDERS_KEY, d);
      setDeleting(null);
    },
    onError: (e) => {
      setDeleting(null);
      toast.show(errText(e), { variant: "error" });
    },
  });

  const d = data.data;
  if (!d) return <Text style={s.muted}>{data.error ? errText(data.error) : "Đang tải…"}</Text>;
  const usedBy = (id: string) => d.projects.filter((p) => p.tags.includes(id)).map((p) => p.name);
  const open = (next: Draft) => {
    setError(null);
    setDraft(next);
  };

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="Thẻ đính kèm"
        color={ZONE.folders}
        count={d.tags.length}
        hint="Mỗi thẻ là một hoặc nhiều thư mục kèm rule. Gắn thẻ vào project ở khung Theo project phía trên; agent mới của project sẽ thấy các thư mục đó và làm theo rule."
        right={<ZoneButton label="Thẻ mới" icon="Plus" color={ZONE.folders} onPress={() => open({ name: "", icon: "📁", folders: [{ path: "", rule: "" }] })} s={s} />}
        s={s}
      >
        {d.tags.length === 0 ? <Text style={s.muted}>Chưa có thẻ nào.</Text> : null}
        {d.tags.map((t) => (
          <TagCard
            key={t.id}
            t={t}
            usedBy={usedBy(t.id)}
            onEdit={() => open({ id: t.id, name: t.name, icon: t.icon, folders: t.folders.map((f) => ({ ...f })) })}
            onDelete={() => setDeleting(t)}
            s={s}
          />
        ))}
      </Section>

      <Modal title={draft?.id ? "Sửa thẻ" : "Thẻ mới"} open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <Modal.Content>
          {draft ? (
            <View style={{ gap: 12 }}>
              <TagEditor draft={draft} setDraft={setDraft} projects={d.projects} theme={theme} s={s} />
              {error ? <Text style={s.error}>{error}</Text> : null}
              <View style={[s.row, { justifyContent: "flex-end" }]}>
                <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setDraft(null)}>
                  <Text style={s.chipText}>Huỷ</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.button} disabled={saving.isPending} onPress={() => saving.mutate(draft)}>
                  <Text style={s.buttonText}>{saving.isPending ? "Đang lưu…" : "Lưu thẻ"}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>

      <Modal title={`Xoá thẻ ${deleting?.icon ?? ""} ${deleting?.name ?? ""}?`} open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <Modal.Content>
          {deleting ? (
            <View style={{ gap: 10 }}>
              <Text style={s.text}>
                {usedBy(deleting.id).length
                  ? `Thẻ sẽ được gỡ khỏi: ${usedBy(deleting.id).join(", ")}.`
                  : "Thẻ này chưa gắn project nào."}
              </Text>
              <Text style={s.muted}>Chỉ xoá thẻ trong KMQ. Thư mục trên đĩa giữ nguyên.</Text>
              <View style={[s.row, { justifyContent: "flex-end" }]}>
                <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setDeleting(null)}>
                  <Text style={s.chipText}>Huỷ</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.danger} disabled={removing.isPending} onPress={() => removing.mutate(deleting.id)}>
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
