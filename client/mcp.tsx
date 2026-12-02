import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  mcpAboutRpc,
  mcpAskOptionsRpc,
  mcpAskRpc,
  mcpCheckRpc,
  mcpExportRpc,
  mcpImportPreviewRpc,
  mcpImportRpc,
  mcpInboxRpc,
  mcpInstallRpc,
  mcpOverviewRpc,
  mcpRemoveRpc,
  mcpSetDefaultRpc,
  mcpSetSettingsRpc,
  type HealthState,
  type Selection,
  type ServerView,
} from "../shared/mcp";
import { useStyles, ZONE, tint, type Styles } from "./styles";
import { IconButton, ModalActions, Pill, Section, ZoneButton } from "./ui";

export const KEY = ["kmq", "mcp"];
const COLOR = ZONE.mcp;
type Navigation = PluginScreenProps["navigation"];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function stateColor(state: HealthState, s: Styles): string {
  switch (state) {
    case "ok":
      return s.c.statusSuccess;
    case "auth":
      return s.c.statusWarning;
    case "down":
      return s.c.statusDanger;
    case "checking":
      return s.c.accent;
    default:
      return s.c.border;
  }
}

const STATE_LABEL: Record<HealthState, string> = {
  ok: "Hoạt động",
  auth: "Cần đăng nhập",
  down: "Lỗi",
  unknown: "Chưa kiểm tra",
  checking: "Đang kiểm tra…",
  skipped: "Không kiểm tra",
};

function ago(iso: string | null): string {
  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "vừa xong";
  if (min < 60) return `${min} phút trước`;
  if (min < 48 * 60) return `${Math.round(min / 60)} giờ trước`;
  return `${Math.round(min / 1440)} ngày trước`;
}

export function useOverview() {
  const overview = useRpc(mcpOverviewRpc);
  return useQuery({
    queryKey: [...KEY, "overview"],
    queryFn: () => overview({}),
    // Poll while a check runs so the dots turn over live.
    refetchInterval: (q) => (q.state.data?.checking ? 1500 : 60_000),
  });
}

function Chip({ label, on, onPress, s, hint, disabled }: { label: string; on: boolean; onPress(): void; s: Styles; hint?: string; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on, disabled }}
      accessibilityLabel={hint ?? label}
      disabled={disabled}
      style={[s.chip, on ? { backgroundColor: COLOR, borderColor: COLOR } : null, disabled ? { opacity: 0.4 } : null]}
      onPress={onPress}
    >
      <Text style={on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{label}</Text>
    </Pressable>
  );
}

/** [Không thêm] [All] then one chip per server; tapping a server switches to a hand-picked list. */
function SelectionChips({ value, servers, onChange, s }: { value: Selection; servers: ServerView[]; onChange(next: Selection): void; s: Styles }) {
  const usable = servers.filter((v) => !v.codexOnly && !v.disabled);
  const picked = value.mode === "pick" ? new Set(value.servers) : value.mode === "all" ? new Set(usable.map((v) => v.name)) : new Set<string>();
  const toggle = (name: string) => {
    const next = new Set(picked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next.size === 0 ? { mode: "none" } : { mode: "pick", servers: [...next] });
  };
  return (
    <View style={s.wrap}>
      <Chip label="Không thêm" on={value.mode === "none"} onPress={() => onChange({ mode: "none" })} s={s} />
      <Chip label="★ All" hint="Tất cả MCP đang hoạt động" on={value.mode === "all"} onPress={() => onChange({ mode: "all" })} s={s} />
      <Text style={s.muted}>│</Text>
      {usable.map((v) => (
        <Chip key={v.name} label={v.name} on={picked.has(v.name)} onPress={() => toggle(v.name)} s={s} />
      ))}
    </View>
  );
}

function ServerRow({
  index,
  v,
  accountLabel,
  allAccounts,
  onInfo,
  onExport,
  onCheck,
  onRemove,
  onInstall,
  onFix,
  s,
}: {
  index: number;
  v: ServerView;
  accountLabel(id: string): string;
  allAccounts: number;
  onInfo(): void;
  onExport(): void;
  onCheck(): void;
  onRemove(): void;
  onInstall(): void;
  onFix(): void;
  s: Styles;
}) {
  const h = v.health;
  const live = !v.codexOnly && !v.disabled;
  return (
    // Hairline between rows and a light stripe on every other one, so the eye can follow a name to its icons.
    <View
      style={{
        gap: 4,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderTopWidth: index ? 1 : 0,
        borderColor: s.c.border,
        backgroundColor: index % 2 ? s.c.surface1 : "transparent",
      }}
    >
      <View style={s.row}>
        <View style={[s.dot, { backgroundColor: stateColor(h.state, s) }]} />
        <Pressable accessibilityRole="button" accessibilityLabel={`Thông tin ${v.name}`} onPress={onInfo} style={{ flexShrink: 1 }}>
          <Text style={s.strong} numberOfLines={1}>
            {v.name}
          </Text>
        </Pressable>
        {h.tools != null ? <Text style={s.muted}>{h.tools} tool</Text> : null}
        {v.codexOnly ? <Pill text="chỉ Codex" color={s.c.foregroundMuted} s={s} /> : null}
        {v.disabled ? <Pill text="đang tắt" color={s.c.foregroundMuted} s={s} /> : null}
        {h.state === "auth" ? <Pill text="cần đăng nhập" color={s.c.statusWarning} s={s} /> : null}
        {h.state === "checking" ? <Pill text="đang kiểm tra" color={s.c.accent} s={s} /> : null}
        <View style={s.grow} />
        <IconButton icon="Info" label={`Thông tin ${v.name}`} onPress={onInfo} s={s} />
        <IconButton icon="Share" label={`Xuất ${v.name} để gửi người khác`} onPress={onExport} s={s} />
        {live && h.state === "down" ? <IconButton icon="Wrench" label={`Nhờ agent sửa ${v.name}`} text="Sửa" onPress={onFix} s={s} /> : null}
        {live ? <IconButton icon="RefreshCw" label={`Kiểm tra ${v.name}`} onPress={onCheck} s={s} /> : null}
        <IconButton icon="Trash2" label={`Xoá ${v.name}`} tone="danger" onPress={onRemove} s={s} />
      </View>
      {v.missing.length ? (
        <View style={[s.wrap, { paddingLeft: 17 }]}>
          <Text style={s.muted}>
            Có ở {v.accounts.length}/{allAccounts} · thiếu {v.missing.map(accountLabel).join(", ")}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Cài ${v.name} cho tất cả tài khoản`} onPress={onInstall}>
            <Text style={{ color: COLOR, fontSize: 12, fontWeight: "600" }}>+ Cài cho tất cả</Text>
          </Pressable>
        </View>
      ) : null}
      {h.state === "down" && h.error ? (
        <Text style={[s.error, { paddingLeft: 17 }]} numberOfLines={2}>
          {h.error}
        </Text>
      ) : null}
    </View>
  );
}

/** What the server is for, so the user can decide whether to keep it. */
function InfoModal({ v, accountLabel, onClose, s }: { v: ServerView | null; accountLabel(id: string): string; onClose(): void; s: Styles }) {
  const aboutRpc = useRpc(mcpAboutRpc);
  const [showTools, setShowTools] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const info = useQuery({
    queryKey: [...KEY, "about", v?.name, refresh],
    queryFn: () => aboutRpc({ name: v!.name, refresh: refresh > 0 }),
    enabled: !!v,
    staleTime: Infinity,
  });
  const a = info.data;
  return (
    <Modal title={v ? `Thông tin ${v.name}` : ""} open={!!v} onOpenChange={(o) => !o && onClose()}>
      <Modal.Content>
        {v ? (
          <View style={{ gap: 12 }}>
            <View style={{ gap: 6, padding: 12, borderRadius: 10, backgroundColor: tint(COLOR, 0.1) }}>
              <Text style={{ color: COLOR, fontSize: 12, fontWeight: "700" }}>MCP NÀY ĐỂ LÀM GÌ</Text>
              {info.isLoading ? (
                <Text style={s.muted}>Đang đọc danh sách tool và tóm tắt (lần đầu mất khoảng nửa phút)…</Text>
              ) : info.error ? (
                <Text style={s.error}>{errText(info.error)}</Text>
              ) : a?.summary ? (
                <Text style={[s.text, { lineHeight: 20 }]}>{a.summary}</Text>
              ) : (
                <Text style={s.muted}>{v.codexOnly ? "MCP nội bộ của Codex, KMQ không mở được để đọc." : "Chưa đọc được: server không chạy lúc kiểm tra."}</Text>
              )}
              {a?.source === "server" ? <Text style={s.muted}>Lấy từ mô tả của chính server (chưa có tài khoản Claude nào tóm tắt được).</Text> : null}
            </View>
            <View style={{ gap: 4 }}>
              <Text style={s.text}>
                <Text style={{ color: stateColor(v.health.state, s) }}>●</Text> {STATE_LABEL[v.health.state]}
                {v.health.checkedAt ? ` · ${ago(v.health.checkedAt)}` : ""}
                {a?.server ? ` · ${a.server}` : ""}
              </Text>
              <Text style={s.muted}>Có ở: {v.accounts.length ? v.accounts.map(accountLabel).join(", ") : "chưa tài khoản nào"}</Text>
              <Text style={s.muted} selectable>
                {v.transport === "stdio" ? "Lệnh" : "URL"}: {v.target}
              </Text>
            </View>
            {a?.tools.length ? (
              <View style={{ gap: 6 }}>
                <Pressable accessibilityRole="button" onPress={() => setShowTools(!showTools)}>
                  <Text style={{ color: COLOR, fontSize: 13, fontWeight: "600" }}>
                    {showTools ? "▾" : "▸"} {a.tools.length} tool
                  </Text>
                </Pressable>
                {showTools
                  ? a.tools.map((t) => (
                      <Text key={t.name} style={s.muted} numberOfLines={2}>
                        <Text style={s.strong}>{t.name}</Text>
                        {t.description ? ` · ${t.description}` : ""}
                      </Text>
                    ))
                  : null}
              </View>
            ) : null}
            <View style={[s.row, { justifyContent: "flex-end" }]}>
              {a ? (
                <Pressable accessibilityRole="button" style={s.ghost} disabled={info.isFetching} onPress={() => setRefresh(refresh + 1)}>
                  <Text style={s.chipText}>{info.isFetching ? "Đang tóm tắt…" : "Tóm tắt lại"}</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" style={s.button} onPress={onClose}>
                <Text style={s.buttonText}>Đóng</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

/** Pick servers, write a .kmq-mcp.json to Downloads and copy it, ready to send. */
function ExportModal({ open, initial, servers, onClose, s }: { open: boolean; initial: string[]; servers: ServerView[]; onClose(): void; s: Styles }) {
  const toast = useToast();
  const exportRpc = useRpc(mcpExportRpc);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [note, setNote] = useState("");
  const names = picked ?? initial;
  const exporting = useMutation({
    mutationFn: () => exportRpc({ names, note: note.trim() || undefined }),
    onSuccess: async (r) => {
      try {
        await copyText(r.chat);
      } catch {
        // No clipboard here: the file is enough.
      }
    },
    onError: (e) => toast.show(errText(e), { variant: "error" }),
  });
  const close = () => {
    setPicked(null);
    setNote("");
    exporting.reset();
    onClose();
  };
  const r = exporting.data;
  const usable = servers.filter((v) => !v.codexOnly);
  const chosen = usable.filter((v) => names.includes(v.name));
  return (
    <Modal title="Xuất MCP để gửi người khác" open={open} onOpenChange={(o) => !o && close()}>
      <Modal.Content>
        {r ? (
          <View style={{ gap: 10 }}>
            <Text style={s.strong}>✓ Đã xuất {names.length} MCP</Text>
            <Text style={s.text}>
              Đã chép tin nhắn vào clipboard. Người nhận dán CẢ tin vào KMQ (MCP → Cài MCP → Từ file → Dán nội dung) hoặc dán thẳng vào chat AI đều được: trong tin có sẵn hướng dẫn. File cũng lưu ở máy chạy Paseo:
            </Text>
            <Text style={[s.muted, { color: COLOR }]} selectable>
              {r.file}
            </Text>
            {r.blanked.length ? (
              <Text style={[s.muted, { color: s.c.statusWarning }]}>
                Đã che {r.blanked.length} khoá bí mật ({r.blanked.join(", ")}). Người nhận sẽ được hỏi điền khoá của họ khi cài.
              </Text>
            ) : null}
            {r.packed.length ? (
              <Text style={s.muted}>Gửi kèm mã nguồn MCP tự viết (máy nhận không cần tải ở đâu): {r.packed.join("; ")}.</Text>
            ) : null}
            {r.skipped.length ? (
              <Text style={[s.muted, { color: s.c.statusWarning }]}>Không gửi các file có thể chứa khoá: {r.skipped.join(", ")}.</Text>
            ) : null}
            {r.chat.length > 4000 ? (
              <Text style={[s.muted, { color: s.c.statusWarning }]}>
                Tin dài ({Math.round(r.chat.length / 1000)}k ký tự): Zalo/Slack có thể cắt mất đoạn cuối. Nên gửi file ở trên thay vì dán.
              </Text>
            ) : null}
            <View style={[s.row, { justifyContent: "flex-end" }]}>
              <Pressable
                accessibilityRole="button"
                style={s.ghost}
                onPress={() =>
                  void copyText(r.chat).then(
                    () => toast.show("Đã chép.", { variant: "success" }),
                    () => toast.show("Máy này không cho chép.", { variant: "error" }),
                  )
                }
              >
                <Text style={s.chipText}>Chép lại</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={s.button} onPress={close}>
                <Text style={s.buttonText}>Xong</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            <Text style={s.muted}>Chọn MCP muốn gửi:</Text>
            <View style={s.wrap}>
              {usable.map((v) => (
                <Chip
                  key={v.name}
                  label={v.name}
                  on={names.includes(v.name)}
                  onPress={() => setPicked(names.includes(v.name) ? names.filter((n) => n !== v.name) : [...names, v.name])}
                  s={s}
                />
              ))}
            </View>
            {chosen.map((v) => (
              <View key={v.name} style={{ gap: 2 }}>
                <View style={s.row}>
                  <Text style={s.strong}>{v.name}</Text>
                  {v.setup.length ? (
                    <Pill text="Cần cài thêm" color={s.c.statusWarning} s={s} />
                  ) : (
                    <Pill text="Tự chạy được" color={s.c.statusSuccess} s={s} />
                  )}
                </View>
                {v.setup.length ? (
                  <Text style={s.muted}>Máy người nhận sẽ tự mở chat để agent cài phần còn thiếu ({v.setup.join("; ")}).</Text>
                ) : null}
              </View>
            ))}
            <TextInput
              style={[s.input, { minHeight: 56, textAlignVertical: "top", flex: 0 }]}
              value={note}
              onChangeText={setNote}
              multiline
              placeholder="Ghi chú cho người nhận (không bắt buộc), vd: mở Blender rồi bật add-on MCP"
              placeholderTextColor={s.c.foregroundMuted}
              accessibilityLabel="Ghi chú cho người nhận"
            />
            <Text style={s.muted}>Khoá API, token không được gửi đi. Khi cài, người nhận sẽ được hỏi điền khoá của họ.</Text>
            <ModalActions
              onCancel={close}
              confirm={exporting.isPending ? "Đang xuất…" : `Xuất ${names.length} MCP`}
              onConfirm={() => exporting.mutate()}
              busy={exporting.isPending}
              disabled={names.length === 0}
              s={s}
            />
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

/** Desktop only: the browser's file picker, read as text. */
function pickFileText(): Promise<{ name: string; text: string } | null> {
  type FileLike = { name: string; text(): Promise<string> };
  type Input = { type: string; accept: string; files?: FileLike[] | null; onchange: (() => void) | null; click(): void };
  const doc = (globalThis as { document?: { createElement(tag: "input"): Input } }).document;
  if (!doc) return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      void f.text().then((text: string) => resolve({ name: f.name, text }));
    };
    input.click();
  });
}

type Source = { file?: string; text?: string; label: string };

/** Two ways in: describe it and let an agent install it, or install a file someone sent. */
function InstallModal({ open, onClose, navigation, s }: { open: boolean; onClose(): void; navigation: Navigation; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const askRpc = useRpc(mcpAskRpc);
  const optionsRpc = useRpc(mcpAskOptionsRpc);
  const [account, setAccount] = useState("claude");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const inboxRpc = useRpc(mcpInboxRpc);
  const previewRpc = useRpc(mcpImportPreviewRpc);
  const importRpc = useRpc(mcpImportRpc);
  const [mode, setMode] = useState<"ask" | "file">("ask");
  const [text, setText] = useState("");
  const [paste, setPaste] = useState("");
  const [source, setSource] = useState<Source | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const [fill, setFill] = useState<Record<string, string>>({});
  const web = !!(globalThis as { document?: unknown }).document;

  const options = useQuery({ queryKey: [...KEY, "ask-options"], queryFn: () => optionsRpc({}), enabled: open && mode === "ask", staleTime: 5 * 60_000 });
  const accts = options.data?.accounts ?? [];
  const acct = accts.find((a) => a.id === account) ?? accts[0];
  const models = acct?.models ?? [];
  const pickedModel = models.find((m) => m.id === model) ?? models.find((m) => /sonnet/i.test(m.id)) ?? models[0];
  const inbox = useQuery({ queryKey: [...KEY, "inbox"], queryFn: () => inboxRpc({}), enabled: open && mode === "file" });
  const preview = useQuery({
    queryKey: [...KEY, "preview", source?.file ?? source?.text],
    queryFn: () => previewRpc({ file: source!.file, text: source!.text }),
    enabled: !!source,
    retry: false,
  });
  const close = () => {
    setText("");
    setPaste("");
    setSource(null);
    setSkip([]);
    setFill({});
    onClose();
  };
  const asking = useMutation({
    mutationFn: () => askRpc({ text: text.trim(), provider: acct && pickedModel ? `${acct.id}/${pickedModel.id}` : undefined }),
    onSuccess: (r) => {
      close();
      toast.show("Đã mở chat cài MCP. Agent sẽ hỏi trước khi tải phần mềm.", { variant: "success" });
      navigation?.openAgent({ agentId: r.agentId });
    },
    onError: (e) => toast.show(errText(e), { variant: "error" }),
  });
  const list = preview.data?.servers ?? [];
  const chosen = list.filter((x) => !x.exists && !skip.includes(x.name));
  const installing = useMutation({
    mutationFn: () => importRpc({ file: source?.file, text: source?.text, names: chosen.map((x) => x.name), fill }),
    onSuccess: (r) => {
      close();
      void qc.invalidateQueries({ queryKey: KEY });
      if (r.agentId) {
        toast.show("Đã thêm MCP. Mở chat để cài phần còn thiếu.", { variant: "success" });
        navigation?.openAgent({ agentId: r.agentId });
      } else if (r.setupError) {
        toast.show(`Đã thêm MCP nhưng không mở được chat cài phần còn thiếu: ${r.setupError}. Dùng nút Sửa ở MCP bị lỗi.`, { variant: "error" });
      } else toast.show(r.installedTo.length ? `Đã cài: ${r.installedTo.join(", ")}. Đang kiểm tra…` : "Không có gì mới để cài.", { variant: "success" });
    },
    onError: (e) => toast.show(errText(e), { variant: "error" }),
  });

  const tab = (id: "ask" | "file", label: string) => (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: mode === id }}
      onPress={() => setMode(id)}
      style={{ flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 8, backgroundColor: mode === id ? tint(COLOR, 0.18) : "transparent" }}
    >
      <Text style={{ color: mode === id ? COLOR : s.c.foregroundMuted, fontSize: 13, fontWeight: "700" }}>{label}</Text>
    </Pressable>
  );

  return (
    <Modal title="Cài MCP" open={open} onOpenChange={(o) => !o && close()}>
      <Modal.Content>
        <View style={{ gap: 12 }}>
          <View style={[s.row, { padding: 3, borderRadius: 10, backgroundColor: s.c.surface1 }]}>
            {tab("ask", "✍ Nhờ agent cài")}
            {tab("file", "📄 Từ file")}
          </View>

          {mode === "ask" ? (
            <View style={{ gap: 10 }}>
              <TextInput
                style={[s.input, { minHeight: 70, textAlignVertical: "top", flex: 0 }]}
                value={text}
                onChangeText={setText}
                multiline
                placeholder="vd: cài cho tôi MCP Photoshop"
                placeholderTextColor={s.c.foregroundMuted}
                accessibilityLabel="Muốn cài MCP gì"
              />
              <View style={{ gap: 6 }}>
                <Text style={s.muted}>Ai cài:</Text>
                {options.isLoading ? <Text style={s.muted}>Đang lấy danh sách…</Text> : null}
                <View style={s.wrap}>
                  {accts.map((a) => (
                    <Chip key={a.id} label={a.label} on={acct?.id === a.id} onPress={() => setAccount(a.id)} s={s} />
                  ))}
                </View>
                {models.length ? (
                  <View style={s.wrap}>
                    {models.map((m) => (
                      <Chip key={m.id} label={m.label} on={pickedModel?.id === m.id} onPress={() => setModel(m.id)} s={s} />
                    ))}
                  </View>
                ) : null}
              </View>
              <Text style={s.muted}>
                KMQ mở một chat: agent tìm MCP hợp, hỏi bạn (đánh số) trước khi tải phần mềm, cài cho mọi tài khoản rồi kiểm tra chạy được.
              </Text>
              <ModalActions
                onCancel={close}
                confirm={asking.isPending ? "Đang mở…" : "Mở chat cài"}
                onConfirm={() => asking.mutate()}
                busy={asking.isPending}
                disabled={text.trim().length < 2}
                s={s}
              />
            </View>
          ) : source ? (
            <View style={{ gap: 10 }}>
              <Text style={s.muted} numberOfLines={1}>
                {source.label}
                {preview.data?.from ? ` · xuất từ máy ${preview.data.from}` : ""}
              </Text>
              {preview.isLoading ? <Text style={s.muted}>Đang đọc…</Text> : null}
              {preview.error ? <Text style={s.error}>{errText(preview.error)}</Text> : null}
              {preview.data?.note ? (
                <View style={[s.card, { gap: 2 }]}>
                  <Text style={s.heading}>GHI CHÚ NGƯỜI GỬI</Text>
                  <Text style={s.text}>{preview.data.note}</Text>
                </View>
              ) : null}
              {list.map((x) => {
                const on = !x.exists && !skip.includes(x.name);
                return (
                  <View key={x.name} style={[s.card, { gap: 4, opacity: x.exists ? 0.6 : 1 }]}>
                    <View style={s.row}>
                      <Chip label={x.name} on={on} disabled={x.exists} onPress={() => setSkip(on ? [...skip, x.name] : skip.filter((n) => n !== x.name))} s={s} />
                      {x.exists ? <Text style={s.muted}>đã có trên máy này</Text> : null}
                    </View>
                    {x.about ? <Text style={s.text}>{x.about}</Text> : null}
                    <Text style={s.muted} numberOfLines={1}>
                      {x.target}
                    </Text>
                    {x.origin ? <Text style={s.muted}>Nguồn: {x.origin}</Text> : null}
                    {on && x.changes.length ? <Text style={[s.muted, { color: s.c.statusSuccess }]}>KMQ tự sửa: {x.changes.join("; ")}.</Text> : null}
                    {on && x.setup.length ? (
                      <Text style={[s.muted, { color: s.c.statusWarning }]}>
                        Cần cài thêm trên máy này ({x.setup.join("; ")}). Sau khi bấm cài, KMQ mở chat để agent làm nốt.
                      </Text>
                    ) : null}
                    {on
                      ? x.needs.map((k) => (
                          <TextInput
                            key={k}
                            style={[s.input, { flex: 0 }]}
                            value={fill[`${x.name}.${k}`] ?? ""}
                            onChangeText={(val) => setFill({ ...fill, [`${x.name}.${k}`]: val })}
                            placeholder={`${k} của bạn (để trống nếu chưa có, điền sau)`}
                            placeholderTextColor={s.c.foregroundMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            accessibilityLabel={`${k} cho ${x.name}`}
                          />
                        ))
                      : null}
                  </View>
                );
              })}
              <Pressable accessibilityRole="button" onPress={() => setSource(null)}>
                <Text style={{ color: COLOR, fontSize: 12 }}>← Chọn file khác</Text>
              </Pressable>
              <ModalActions
                onCancel={close}
                confirm={installing.isPending ? "Đang cài…" : chosen.some((x) => x.setup.length) ? `Cài ${chosen.length} MCP (mở chat cài thêm)` : `Cài ${chosen.length} MCP cho mọi tài khoản`}
                onConfirm={() => installing.mutate()}
                busy={installing.isPending}
                disabled={chosen.length === 0}
                s={s}
              />
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              <Text style={s.heading}>FILE NHẬN ĐƯỢC</Text>
              {inbox.data?.files.length ? (
                inbox.data.files.map((f) => (
                  <Pressable key={f.path} accessibilityRole="button" style={s.card} onPress={() => setSource({ file: f.path, label: f.name })}>
                    <Text style={s.strong} numberOfLines={1}>
                      {f.servers.join(", ")}
                    </Text>
                    <Text style={s.muted} numberOfLines={1}>
                      {f.name} · {ago(f.modifiedAt)}
                    </Text>
                  </Pressable>
                ))
              ) : (
                <Text style={s.muted}>{inbox.isLoading ? "Đang tìm…" : "Chưa thấy file .kmq-mcp.json nào trong Downloads, Desktop hay thư mục Zalo."}</Text>
              )}
              {web ? (
                <Pressable
                  accessibilityRole="button"
                  style={s.ghost}
                  onPress={() =>
                    void pickFileText().then((f) => {
                      if (f) setSource({ text: f.text, label: f.name });
                    })
                  }
                >
                  <Text style={s.chipText}>Chọn file khác…</Text>
                </Pressable>
              ) : null}
              <Text style={s.heading}>HOẶC DÁN NỘI DUNG</Text>
              <TextInput
                style={[s.input, { minHeight: 70, textAlignVertical: "top", flex: 0, fontSize: 11 }]}
                value={paste}
                onChangeText={setPaste}
                multiline
                placeholder='Nội dung file người khác gửi, hoặc khối {"mcpServers": …} trong README'
                placeholderTextColor={s.c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Dán nội dung MCP"
              />
              <ModalActions onCancel={close} confirm="Xem trước" onConfirm={() => setSource({ text: paste, label: "Nội dung dán vào" })} disabled={!paste.trim()} s={s} />
            </View>
          )}
        </View>
      </Modal.Content>
    </Modal>
  );
}

/** The global MCP tab. */
export function McpTab({ theme, compact, navigation }: { theme: PluginTheme; compact: boolean; navigation?: Navigation }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const toast = useToast();
  const data = useOverview();
  const check = useRpc(mcpCheckRpc);
  const setDefault = useRpc(mcpSetDefaultRpc);
  const setSettings = useRpc(mcpSetSettingsRpc);
  const remove = useRpc(mcpRemoveRpc);
  const install = useRpc(mcpInstallRpc);
  const [installing, setInstalling] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState<ServerView | null>(null);
  const [info, setInfo] = useState<ServerView | null>(null);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const askRpc = useRpc(mcpAskRpc);

  const onError = (e: unknown) => toast.show(errText(e), { variant: "error" });
  const onOverview = { onSuccess: (d: Awaited<ReturnType<typeof check>>) => qc.setQueryData([...KEY, "overview"], d), onError };
  const checking = useMutation({ mutationFn: (name?: string) => check({ name }), ...onOverview });
  const savingDefault = useMutation({ mutationFn: (sel: Selection) => setDefault({ selection: sel as never }), ...onOverview });
  const savingSettings = useMutation({ mutationFn: setSettings, ...onOverview });
  const removing = useMutation({
    mutationFn: (name: string) => remove({ name }),
    onSuccess: (r, name) => {
      setConfirming(null);
      toast.show(r.removedFrom.length ? `Đã xoá ${name} khỏi ${r.removedFrom.join(", ")}. Đã sao lưu config.` : `${name} không còn trong config nào.`, {
        variant: "success",
      });
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setConfirming(null);
      onError(e);
    },
  });
  const fixing = useMutation({
    mutationFn: (v: ServerView) => askRpc({ text: `sửa ${v.name}`, fix: { name: v.name, error: v.health.error } }),
    onSuccess: (r) => {
      toast.show("Đã mở chat sửa MCP. Agent sẽ hỏi trước khi tải phần mềm.", { variant: "success" });
      navigation?.openAgent({ agentId: r.agentId });
    },
    onError,
  });
  const installMut = useMutation({
    mutationFn: (names: string[]) => install({ names }),
    onSuccess: (r) => {
      setInstalling(null);
      toast.show(r.installedTo.length ? `Đã cài: ${r.installedTo.join(", ")}. Đã sao lưu config.` : "Không còn gì để cài.", { variant: "success" });
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setInstalling(null);
      onError(e);
    },
  });

  const d = data.data;
  if (!d) return <Text style={s.muted}>{data.error ? errText(data.error) : "Đang tải…"}</Text>;
  const accountLabel = (id: string) => d.accounts.find((a) => a.id === id)?.label ?? id;
  const counts = { ok: 0, auth: 0, down: 0 } as Record<string, number>;
  for (const v of d.servers) counts[v.health.state] = (counts[v.health.state] ?? 0) + 1;
  const plan = installing ? d.servers.filter((v) => installing.includes(v.name) && v.missing.length) : [];

  return (
    <View style={{ gap: 16 }}>
      <Section
        title="MCP server"
        color={COLOR}
        count={d.servers.length}
        hint="Đọc trực tiếp từ config của từng tài khoản (Claude, TK2, API, Codex). Bấm tên hoặc ⓘ để xem MCP làm gì, nút chia sẻ để xuất gửi người khác, ↻ kiểm tra lại, thùng rác để xoá khỏi mọi tài khoản (có sao lưu)."
        right={
          <View style={s.row}>
            <IconButton icon="Share" label="Xuất nhiều MCP" text="Xuất" onPress={() => setExporting([])} s={s} />
            <IconButton
              icon="RefreshCw"
              label="Kiểm tra tất cả"
              text={d.checking ? "Đang kiểm tra…" : "Kiểm tra"}
              disabled={d.checking}
              onPress={() => checking.mutate(undefined)}
              s={s}
            />
            <ZoneButton label="Cài MCP" icon="Plus" color={COLOR} onPress={() => setAdding(true)} s={s} />
          </View>
        }
        s={s}
      >
        <View style={s.wrap}>
          <Pill text={`${counts.ok} hoạt động`} color={s.c.statusSuccess} s={s} />
          {counts.auth ? <Pill text={`${counts.auth} cần đăng nhập`} color={s.c.statusWarning} s={s} /> : null}
          {counts.down ? <Pill text={`${counts.down} lỗi`} color={s.c.statusDanger} s={s} /> : null}
        </View>
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: s.c.border, overflow: "hidden" }}>
        {d.servers.map((v, i) => (
          <ServerRow
            key={v.name}
            index={i}
            v={v}
            accountLabel={accountLabel}
            allAccounts={d.accounts.length}
            onInfo={() => setInfo(v)}
            onExport={() => setExporting([v.name])}
            onCheck={() => checking.mutate(v.name)}
            onRemove={() => setConfirming(v)}
            onInstall={() => setInstalling([v.name])}
            onFix={() => fixing.mutate(v)}
            s={s}
          />
        ))}
        </View>
      </Section>

      <Section
        title="Thêm cho agent Claude"
        color={COLOR}
        hint="Agent Claude mới ở mọi project, mọi tài khoản Claude được thêm các MCP chọn ở đây nếu config tài khoản đó còn thiếu. Agent chỉ nạp tool khi cần. Server đang lỗi được bỏ qua. Agent Codex dùng MCP trong config.toml của Codex."
        s={s}
      >
        <SelectionChips value={d.defaultSelection} servers={d.servers} onChange={(sel) => savingDefault.mutate(sel)} s={s} />
      </Section>

      <Section
        title="Cài đặt"
        color={COLOR}
        hint="Tự kiểm tra: KMQ thử khởi động từng MCP theo chu kỳ. Báo agent: agent mới được biết MCP nào đang lỗi để không treo chờ. Áp dụng cho agent mở sau đó."
        s={s}
      >
        <View style={s.wrap}>
          <Text style={[s.text, { minWidth: 120 }]}>Tự kiểm tra mỗi</Text>
          {[0, 5, 15, 30, 60].map((m) => (
            <Chip
              key={m}
              label={m === 0 ? "Tắt" : `${m} phút`}
              on={d.settings.intervalMin === m}
              onPress={() => savingSettings.mutate({ ...d.settings, intervalMin: m })}
              s={s}
            />
          ))}
        </View>
        <View style={s.wrap}>
          <Text style={[s.text, { minWidth: 120 }]}>Báo agent khi lỗi</Text>
          <Chip label="Bật" on={d.settings.warnAgents} onPress={() => savingSettings.mutate({ ...d.settings, warnAgents: true })} s={s} />
          <Chip label="Tắt" on={!d.settings.warnAgents} onPress={() => savingSettings.mutate({ ...d.settings, warnAgents: false })} s={s} />
        </View>
      </Section>

      <InfoModal v={info} accountLabel={accountLabel} onClose={() => setInfo(null)} s={s} />
      <ExportModal open={!!exporting} initial={exporting ?? []} servers={d.servers} onClose={() => setExporting(null)} s={s} />
      <InstallModal open={adding} onClose={() => setAdding(false)} navigation={navigation} s={s} />

      <Modal title="Cài cho tất cả tài khoản?" open={!!installing} onOpenChange={(open) => !open && setInstalling(null)}>
        <Modal.Content>
          <View style={{ gap: 10 }}>
            {plan.map((v) => (
              <Text key={v.name} style={s.text}>
                • {v.name} → {v.missing.map(accountLabel).join(", ")}
              </Text>
            ))}
            <Text style={s.muted}>Chép đúng cấu hình đang có sang config các tài khoản đó, sao lưu trước. Mở chat mới mới thấy MCP.</Text>
            <ModalActions
              onCancel={() => setInstalling(null)}
              confirm={installMut.isPending ? "Đang cài…" : "Cài"}
              onConfirm={() => installing && installMut.mutate(installing)}
              busy={installMut.isPending}
              disabled={plan.length === 0}
              s={s}
            />
          </View>
        </Modal.Content>
      </Modal>

      <Modal title={`Xoá MCP ${confirming?.name ?? ""}?`} open={!!confirming} onOpenChange={(open) => !open && setConfirming(null)}>
        <Modal.Content>
          {confirming ? (
            <View style={{ gap: 10 }}>
              <Text style={s.text}>
                {confirming.accounts.length ? `Xoá khỏi: ${confirming.accounts.map(accountLabel).join(", ")}.` : "Xoá khỏi config (server này đang tắt)."}
              </Text>
              <Text style={s.muted}>Sao lưu config vào ~/.paseo/kmq/backups trước. Agent đang mở vẫn giữ server này đến khi mở lại.</Text>
              <ModalActions
                onCancel={() => setConfirming(null)}
                confirm={removing.isPending ? "Đang xoá…" : "Xoá"}
                onConfirm={() => removing.mutate(confirming.name)}
                busy={removing.isPending}
                danger
                s={s}
              />
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </View>
  );
}
