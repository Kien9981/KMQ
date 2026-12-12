import type { PluginHookRequests, PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  accountAddRpc,
  accountLoginCancelRpc,
  accountAgentsRpc,
  accountLoginRpc,
  accountMoveAgentRpc,
  chatAuthStateRpc,
  chatSwitchRpc,
  type ChatAuthState,
  accountMoveAllRpc,
  accountRemoveRpc,
  accountShareRpc,
  accountSettingsRpc,
  accountsOverviewRpc,
  type AccountSettings,
  type AccountView,
  type AccountsOverview,
  type AgentRow,
  type LoginState,
  type UsageWindow,
} from "../../shared/accounts";
import { accounts, allProjects, isInside, kmqHome, normalize, providerFamily, readJson, writeJson, type Account } from "../paseo";
import { killTree } from "../mcp/health";
import { addAccount, removeAccount } from "./add";
import { isShared, shareHome } from "./homes";
import { contributeUsage } from "./usage";
import {
  accountOfAgent,
  agentAccounts,
  applyAgentAccount,
  authErrors,
  canHostMovedChats,
  exhausted,
  forgetAgent,
  moveAgent,
  onTurnEnded,
  usesApiGateway,
} from "./switch";

const storePath = join(kmqHome, "accounts.json");
const DEFAULT_SETTINGS: AccountSettings = { redirectNewAgents: true, autoSwitch: true, askBeforeSwitch: true };
const USAGE_TTL_MS = 5 * 60_000;

function settings(): AccountSettings {
  return { ...DEFAULT_SETTINGS, ...readJson<{ settings?: Partial<AccountSettings> }>(storePath, {}).settings };
}

// ---- Reading each account's own files (read-only; tokens are never logged or stored) ----

function isMainClaude(a: Account): boolean {
  return normalize(a.configDir) === normalize(join(homedir(), ".claude"));
}

/** Claude keeps its global config beside ~/.claude for the default login, inside the dir otherwise. */
function claudeGlobalConfig(a: Account): string {
  return isMainClaude(a) ? join(homedir(), ".claude.json") : join(a.configDir, ".claude.json");
}

interface ClaudeOauth {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  subscriptionType?: string;
}

function claudeOauth(a: Account): ClaudeOauth | null {
  return readJson<{ claudeAiOauth?: ClaudeOauth }>(join(a.configDir, ".credentials.json"), {}).claudeAiOauth ?? null;
}

/** When the account's sign-in was last written (0 if never), to tell a fresh login from an old error. */
function credentialsWrittenAt(a: Account): number {
  try {
    return statSync(join(a.configDir, a.family === "codex" ? "auth.json" : ".credentials.json")).mtimeMs;
  } catch {
    return 0;
  }
}

function tokenFresh(o: ClaudeOauth | null): boolean {
  return !!o?.accessToken && !!o.expiresAt && o.expiresAt > Date.now() + 60_000;
}

/** API key or proxy set in the account's settings.json or in Paseo's provider env. */
function claudeUsesApi(a: Account): boolean {
  const env = readJson<{ env?: Record<string, string> }>(join(a.configDir, "settings.json"), {}).env ?? {};
  return !!(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.ANTHROPIC_BASE_URL);
}

function claudeLogin(a: Account): LoginState {
  const o = claudeOauth(a);
  if (o?.accessToken) return tokenFresh(o) || o.refreshToken ? "ok" : "expired";
  return claudeUsesApi(a) ? "api" : "none";
}

function codexAuth(a: Account): { auth_mode?: string; tokens?: unknown; OPENAI_API_KEY?: string | null } {
  return readJson(join(a.configDir, "auth.json"), {});
}

function codexLogin(a: Account): LoginState {
  const auth = codexAuth(a);
  if (auth.tokens) return "ok";
  return auth.OPENAI_API_KEY ? "api" : "none";
}

function countSkills(dir: string): number {
  try {
    return readdirSync(join(dir, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).length;
  } catch {
    return 0;
  }
}

// ---- Usage ----

type Usage = NonNullable<AccountView["usage"]>;
const usageCache = new Map<string, { at: number; usage: Usage }>();
const fetching = new Set<string>();

const CLAUDE_WINDOWS: [string, string][] = [
  ["five_hour", "5 giờ"],
  ["seven_day", "Tuần"],
  ["seven_day_opus", "Tuần · Opus"],
  ["seven_day_sonnet", "Tuần · Sonnet"],
];

function iso(v: unknown): string | null {
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && Number.isFinite(Date.parse(v))) return new Date(v).toISOString();
  return null;
}

function claudeWindows(body: unknown): UsageWindow[] {
  const r = (body ?? {}) as Record<string, { utilization?: unknown; resets_at?: unknown } | null>;
  const out: UsageWindow[] = [];
  for (const [key, label] of CLAUDE_WINDOWS) {
    const w = r[key];
    if (w && typeof w.utilization === "number") out.push({ id: key, label, usedPct: w.utilization, resetsAt: iso(w.resets_at) });
  }
  return out;
}

/** What Claude Code last cached for this account; used while the token is not fresh. */
function claudeCachedUsage(a: Account): Usage | null {
  const cache = readJson<{ cachedUsageUtilization?: { fetchedAtMs?: number; utilization?: unknown } }>(claudeGlobalConfig(a), {})
    .cachedUsageUtilization;
  if (!cache?.fetchedAtMs) return null;
  const windows = claudeWindows(cache.utilization);
  if (windows.length === 0) return null;
  return { windows, fetchedAt: new Date(cache.fetchedAtMs).toISOString(), cached: true, credits: null, error: null };
}

async function claudeLiveUsage(a: Account): Promise<Usage | null> {
  const o = claudeOauth(a);
  if (!tokenFresh(o)) return null;
  const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { Authorization: `Bearer ${o!.accessToken}`, "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" },
    signal: (AbortSignal as unknown as { timeout(ms: number): AbortSignal }).timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { windows: claudeWindows(await res.json()), fetchedAt: new Date().toISOString(), cached: false, credits: null, error: null };
}

/** Newest Codex session log under this home, scanning the last few day folders. */
function newestCodexSession(dir: string): string | null {
  const root = join(dir, "sessions");
  let best: { path: string; at: number } | null = null;
  const walk = (d: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(d).sort().reverse().slice(0, depth < 3 ? 3 : 50);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = join(d, name);
      if (depth < 3) walk(p, depth + 1);
      else if (name.endsWith(".jsonl")) {
        const at = statSync(p).mtimeMs;
        if (!best || at > best.at) best = { path: p, at };
      }
    }
  };
  walk(root, 0);
  return best ? (best as { path: string }).path : null;
}

function codexUsage(a: Account): Usage | null {
  const file = newestCodexSession(a.configDir);
  if (!file) return null;
  const text = readFileSync(file, "utf8");
  const i = text.lastIndexOf('"rate_limits":');
  if (i < 0) return null;
  const line = text.slice(text.lastIndexOf("\n", i) + 1, text.indexOf("\n", i) < 0 ? undefined : text.indexOf("\n", i));
  let rl: Record<string, any> | undefined;
  try {
    const parsed = JSON.parse(line);
    rl = parsed?.payload?.rate_limits ?? parsed?.rate_limits ?? parsed?.payload?.info?.rate_limits;
  } catch {
    return null;
  }
  if (!rl) return null;
  const windows: UsageWindow[] = [];
  for (const slot of ["primary", "secondary"] as const) {
    const w = rl[slot];
    if (!w || typeof w.used_percent !== "number") continue;
    const min = Number(w.window_minutes);
    const label = min === 300 ? "5 giờ" : min === 10080 ? "Tuần" : min ? `${Math.round(min / 60)} giờ` : slot;
    windows.push({ id: slot, label, usedPct: w.used_percent, resetsAt: iso(w.resets_at) });
  }
  const balance = rl.credits?.has_credits ? Number(rl.credits.balance) : NaN;
  return {
    windows,
    fetchedAt: new Date(statSync(file).mtimeMs).toISOString(),
    cached: true,
    credits: Number.isFinite(balance) ? `${Math.round(balance).toLocaleString("vi-VN")} credits` : null,
    error: null,
  };
}

/** Last known usage, refreshed in the background when older than the TTL. */
function usageOf(a: Account, login: LoginState, force: boolean): Usage | null {
  if (a.family === "codex") return codexUsage(a);
  if (login === "api") return null;
  const hit = usageCache.get(a.id);
  if ((force || !hit || Date.now() - hit.at > USAGE_TTL_MS) && !fetching.has(a.id)) {
    fetching.add(a.id);
    void claudeLiveUsage(a)
      .then((u) => u && usageCache.set(a.id, { at: Date.now(), usage: u }))
      .catch((e) => {
        const prev = usageCache.get(a.id)?.usage ?? claudeCachedUsage(a);
        usageCache.set(a.id, { at: Date.now(), usage: { ...(prev ?? { windows: [], fetchedAt: null, cached: true, credits: null }), error: String(e.message ?? e) } });
      })
      .finally(() => fetching.delete(a.id));
  }
  return hit?.usage ?? claudeCachedUsage(a);
}

function atLimit(u: Usage | null): boolean {
  const now = Date.now();
  return !!u?.windows.some((w) => w.usedPct >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > now));
}

function view(a: Account, force = false): AccountView {
  const login = a.family === "claude" ? claudeLogin(a) : codexLogin(a);
  const usage = usageOf(a, login, force);
  const kind = login === "api" ? "api" : "subscription";
  let email: string | null = null;
  let plan: string | null = null;
  if (a.family === "claude") {
    if (kind === "subscription") email = readJson<{ oauthAccount?: { emailAddress?: string } }>(claudeGlobalConfig(a), {}).oauthAccount?.emailAddress ?? null;
    plan = kind === "api" ? "API / proxy" : (claudeOauth(a)?.subscriptionType ?? null);
  } else {
    plan = codexAuth(a).auth_mode === "chatgpt" ? "ChatGPT" : null;
  }
  return {
    id: a.id,
    label: a.label,
    family: a.family,
    configDir: a.configDir,
    kind,
    email,
    plan,
    login,
    usage,
    usable: (login === "ok" || login === "api") && !atLimit(usage) && !((exhausted.get(a.id) ?? 0) > Date.now()),
    skills: countSkills(a.configDir),
    shared: a.family === "claude" ? isMainClaude(a) || isShared(a.configDir) : false,
  };
}

// ---- Sign-in, driven by the CLI's own login command ----

let pending: { id: string; url: string | null; output: string; child: ChildProcess; timer: ReturnType<typeof setTimeout> } | null = null;

function startLogin(id: string): void {
  const a = accounts().find((x) => x.id === id);
  if (!a) throw new Error(`Không có tài khoản ${id}.`);
  if (pending) stopLogin();
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (a.family === "claude") {
    if (isMainClaude(a)) delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = a.configDir;
  } else {
    env.CODEX_HOME = a.configDir;
  }
  const command = a.family === "claude" ? "claude auth login" : "codex login";
  const child = spawn(command, { shell: true, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin?.on("error", () => {});
  const timer = setTimeout(stopLogin, 10 * 60_000);
  pending = { id, url: null, output: "", child, timer };
  const take = (chunk: Buffer) => {
    if (!pending || pending.child !== child) return;
    const text = chunk.toString("utf8").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    pending.output = (pending.output + text).slice(-2000);
    pending.url ??= text.match(/https:\/\/\S+/)?.[0] ?? null;
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  child.on("exit", () => {
    if (pending?.child !== child) return;
    clearTimeout(pending.timer);
    pending = null;
    usageCache.delete(id);
  });
}

function stopLogin(): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  if (pending.child.pid) killTree(pending.child.pid);
  pending = null;
}

function overview(force = false): AccountsOverview {
  return {
    accounts: accounts().map((a) => view(a, force)),
    settings: settings(),
    pendingLogin: pending ? { id: pending.id, url: pending.url, output: pending.output } : null,
  };
}

// ---- New agents skip accounts that can't run them ----

/** Most room left: the lowest of each account's highest window. Subscriptions before API. */
function room(v: AccountView): number {
  const worst = Math.max(0, ...(v.usage?.windows.map((w) => w.usedPct) ?? [0]));
  return (v.kind === "subscription" ? 0 : 1000) + worst;
}

function redirectAgent({ request }: { request: PluginHookRequests["agent.create.before"] }) {
  if (!settings().redirectNewAgents) return;
  const provider = String(request.config.provider);
  const id = provider.split("/")[0];
  if (providerFamily(id) !== "claude") return;
  const all = accounts().filter((a) => a.family === "claude").map((a) => view(a));
  const current = all.find((v) => v.id === id);
  if (!current || current.usable) return;
  const target = all.filter((v) => v.usable && v.id !== id).sort((x, y) => room(x) - room(y))[0];
  if (!target) return;
  const config: Record<string, unknown> = { ...request.config, provider: target.id };
  // A proxy and a subscription name their models differently; let the target pick its own default.
  if (target.kind !== current.kind) delete config.model;
  console.log(`[kmq] agent mới chuyển từ ${current.label} (${current.login}) sang ${target.label}`);
  return { ...request, config: config as unknown as typeof request.config };
}

/** The usable Claude account with most room that a running chat can move to. */
function pickTarget(excludeIds: string[]): Account | undefined {
  const views = accounts()
    .filter((a) => canHostMovedChats(a) && !usesApiGateway(a) && !excludeIds.includes(a.id))
    .map((a) => ({ a, v: view(a) }))
    .filter((x) => x.v.usable);
  return views.sort((x, y) => room(x.v) - room(y.v))[0]?.a;
}

// ---- Chats and the accounts they run on ----

type Paseo = PluginHandlerContext["paseo"];
type Row = AgentRow & { family: string };

/** Every non-archived Claude/Codex chat, with the account it runs on now. */
async function agentRows(paseo: Paseo): Promise<Row[]> {
  const moved = agentAccounts();
  const result = await paseo.agents.list({ page: { limit: 200 } });
  // Forget KMQ's notes about chats that no longer exist.
  if (!result.pageInfo.hasMore) {
    const alive = new Set(result.entries.map((e) => e.agent.id));
    for (const id of new Set([...Object.keys(moved), ...Object.keys(authErrors())])) if (!alive.has(id)) forgetAgent(id);
  }
  const projects = allProjects();
  const projectOf = (cwd: string) => {
    let best: { name: string; path: string } | undefined;
    for (const p of projects) if (cwd && isInside(cwd, p.path) && (!best || p.path.length > best.path.length)) best = p;
    return best?.name ?? null;
  };
  return result.entries
    .map((e) => e.agent)
    .filter((g) => !g.archivedAt)
    .map((g) => ({ g, family: providerFamily(String(g.provider)) }))
    .filter(({ family }) => family === "claude" || family === "codex")
    .map(({ g, family }) => ({
      id: g.id,
      title: g.title ?? "(không tên)",
      cwd: g.cwd ?? "",
      project: projectOf(g.cwd ?? ""),
      updatedAt: g.lastUserMessageAt ?? g.updatedAt ?? null,
      provider: String(g.provider),
      account: accountOfAgent(g.id, String(g.provider), moved),
      movedByKmq: !!moved[g.id],
      status: String(g.status ?? ""),
      family,
    }));
}

const byRecent = (a: Row, b: Row) =>
  Number(a.status === "closed") - Number(b.status === "closed") || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");

/** Accounts that lost their sign-in while chats still use them, unless the user said to leave it. */
/** What the in-chat card needs: the account this chat is on, whether it is still stuck, where it can go. */
async function chatAuthState(paseo: Paseo, agentId: string): Promise<ChatAuthState> {
  const list = accounts();
  const row = (await agentRows(paseo)).find((r) => r.id === agentId);
  const accountId = row?.account ?? "claude";
  const a = list.find((x) => x.id === accountId);
  const v = a ? view(a) : null;
  const signedOut = v?.login === "none" || v?.login === "expired";
  const err = authErrors()[agentId];
  // Signing in again rewrites the credentials, so an error from before that no longer holds.
  const signedInSince = !!a && !signedOut && credentialsWrittenAt(a) > (err?.at ?? Infinity);
  const limitWait = err?.reason === "limit" && err.accountId === accountId;
  const failing = signedOut || limitWait || (err?.accountId === accountId && !signedInSince);
  const reason = !signedOut && limitWait ? "limit" : "auth";
  const targets =
    a && failing && canHostMovedChats(a)
      ? list.filter((t) => t.id !== a.id && canHostMovedChats(t) && view(t).usable).map((t) => ({ id: t.id, label: t.label, paid: usesApiGateway(t) }))
          .sort((x, y) => Number(x.paid) - Number(y.paid))
      : [];
  return { accountId, label: a?.label ?? accountId, family: a?.family ?? "claude", failing, reason, running: row?.status === "running", targets };
}

/** The last thing the user asked in this chat, to send again once it sits on a working account. */
async function lastUserText(paseo: Paseo, agentId: string): Promise<string | null> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 40 });
    for (let i = page.entries.length - 1; i >= 0; i--) {
      const item = page.entries[i]!.item as { type: string; text?: string };
      if (item.type === "user_message" && item.text?.trim()) return item.text;
    }
  } catch {
    // No timeline: the user can type it again.
  }
  return null;
}

async function moveAll(paseo: Paseo, from: string, to: string): Promise<{ moved: number; skipped: number }> {
  const target = accounts().find((x) => x.id === to);
  if (!target || !canHostMovedChats(target)) throw new Error("Tài khoản này chưa dùng chung lịch sử chat, chưa nhận được chat chuyển sang.");
  const rows = (await agentRows(paseo)).filter((r) => r.family === "claude" && r.account === from);
  let moved = 0;
  let skipped = 0;
  for (const r of rows) {
    if (r.status === "running") {
      skipped++;
      continue;
    }
    await moveAgent({ paseo }, r.id, target, null, r.status);
    moved++;
  }
  return { moved, skipped };
}

export function contributeAccounts(server: PluginServerContext): () => void {
  contributeUsage(server);
  server.handle(accountsOverviewRpc, ({ refresh }) => overview(!!refresh));
  server.handle(accountLoginRpc, ({ id }) => {
    startLogin(id);
    return overview();
  });
  server.handle(accountLoginCancelRpc, () => {
    stopLogin();
    return overview();
  });
  server.handle(accountShareRpc, ({ id }) => {
    const a = accounts().find((x) => x.id === id);
    if (!a || a.family !== "claude") throw new Error("Chỉ tài khoản Claude mới dùng chung được.");
    return shareHome(a.configDir);
  });
  server.handle(accountAgentsRpc, async (_input, ctx) => {
    const rows = (await agentRows(ctx.paseo)).filter((r) => r.family === "claude").sort(byRecent);
    return { agents: rows.map(({ family: _f, ...r }) => r) };
  });
  server.handle(accountMoveAgentRpc, async ({ agentId, accountId }, ctx) => {
    const a = accounts().find((x) => x.id === accountId);
    if (!a || !canHostMovedChats(a)) throw new Error("Tài khoản này chưa dùng chung lịch sử chat, chưa nhận được chat chuyển sang.");
    const row = (await agentRows(ctx.paseo)).find((r) => r.id === agentId);
    if (row?.status === "running") throw new Error("Chat đang chạy, chờ xong lượt rồi chuyển.");
    await moveAgent(ctx, agentId, a, null, row?.status);
    return { ok: true };
  });
  server.handle(chatAuthStateRpc, ({ agentId }, ctx) => chatAuthState(ctx.paseo, agentId));
  server.handle(chatSwitchRpc, async ({ agentId, accountId }, ctx) => {
    const a = accounts().find((x) => x.id === accountId);
    if (!a || !canHostMovedChats(a)) throw new Error("Tài khoản này chưa dùng chung lịch sử chat, chưa nhận được chat chuyển sang.");
    const row = (await agentRows(ctx.paseo)).find((r) => r.id === agentId);
    if (row?.status === "running") throw new Error("Chat đang chạy, chờ xong lượt rồi đổi.");
    const text = await lastUserText(ctx.paseo, agentId);
    // A closed chat is reopened too, so it can carry on right away.
    await moveAgent(ctx, agentId, a, text, row?.status === "closed" ? "idle" : row?.status);
    console.log(`[kmq] ${agentId} chuyển sang ${a.label} từ thẻ trong chat${text ? ", gửi lại tin cuối" : ""}.`);
    return { resent: !!text };
  });
  server.handle(accountMoveAllRpc, ({ from, to }, ctx) => moveAll(ctx.paseo, from, to));
  server.handle(accountAddRpc, async ({ family, name }, ctx) => {
    const added = await addAccount(ctx.paseo, family, name);
    startLogin(added.id);
    return added;
  });
  server.handle(accountRemoveRpc, async ({ id }, ctx) => {
    if (pending?.id === id) stopLogin();
    await removeAccount(ctx.paseo, id);
    return overview();
  });
  server.handle(accountSettingsRpc, (next) => {
    const data = readJson<Record<string, unknown>>(storePath, {});
    writeJson(storePath, { ...data, settings: next });
    return overview();
  });
  // Warm the usage cache so the first redirect has numbers.
  const warm = setTimeout(() => void overview(true), 5_000);
  const stops = [
    server.addHook("agent.create.before", async (p) => redirectAgent(p)),
    server.addHook("agent.open.before", async (p) => applyAgentAccount(p)),
    server.addHook("agent.turn.after", async (event, ctx) => onTurnEnded(event, ctx, () => settings(), pickTarget)),
    server.addHook("agent.archive.after", async ({ agent }) => {
      forgetAgent(agent.id);
    }),
  ];
  return () => {
    clearTimeout(warm);
    stopLogin();
    for (const stop of stops) stop();
  };
}
