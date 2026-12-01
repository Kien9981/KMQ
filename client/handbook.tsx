// Tab Sổ tay: các nhóm việc (một dòng tóm tắt + trang chi tiết), đề xuất chờ duyệt, xem trước đoạn chat mới thấy.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  hbDeleteRpc,
  hbDraftClearRpc,
  hbDraftRpc,
  hbMoveRpc,
  hbOverviewRpc,
  hbResolveRpc,
  hbSaveRpc,
  WAY_ID,
  type AutoKind,
  type Group,
  type HandbookOverview,
  type Target,
} from "../shared/handbook";
import { useStyles, ZONE, tint, type Styles } from "./styles";
import { IconButton, Pill, Section, ZoneButton } from "./ui";

export const HANDBOOK_KEY = ["kmq", "handbook"];
const color = ZONE.handbook;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const SUMMARY_MAX = 220;

const AUTO: Record<AutoKind, string> = { none: "Không", mcp: "Danh sách MCP", blender: "Addon Blender" };
const TARGET: Record<Target, string> = { all: "Claude + Codex", claude: "Chỉ Claude", codex: "Chỉ Codex" };

export function useHandbook() {
  const overview = useRpc(hbOverviewRpc);
  return useQuery({
    queryKey: HANDBOOK_KEY,
    queryFn: () => overview({}),
    // Đang có AI soạn nháp thì hỏi lại đều đặn để thấy bản nháp khi xong.
    refetchInterval: (q) => (q.state.data?.drafts.some((x) => x.state === "running") ? 5000 : false),
  });
}

const sameOrInside = (cwd: string, root: string) => {
  const a = cwd.toLowerCase().replace(/[\\/]+$/, "");
  const b = root.toLowerCase().replace(/[\\/]+$/, "");
  return a === b || a.startsWith(b + "/") || a.startsWith(b + "\\");
};

/** Các nhóm đang bật áp dụng cho một project. */
export function groupsFor(d: HandbookOverview | undefined, path: string): Group[] {
  return (d?.groups ?? []).filter((g) => g.on && g.summary.trim() && (g.projects.length === 0 || g.projects.some((p) => sameOrInside(path, p))));
}

function Chips<T extends string>({ items, value, onChange, s }: { items: Record<T, string>; value: T; onChange(v: T): void; s: Styles }) {
  return (
    <View style={s.wrap}>
      {(Object.keys(items) as T[]).map((k) => {
        const on = k === value;
        return (
          <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: on }} style={[s.chip, on ? { backgroundColor: color, borderColor: color } : null]} onPress={() => onChange(k)}>
            <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{items[k]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const blank = (): Group => ({ id: "", icon: "📌", name: "", summary: "", detail: "", auto: "none", projects: [], target: "all", on: true });

function Editor({ start, d, onDone, s }: { start: Group; d: HandbookOverview; onDone(): void; s: Styles }) {
  const toast = useToast();
  const qc = useQueryClient();
  const saveRpc = useRpc(hbSaveRpc);
  const draftRpc = useRpc(hbDraftRpc);
  const clearRpc = useRpc(hbDraftClearRpc);
  const [g, setG] = useState<Group>(start);
  const set = (p: Partial<Group>) => setG((x) => ({ ...x, ...p }));
  const save = useMutation({
    mutationFn: async () => {
      const o = await saveRpc({ group: { ...g, id: g.id || undefined } });
      return used && g.id ? clearRpc({ id: g.id }) : o;
    },
    onSuccess: (o) => {
      qc.setQueryData(HANDBOOK_KEY, o);
      toast.show(`Đã lưu ${g.name}`);
      onDone();
    },
    onError: (e) => toast.show(errText(e)),
  });
  const draft = g.id ? d.drafts.find((x) => x.group === g.id) : undefined;
  // Đã chép bản nháp vào ô: ẩn hộp, chỉ xoá bản nháp khi bấm Lưu (Huỷ thì bản nháp vẫn còn).
  const [used, setUsed] = useState(false);
  const ask = useMutation({
    mutationFn: () => draftRpc({ id: g.id, name: g.name, summary: g.summary, detail: g.detail, auto: g.auto }),
    onSuccess: (o) => qc.setQueryData(HANDBOOK_KEY, o),
    onError: (e) => toast.show(errText(e)),
  });
  const clear = useMutation({ mutationFn: () => clearRpc({ id: g.id }), onSuccess: (o) => qc.setQueryData(HANDBOOK_KEY, o), onError: (e) => toast.show(errText(e)) });
  const way = g.id === WAY_ID;
  const long = g.summary.length > SUMMARY_MAX;
  const input = [s.input, { flex: 0 }];
  return (
    <View style={{ gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: tint(color, 0.5), backgroundColor: s.c.surface1 }}>
      <View style={s.row}>
        <TextInput style={[...input, { width: 52, textAlign: "center" }]} value={g.icon} onChangeText={(icon) => set({ icon })} accessibilityLabel="Biểu tượng" />
        <TextInput
          style={[s.input]}
          value={g.name}
          editable={!way}
          onChangeText={(name) => set({ name })}
          placeholder="Tên nhóm việc, vd Làm model 3D"
          placeholderTextColor={s.c.foregroundMuted}
        />
      </View>
      <Text style={s.strong}>
        Dòng tóm tắt <Text style={s.muted}>· mọi chat đều đọc. Ghi luật bắt buộc ngắn gọn: dùng gì, khi nào.</Text>
      </Text>
      <TextInput
        style={[...input, { minHeight: 56, textAlignVertical: "top" }]}
        multiline
        value={g.summary}
        onChangeText={(summary) => set({ summary })}
        placeholder="vd LUÔN dùng MCP chrome_and_tripo (cổng 9225) khi lên web."
        placeholderTextColor={s.c.foregroundMuted}
      />
      <Text style={long ? { color: s.c.statusWarning, fontSize: 12 } : s.muted}>
        {g.summary.length}/{SUMMARY_MAX} ký tự{long ? " — dài quá, chuyển bớt xuống chi tiết" : ""}
      </Text>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={[s.strong, s.grow]}>
          Trang chi tiết <Text style={s.muted}>· chat chỉ đọc khi việc cần. Thêm thoải mái: cách làm, danh sách, mẹo.</Text>
        </Text>
        <IconButton
          s={s}
          icon="Sparkles"
          label="AI soạn bản nháp trang chi tiết"
          text={g.id ? "AI điền hộ" : "AI điền hộ (lưu nhóm trước)"}
          tone={color}
          disabled={!g.id || !g.name.trim() || ask.isPending || draft?.state === "running"}
          onPress={() => ask.mutate()}
        />
      </View>
      {draft && !used ? (
        <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: tint(color, 0.45), backgroundColor: tint(color, 0.08) }}>
          {draft.state === "running" ? (
            <Text style={s.text}>✨ AI đang soạn nháp từ skill, MCP và các chat gần đây của bạn (thường 2-5 phút). Có thể đóng bảng, quay lại sau.</Text>
          ) : draft.state === "error" ? (
            <Text style={s.error}>Chưa soạn được: {draft.error}</Text>
          ) : (
            <>
              <Text style={s.strong}>
                ✨ Bản nháp của AI <Text style={s.muted}>· đọc kỹ; "Dùng" chỉ thay ô chi tiết bên dưới, bấm Lưu mới ghi.</Text>
              </Text>
              <Text selectable style={[s.text, { fontFamily: "monospace", fontSize: 12, lineHeight: 18 }]}>
                {draft.text}
              </Text>
            </>
          )}
          <View style={[s.row, { justifyContent: "flex-end" }]}>
            {draft.state !== "running" ? <IconButton s={s} icon="X" label="Bỏ bản nháp" text="Bỏ" disabled={clear.isPending} onPress={() => clear.mutate()} /> : null}
            {draft.state === "done" ? (
              <IconButton
                s={s}
                icon="Check"
                label="Dùng bản nháp cho ô chi tiết"
                text="Dùng bản nháp"
                tone={color}
                disabled={clear.isPending}
                onPress={() => {
                  set({ detail: draft.text });
                  setUsed(true);
                }}
              />
            ) : null}
          </View>
        </View>
      ) : null}
      <TextInput
        style={[...input, { minHeight: 140, textAlignVertical: "top", fontFamily: "monospace", fontSize: 12 }]}
        multiline
        value={g.detail}
        onChangeText={(detail) => set({ detail })}
        placeholder={"- Mỗi dòng một điều\n- …"}
        placeholderTextColor={s.c.foregroundMuted}
      />
      <Text style={s.strong}>KMQ tự điền thêm vào chi tiết</Text>
      <Chips items={AUTO} value={g.auto} onChange={(auto) => set({ auto })} s={s} />
      {g.auto !== "none" && d.autoText[g.auto] ? (
        <Text style={[s.muted, { fontFamily: "monospace" }]} numberOfLines={6}>
          {d.autoText[g.auto]}
        </Text>
      ) : null}
      <Text style={s.strong}>Cho chat nào</Text>
      <Chips items={TARGET} value={g.target} onChange={(target) => set({ target })} s={s} />
      <Text style={s.strong}>
        Project <Text style={s.muted}>· không chọn = mọi project</Text>
      </Text>
      <View style={s.wrap}>
        {d.projects.map((p) => {
          const on = g.projects.some((x) => sameOrInside(p.path, x) && sameOrInside(x, p.path));
          return (
            <Pressable
              key={p.path}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={[s.chip, on ? { backgroundColor: color, borderColor: color } : null]}
              onPress={() => set({ projects: on ? g.projects.filter((x) => !(sameOrInside(p.path, x) && sameOrInside(x, p.path))) : [...g.projects, p.path] })}
            >
              <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{p.name}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={[s.row, { justifyContent: "flex-end" }]}>
        <Pressable accessibilityRole="button" style={s.ghost} onPress={onDone}>
          <Text style={s.chipText}>Huỷ</Text>
        </Pressable>
        <ZoneButton s={s} color={color} icon="Check" label="Lưu" disabled={save.isPending || !g.name.trim()} onPress={() => save.mutate()} />
      </View>
    </View>
  );
}

export function HandbookTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const toast = useToast();
  const qc = useQueryClient();
  const q = useHandbook();
  const saveRpc = useRpc(hbSaveRpc);
  const delRpc = useRpc(hbDeleteRpc);
  const moveRpc = useRpc(hbMoveRpc);
  const resolveRpc = useRpc(hbResolveRpc);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const done = (o: HandbookOverview) => qc.setQueryData(HANDBOOK_KEY, o);
  const onError = (e: unknown) => toast.show(errText(e));

  const toggle = useMutation({ mutationFn: (g: Group) => saveRpc({ group: { ...g, on: !g.on } }), onSuccess: done, onError });
  const del = useMutation({ mutationFn: (id: string) => delRpc({ id }), onSuccess: (o) => (done(o), setConfirm(null)), onError });
  const move = useMutation({ mutationFn: (x: { id: string; by: number }) => moveRpc(x), onSuccess: done, onError });
  const resolve = useMutation({
    mutationFn: (x: { id: string; action: "detail" | "summary" | "reject" }) => resolveRpc(x),
    onSuccess: (o, x) => {
      done(o);
      toast.show(x.action === "reject" ? "Đã bỏ đề xuất" : "Đã ghi vào sổ tay");
    },
    onError,
  });

  const d = q.data;
  const groups = d?.groups ?? [];
  const over = d ? d.preview.length > d.limit : false;

  return (
    <View style={{ gap: 16 }}>
      {d?.suggestions.length ? (
        <Section s={s} title="Chat đề xuất ghi nhớ" color={s.c.statusWarning} count={d.suggestions.length} hint="Chat gọi kmq_handbook_suggest khi bạn bảo ghi nhớ điều gì. Vào chi tiết: thêm một dòng vào trang chi tiết của nhóm (không tốn chữ cho mọi chat). Lên tóm tắt: thêm vào dòng mọi chat đều đọc — chỉ dùng cho luật ngắn, bắt buộc.">
          <View style={s.table}>
            {d.suggestions.map((sg, i) => {
              const g = groups.find((x) => x.id === sg.group);
              return (
                <View key={sg.id} style={[s.tr, i ? s.trLine : null, { alignItems: "flex-start", flexWrap: "wrap" }]}>
                  <View style={[s.grow, { gap: 3, minWidth: 200 }]}>
                    <Text style={s.text}>{sg.text}</Text>
                    <Text style={s.muted}>
                      {g ? `${g.icon} ${g.name}` : `nhóm mới "${sg.group}"`} · từ {sg.from}
                    </Text>
                  </View>
                  <View style={s.row}>
                    <IconButton s={s} icon="FileText" label="Thêm vào trang chi tiết" text="Vào chi tiết" tone={color} disabled={resolve.isPending} onPress={() => resolve.mutate({ id: sg.id, action: "detail" })} />
                    <IconButton s={s} icon="ArrowUp" label="Thêm vào dòng tóm tắt" text="Lên tóm tắt" tone={color} disabled={resolve.isPending} onPress={() => resolve.mutate({ id: sg.id, action: "summary" })} />
                    <IconButton s={s} icon="X" label="Bỏ đề xuất" text="Bỏ" disabled={resolve.isPending} onPress={() => resolve.mutate({ id: sg.id, action: "reject" })} />
                  </View>
                </View>
              );
            })}
          </View>
        </Section>
      ) : null}

      <Section
        s={s}
        title="Sổ tay"
        color={color}
        count={groups.filter((g) => g.on).length}
        hint={
          "Mục lục ngắn đưa vào đầu MỌI chat mới (Claude và Codex): dòng Cách làm việc + mỗi nhóm việc một dòng tóm tắt. " +
          "Chi tiết từng nhóm chỉ được đọc khi việc cần (tool kmq_handbook_read), nên thêm bao nhiêu vào chi tiết cũng không làm chat nặng. " +
          `Bảo chat "ghi nhớ …" là nó gửi đề xuất lên đây để bạn duyệt. Trang chi tiết lưu ở ${d?.dir ?? "~/.paseo/kmq/handbook"}/<mã>.md, sửa tay được. Áp dụng cho chat mở sau đó.`
        }
        right={
          <View style={s.row}>
            <IconButton s={s} icon="RefreshCw" label="Tải lại" onPress={() => q.refetch()} />
            <ZoneButton s={s} color={color} icon="Plus" label="Thêm nhóm" onPress={() => setEditing("__new__")} />
          </View>
        }
      >
        {q.isLoading ? <Text style={s.muted}>Đang đọc…</Text> : null}
        {q.error ? <Text style={s.error}>{errText(q.error)}</Text> : null}
        {d && editing === "__new__" ? <Editor start={blank()} d={d} onDone={() => setEditing(null)} s={s} /> : null}
        {d
          ? groups.map((g, i) =>
              editing === g.id ? (
                <Editor key={g.id} start={g} d={d} onDone={() => setEditing(null)} s={s} />
              ) : (
                <View key={g.id} style={[s.card, { opacity: g.on ? 1 : 0.55, borderLeftWidth: 3, borderLeftColor: g.id === WAY_ID ? color : tint(color, 0.35) }]}>
                  <View style={[s.row, { flexWrap: "wrap" }]}>
                    <Text style={s.strong}>
                      {g.icon} {g.name}
                    </Text>
                    <Pill s={s} text={g.id} color={s.c.foregroundMuted} />
                    {g.auto !== "none" ? <Pill s={s} text={`tự điền: ${AUTO[g.auto]}`} color={color} /> : null}
                    {g.target !== "all" ? <Pill s={s} text={TARGET[g.target]} color={color} /> : null}
                    {g.projects.length ? <Pill s={s} text={g.projects.map((p) => d.projects.find((x) => sameOrInside(x.path, p) && sameOrInside(p, x.path))?.name ?? p.split(/[\\/]/).pop()).join(", ")} color={ZONE.project} /> : null}
                    {d.missing[g.id]?.length ? <Pill s={s} text={`⚠ máy này chưa có ${d.missing[g.id].join(", ")}`} color={s.c.statusWarning} /> : null}
                    {d.drafts.some((x) => x.group === g.id && x.state === "running") ? <Pill s={s} text="✨ AI đang soạn" color={color} /> : null}
                    {d.drafts.some((x) => x.group === g.id && x.state === "done") ? <Pill s={s} text="✨ có bản nháp" color={s.c.statusWarning} /> : null}
                    {g.detail.trim() ? <Pill s={s} text={`chi tiết ${g.detail.trim().split("\n").length} dòng`} color={s.c.foregroundMuted} /> : null}
                    <View style={s.grow} />
                    {g.id !== WAY_ID ? (
                      <>
                        <IconButton s={s} icon="ChevronUp" label="Lên" disabled={i <= 1} onPress={() => move.mutate({ id: g.id, by: -1 })} />
                        <IconButton s={s} icon="ChevronDown" label="Xuống" disabled={i >= groups.length - 1} onPress={() => move.mutate({ id: g.id, by: 1 })} />
                      </>
                    ) : null}
                    <IconButton s={s} icon={g.on ? "Eye" : "EyeOff"} label={g.on ? "Tắt nhóm" : "Bật nhóm"} text={g.on ? "Bật" : "Tắt"} tone={g.on ? color : "default"} onPress={() => toggle.mutate(g)} />
                    <IconButton s={s} icon="Pencil" label={`Sửa ${g.name}`} onPress={() => setEditing(g.id)} />
                    {g.id !== WAY_ID ? (
                      confirm === g.id ? (
                        <>
                          <IconButton s={s} icon="X" label="Huỷ" onPress={() => setConfirm(null)} />
                          <IconButton s={s} icon="Trash2" tone="danger" label={`Xác nhận xoá ${g.name}`} text="Xoá" onPress={() => del.mutate(g.id)} />
                        </>
                      ) : (
                        <IconButton s={s} icon="Trash2" label={`Xoá ${g.name}`} onPress={() => setConfirm(g.id)} />
                      )
                    ) : null}
                  </View>
                  <Text style={g.summary.trim() ? s.text : s.muted}>{g.summary.trim() || (g.id === WAY_ID ? "Chưa có. Bấm sửa để viết cách bạn muốn mọi chat làm việc." : "Chưa có tóm tắt (nhóm không vào chat).")}</Text>
                </View>
              ),
            )
          : null}
      </Section>

      {d ? (
        <Section
          s={s}
          title="Chat mới sẽ thấy"
          color={over ? s.c.statusWarning : ZONE.project}
          count={`${d.preview.length}/${d.limit} ký tự`}
          hint="Đoạn KMQ chèn vào đầu một chat Claude mới (nhóm gắn riêng project nào chỉ hiện trong project đó). Nên giữ dưới ngưỡng: dòng tóm tắt càng ngắn, chat càng tập trung."
          right={<IconButton s={s} icon={showPreview ? "ChevronUp" : "ChevronDown"} label="Xem" text={showPreview ? "Ẩn" : "Xem"} onPress={() => setShowPreview(!showPreview)} />}
        >
          {over ? <Text style={{ color: s.c.statusWarning, fontSize: 12 }}>Dài hơn ngưỡng: chuyển bớt nội dung từ dòng tóm tắt xuống trang chi tiết.</Text> : null}
          {showPreview ? (
            <Text selectable style={[s.muted, { fontFamily: "monospace", lineHeight: 18, padding: 10, borderRadius: 8, backgroundColor: s.c.surface1 }]}>
              {d.preview || "(trống)"}
            </Text>
          ) : null}
        </Section>
      ) : null}
    </View>
  );
}
