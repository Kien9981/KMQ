import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  accountAddRpc,
  accountAgentsRpc,
  accountLoginCancelRpc,
  accountLoginRpc,
  accountMoveAllRpc,
  accountRemoveRpc,
  accountSettingsRpc,
  accountShareRpc,
  accountsOverviewRpc,
  type AccountView,
  type AccountsOverview,
  type LoginState,
} from "../shared/accounts";
import { useStyles, ZONE, type Styles } from "./styles";
import { Pill, Section, ZoneButton } from "./ui";

export const ACCOUNTS_KEY = ["kmq", "accounts"];
const AGENTS_KEY = [...ACCOUNTS_KEY, "agents"];

const LOGIN_TEXT: Record<LoginState, string> = {
  ok: "Đã đăng nhập",
  api: "Dùng API / proxy",
  expired: "Hết hạn đăng nhập",
  none: "Chưa đăng nhập",
};

const errText = (e: unknown) => String(e instanceof Error ? e.message : e);

export function useAccounts() {
  const overview = useRpc(accountsOverviewRpc);
  return useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: () => overview({}),
    // Fast while a sign-in waits for the browser.
    refetchInterval: (q) => (q.state.data?.pendingLogin ? 2000 : 60_000),
  });
}

export function useAgents() {
  const list = useRpc(accountAgentsRpc);
  return useQuery({ queryKey: AGENTS_KEY, queryFn: () => list({}), refetchInterval: 15_000 });
}

/** Accounts a Claude chat can move to: Claude ones that share history with the main account. */
export function moveTargets(accounts: AccountView[]): AccountView[] {
  return accounts.filter((a) => a.family === "claude" && a.shared);
}

function AccountRow({ a, all, chats, pending, s }: { a: AccountView; all: AccountView[]; chats: number; pending: boolean; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const login = useRpc(accountLoginRpc);
  const share = useRpc(accountShareRpc);
  const remove = useRpc(accountRemoveRpc);
  const moveAll = useRpc(accountMoveAllRpc);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const put = (d: AccountsOverview) => qc.setQueryData(ACCOUNTS_KEY, d);
  const onError = (e: unknown) => toast.show(errText(e), { variant: "error" });
  const signingIn = useMutation({ mutationFn: () => login({ id: a.id }), onSuccess: put, onError });
  const sharing = useMutation({
    mutationFn: () => share({ id: a.id }),
    onSuccess: (r) => {
      toast.show(
        r.failed.length
          ? `Chưa gộp được: ${r.failed.map((f) => f.name).join(", ")}. Đóng các chat của tài khoản này rồi thử lại.`
          : `Đã dùng chung. Bản cũ sao lưu ở ${r.backup}.`,
        { variant: r.failed.length ? "error" : "success" },
      );
      void qc.invalidateQueries({ queryKey: ACCOUNTS_KEY });
    },
    onError,
  });
  const removing = useMutation({
    mutationFn: () => remove({ id: a.id }),
    onSuccess: (d) => {
      put(d);
      setConfirmRemove(false);
      toast.show(`Đã gỡ ${a.label} khỏi Paseo. Thư mục ${a.configDir} vẫn giữ trên đĩa.`, { variant: "success" });
    },
    onError,
  });
  const moving = useMutation({
    mutationFn: (to: string) => moveAll({ from: a.id, to }),
    onSuccess: (r) => {
      setMoveOpen(false);
      toast.show(`Đã chuyển ${r.moved} chat.${r.skipped ? ` ${r.skipped} chat đang chạy, chuyển sau.` : ""}`, { variant: "success" });
      void qc.invalidateQueries({ queryKey: ["kmq"] });
    },
    onError,
  });

  const signedIn = a.login === "ok" || a.login === "api";
  const builtIn = a.id === "claude" || a.id === "codex";
  const targets = moveTargets(all).filter((t) => t.id !== a.id);
  return (
    <View style={[s.card, { gap: 6 }]}>
      <View style={s.row}>
        <View style={[s.dot, { backgroundColor: signedIn ? s.c.statusSuccess : s.c.statusDanger }]} />
        <Text style={[s.strong, { flexShrink: 1 }]} numberOfLines={1}>
          {a.label}
        </Text>
        <Pill text={a.family === "claude" ? "Claude" : "Codex"} color={a.family === "claude" ? "#D97757" : s.c.foregroundMuted} s={s} />
        {a.plan ? <Pill text={a.plan} color={ZONE.accounts} s={s} /> : null}
        {a.family === "claude" && a.id !== "claude" && a.shared ? <Pill text="dùng chung" color={s.c.statusSuccess} s={s} /> : null}
        <View style={s.grow} />
        {chats ? <Text style={{ color: ZONE.accounts, fontSize: 12, fontWeight: "600" }}>{chats} chat</Text> : null}
      </View>
      <Text style={signedIn ? s.muted : s.error} numberOfLines={1}>
        {LOGIN_TEXT[a.login]}
        {a.email ? ` · ${a.email}` : ""}
        {a.family === "claude" && !a.shared ? " · skill và lịch sử chat đang tách riêng" : ""}
      </Text>
      <View style={s.wrap}>
        {a.kind === "subscription" ? (
          <Pressable accessibilityRole="button" style={signedIn ? s.ghost : [s.button, { backgroundColor: ZONE.accounts }]} disabled={pending || signingIn.isPending} onPress={() => signingIn.mutate()}>
            <Text style={signedIn ? s.chipText : [s.buttonText, { color: "#fff" }]}>{signedIn ? "Đăng nhập lại" : "Đăng nhập"}</Text>
          </Pressable>
        ) : null}
        {a.family === "claude" && !a.shared ? (
          <Pressable accessibilityRole="button" style={s.ghost} disabled={sharing.isPending} onPress={() => sharing.mutate()}>
            <Text style={s.chipText}>{sharing.isPending ? "Đang gộp…" : "Dùng chung"}</Text>
          </Pressable>
        ) : null}
        {a.family === "claude" && a.shared && chats > 0 && targets.length ? (
          <Pressable accessibilityRole="button" style={[s.ghost, moveOpen ? s.chipOn : null]} onPress={() => setMoveOpen(!moveOpen)}>
            <Text style={moveOpen ? s.chipTextOn : s.chipText}>Chuyển hết chat…</Text>
          </Pressable>
        ) : null}
        {builtIn ? null : (
          <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setConfirmRemove(true)}>
            <Text style={s.dangerText}>Gỡ</Text>
          </Pressable>
        )}
      </View>
      {moveOpen ? (
        <View style={s.wrap}>
          <Text style={s.muted}>Chuyển {chats} chat của {a.label} sang:</Text>
          {targets.map((t) => (
            <Pressable key={t.id} accessibilityRole="button" style={[s.chip, !t.usable ? { opacity: 0.45 } : null]} disabled={moving.isPending} onPress={() => moving.mutate(t.id)}>
              <Text style={s.chipText}>{moving.isPending && moving.variables === t.id ? "Đang chuyển…" : t.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <Modal title={`Gỡ ${a.label}?`} open={confirmRemove} onOpenChange={setConfirmRemove}>
        <Modal.Content>
          <View style={{ gap: 10 }}>
            <Text style={s.text}>Tài khoản biến khỏi danh sách provider của Paseo; chat mới không chọn được nó nữa.</Text>
            <Text style={s.muted}>Thư mục {a.configDir} (đăng nhập, cài đặt) vẫn giữ trên đĩa. Bản sao config.json cũ nằm trong ~/.paseo/kmq/backups.</Text>
            <View style={[s.row, { justifyContent: "flex-end" }]}>
              <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setConfirmRemove(false)}>
                <Text style={s.chipText}>Huỷ</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={s.danger} disabled={removing.isPending} onPress={() => removing.mutate()}>
                <Text style={s.buttonText}>{removing.isPending ? "Đang gỡ…" : "Gỡ"}</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

function AddAccount({ theme, s }: { theme: PluginTheme; s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const add = useRpc(accountAddRpc);
  const [draft, setDraft] = useState<{ family: "claude" | "codex"; name: string } | null>(null);
  const adding = useMutation({
    mutationFn: () => add(draft!),
    onSuccess: (r) => {
      setDraft(null);
      toast.show(`Đã tạo tài khoản ở ${r.configDir}. Trang đăng nhập đang mở trên máy tính.`, { variant: "success" });
      void qc.invalidateQueries({ queryKey: ["kmq"] });
    },
    onError: (e) => toast.show(errText(e), { variant: "error" }),
  });
  return (
    <>
      <View style={s.wrap}>
        <ZoneButton label="Claude" icon="Plus" color={ZONE.accounts} onPress={() => setDraft({ family: "claude", name: "" })} s={s} />
        <ZoneButton label="Codex" icon="Plus" color={ZONE.accounts} onPress={() => setDraft({ family: "codex", name: "" })} s={s} />
      </View>
      <Modal title={draft?.family === "codex" ? "Thêm tài khoản Codex" : "Thêm tài khoản Claude"} open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <Modal.Content>
          {draft ? (
            <View style={{ gap: 10 }}>
              <TextInput
                style={s.input}
                value={draft.name}
                onChangeText={(name) => setDraft({ ...draft, name })}
                placeholder={draft.family === "codex" ? "Tên hiện trong Paseo, vd Codex TK2" : "Tên hiện trong Paseo, vd Claude TK3"}
                placeholderTextColor={theme.colors.foregroundMuted}
                accessibilityLabel="Tên tài khoản"
                autoFocus
              />
              <Text style={s.muted}>
                {draft.family === "codex"
                  ? "KMQ tạo thư mục riêng ~/.codex-<tên>, chép config.toml (MCP, cài đặt) và dùng chung skill với Codex chính, thêm provider vào Paseo, rồi mở trang đăng nhập ChatGPT."
                  : "KMQ tạo thư mục riêng ~/.claude-<tên> dùng chung skill, lịch sử chat và plugin với Claude chính, thêm provider vào Paseo, rồi mở trang đăng nhập Claude."}
              </Text>
              <Text style={s.muted}>Trang đăng nhập mở trên trình duyệt của máy tính chạy Paseo, nên bước đăng nhập cần làm ở máy đó.</Text>
              <View style={[s.row, { justifyContent: "flex-end" }]}>
                <Pressable accessibilityRole="button" style={s.ghost} onPress={() => setDraft(null)}>
                  <Text style={s.chipText}>Huỷ</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={s.button} disabled={adding.isPending || !draft.name.trim()} onPress={() => adding.mutate()}>
                  <Text style={s.buttonText}>{adding.isPending ? "Đang tạo…" : "Tạo và đăng nhập"}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>
    </>
  );
}

function Toggle({ label, value, onChange, s }: { label: string; value: boolean; onChange(v: boolean): void; s: Styles }) {
  return (
    <View style={s.wrap}>
      <Text style={[s.text, { flexShrink: 1, minWidth: 200 }]}>{label}</Text>
      {[true, false].map((on) => (
        <Pressable
          key={String(on)}
          accessibilityRole="button"
          accessibilityState={{ selected: value === on }}
          style={[s.chip, value === on ? { backgroundColor: ZONE.accounts, borderColor: ZONE.accounts } : null]}
          onPress={() => onChange(on)}
        >
          <Text style={value === on ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{on ? "Bật" : "Tắt"}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Choice<T extends string>({ label, value, options, onChange, s }: { label: string; value: T; options: [T, string][]; onChange(v: T): void; s: Styles }) {
  return (
    <View style={s.wrap}>
      <Text style={[s.text, { flexShrink: 1, minWidth: 200 }]}>{label}</Text>
      {options.map(([v, text]) => (
        <Pressable
          key={v}
          accessibilityRole="button"
          accessibilityState={{ selected: value === v }}
          style={[s.chip, value === v ? { backgroundColor: ZONE.accounts, borderColor: ZONE.accounts } : null]}
          onPress={() => onChange(v)}
        >
          <Text style={value === v ? [s.chipTextOn, { color: "#fff" }] : s.chipText}>{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** The global Tài khoản tab: which accounts exist, sign-in, adding accounts, and moving chats. */
export function AccountsTab({ theme, compact }: { theme: PluginTheme; compact: boolean }) {
  const s = useStyles(theme, compact);
  const qc = useQueryClient();
  const data = useAccounts();
  const agents = useAgents();
  const cancel = useRpc(accountLoginCancelRpc);
  const saveSettings = useRpc(accountSettingsRpc);
  const put = (d: AccountsOverview) => qc.setQueryData(ACCOUNTS_KEY, d);
  const cancelling = useMutation({ mutationFn: () => cancel({}), onSuccess: put });
  const setting = useMutation({ mutationFn: saveSettings, onSuccess: put });

  const d = data.data;
  if (!d) return <Text style={s.muted}>{data.error ? String(data.error) : "Đang tải…"}</Text>;
  const p = d.pendingLogin;
  const pendingLabel = p ? d.accounts.find((a) => a.id === p.id)?.label : null;
  const rows = agents.data?.agents ?? [];
  const countOn = (id: string) => rows.filter((g) => g.account === id).length;

  return (
    <View style={{ gap: 16 }}>
      {p ? (
        <View style={[s.card, { gap: 6, borderWidth: 1, borderColor: s.c.accent }]}>
          <Text style={s.strong}>Đang đăng nhập {pendingLabel}</Text>
          <Text style={s.text}>
            Trình duyệt trên máy chạy Paseo đã mở trang đăng nhập. Đăng nhập xong ở đó thì thẻ này tự biến mất. Nếu trình duyệt không mở,
            chép link dưới đây và mở trên chính máy đó.
          </Text>
          {p.url ? (
            <Text style={[s.muted, { color: s.c.accent }]} selectable>
              {p.url}
            </Text>
          ) : (
            <Text style={s.muted}>Đang chờ link…</Text>
          )}
          <View style={[s.row, { justifyContent: "flex-end" }]}>
            <Pressable accessibilityRole="button" style={s.ghost} onPress={() => cancelling.mutate()}>
              <Text style={s.chipText}>Huỷ</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <Section
        title="Tài khoản"
        color={ZONE.accounts}
        count={d.accounts.length}
        hint="Mỗi tài khoản là một provider trong Paseo. Thêm tài khoản: KMQ tạo thư mục riêng dùng chung skill với tài khoản chính rồi mở trang đăng nhập trên máy chạy Paseo. Mức dùng và hạn mức xem ở phần usage của Paseo."
        right={<AddAccount theme={theme} s={s} />}
        s={s}
      >
        {d.accounts.map((a) => (
          <AccountRow key={a.id} a={a} all={d.accounts} chats={countOn(a.id)} pending={!!p} s={s} />
        ))}
      </Section>

      <Section
        title="Tự chuyển tài khoản"
        color={ZONE.accounts}
        hint="Chat mới: áp dụng cho chat mới mở và lịch chạy tự động, chat đang có không bị đổi. Chat đang chạy hết limit: Tự chuyển sang tài khoản gói còn room (tối đa 3 lần mỗi 10 phút, không bao giờ tự sang tài khoản API key tính phí); Hỏi trước thì chat dừng và hiện thẻ để bạn chọn, kể cả tài khoản API key (phải bấm xác nhận); Tắt thì chat dừng. Mất đăng nhập thì không tự chuyển; ngay trong chat đó hiện thẻ để bạn chọn tài khoản."
        s={s}
      >
        <Toggle
          label="Chat mới né tài khoản hết limit / chưa đăng nhập"
          value={d.settings.redirectNewAgents}
          onChange={(v) => setting.mutate({ ...d.settings, redirectNewAgents: v })}
          s={s}
        />
        <Choice
          label="Chat đang chạy hết limit"
          value={!d.settings.autoSwitch ? "off" : d.settings.askBeforeSwitch ? "ask" : "auto"}
          options={[
            ["auto", "Tự chuyển"],
            ["ask", "Hỏi trước khi chuyển"],
            ["off", "Tắt"],
          ]}
          onChange={(v) => setting.mutate({ ...d.settings, autoSwitch: v !== "off", askBeforeSwitch: v !== "auto" })}
          s={s}
        />
      </Section>
    </View>
  );
}
