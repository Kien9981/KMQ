// Moves a running Claude chat to another account: KMQ remembers which account the agent should
// use, points CLAUDE_CONFIG_DIR at it whenever the session opens, and reopens the session.
// Works because every account shares ~/.claude/projects (see homes.ts), so history follows.
import type { PluginBeforeRequests, PluginHookContext, PluginLifecycleEvents } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { accounts, kmqHome, normalize, providerFamily, readJson, writeJson, type Account } from "../paseo";
import { isShared, mainClaudeDir } from "./homes";
import { isAuthNotice } from "../../shared/accounts";

const storePath = join(kmqHome, "accounts.json");

interface Store {
  /** agentId → account id the agent runs on, when KMQ moved it */
  agentAccounts?: Record<string, string>;
  /** agentId → the account whose sign-in failed under it, and when */
  authErrors?: Record<string, { accountId: string; at: number }>;
  /** accountId → when the user chose to leave its alert alone */
  dismissed?: Record<string, number>;
}

function store(): Store & Record<string, unknown> {
  return readJson<Store & Record<string, unknown>>(storePath, {});
}

function patchStore(fn: (d: Store) => void): void {
  const data = store();
  fn(data);
  writeJson(storePath, data);
}

export function agentAccounts(): Record<string, string> {
  return store().agentAccounts ?? {};
}

export function authErrors(): Record<string, { accountId: string; at: number }> {
  return store().authErrors ?? {};
}

function setAgentAccount(agentId: string, accountId: string | null): void {
  if (!accountId && agentAccounts()[agentId] === undefined) return;
  patchStore((d) => {
    const map = { ...(d.agentAccounts ?? {}) };
    if (accountId) map[agentId] = accountId;
    else delete map[agentId];
    d.agentAccounts = map;
  });
}

function setAuthError(agentId: string, accountId: string | null): void {
  if (!accountId && authErrors()[agentId] === undefined) return;
  patchStore((d) => {
    const map = { ...(d.authErrors ?? {}) };
    if (accountId) map[agentId] = { accountId, at: Date.now() };
    else delete map[agentId];
    d.authErrors = map;
  });
}

/** An account a chat can move to: Claude, and either the main folder or one that shares it. */
export function canHostMovedChats(a: Account): boolean {
  return a.family === "claude" && (normalize(a.configDir) === normalize(mainClaudeDir) || isShared(a.configDir));
}

/** The account a chat runs on now: KMQ's choice, else the one it was opened with. */
export function accountOfAgent(agentId: string, provider: string, moved = agentAccounts()): string {
  return moved[agentId] ?? String(provider).split("/")[0];
}

/** session_open: run the agent on the account KMQ chose for it. */
export function applyAgentAccount({ request }: { request: PluginBeforeRequests["agent.session_open"] }) {
  if (providerFamily(request.provider) !== "claude") return;
  const id = agentAccounts()[request.agentId];
  const a = id ? accounts().find((x) => x.id === id) : undefined;
  if (!a || !canHostMovedChats(a)) return;
  const env = { ...request.env };
  if (normalize(a.configDir) === normalize(mainClaudeDir)) {
    // The default login reads ~/.claude.json, which only applies when CLAUDE_CONFIG_DIR is unset.
    delete env.CLAUDE_CONFIG_DIR;
  } else {
    env.CLAUDE_CONFIG_DIR = a.configDir;
  }
  return { ...request, env };
}

// ---- Noticing a limit or a lost sign-in ----

const APOS = "['’]";
const LIMIT = [
  new RegExp(`^You${APOS}ve hit your (?:5-hour |session |weekly |Opus |Sonnet |Fable )?limit\\b`, "i"),
  new RegExp(`^You${APOS}ve reached your (?:Fable|Opus|Sonnet|Haiku)(?: [\\w.]{1,10})? limit\\b`, "i"),
  new RegExp(`^You${APOS}re out of (?:usage credits|extra usage)\\b`, "i"),
  /^Claude AI usage limit reached\b/i,
];


function clean(text: string): string {
  return text.replace(/^\[System Error\]\s*/, "").trim();
}

/** Only the CLI's own short notice counts, never a chat that merely talks about limits. */
export function isLimitNotice(text: string): boolean {
  const t = clean(text);
  return t.length < 400 && LIMIT.some((re) => re.test(t));
}

export { isAuthNotice };

// ---- Switching ----

const recent = new Map<string, number[]>();
const MAX_SWITCHES = 3;
const WINDOW_MS = 10 * 60_000;
/** Accounts that just hit a limit, until when. Usage numbers can lag behind the CLI. */
export const exhausted = new Map<string, number>();

export type Pick = (excludeIds: string[]) => Account | undefined;

/**
 * Points the chat at another account. An open session is reopened so the new account takes
 * effect now; a closed one simply opens on it next time.
 */
export async function moveAgent(
  ctx: PluginHookContext | { paseo: PluginHookContext["paseo"] },
  agentId: string,
  target: Account,
  note: string | null,
  status?: string,
): Promise<void> {
  setAgentAccount(agentId, target.id);
  setAuthError(agentId, null);
  if (status === "closed") return;
  const ref = ctx.paseo.agents.ref(agentId);
  await ref.reload();
  if (note) await ref.send(note);
}

export function forgetAgent(agentId: string): void {
  setAgentAccount(agentId, null);
  setAuthError(agentId, null);
}

async function lastTexts(event: PluginLifecycleEvents["agent.turn_ended"], ctx: PluginHookContext): Promise<string[]> {
  const texts: string[] = [];
  if (event.outcome.kind === "failed") texts.push(event.outcome.error.message);
  try {
    const page = await ctx.paseo.agents.ref(event.agent.id).timeline.refetch({ direction: "tail", limit: 6 });
    for (const entry of page.entries) {
      const item = entry.item as { type: string; text?: string; message?: string };
      if (item.type === "assistant_message" && item.text) texts.push(item.text);
      if ((item.type === "error" || item.type === "notification") && item.message) texts.push(item.message);
    }
  } catch {
    // Timeline unavailable: fall back to the outcome alone.
  }
  return texts;
}

/**
 * turn_ended. A limit: move the chat to the account with most room and carry on (when allowed).
 * A lost sign-in: never move on its own; remember it so KMQ asks the user what to do.
 */
export async function onTurnEnded(
  event: PluginLifecycleEvents["agent.turn_ended"],
  ctx: PluginHookContext,
  enabled: () => boolean,
  pick: Pick,
): Promise<void> {
  const agent = event.agent;
  const family = providerFamily(String(agent.provider));
  if (family !== "claude" && family !== "codex") return;
  const current = accountOfAgent(agent.id, String(agent.provider));
  const texts = await lastTexts(event, ctx);

  if (texts.some(isAuthNotice)) {
    console.log(`[kmq] ${agent.id} lỗi đăng nhập trên ${current}, chờ người dùng chọn.`);
    setAuthError(agent.id, current);
    return;
  }
  if (event.outcome.kind !== "failed") setAuthError(agent.id, null);

  if (!enabled() || family !== "claude" || !texts.some(isLimitNotice)) return;
  exhausted.set(current, Date.now() + 60 * 60_000);
  const times = (recent.get(agent.id) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  if (times.length >= MAX_SWITCHES) {
    console.log(`[kmq] ${agent.id} đã đổi tài khoản ${times.length} lần trong 10 phút, dừng tự đổi.`);
    return;
  }
  const target = pick([current]);
  if (!target) {
    console.log(`[kmq] ${agent.id} hết limit nhưng không còn tài khoản Claude nào dùng được.`);
    return;
  }
  recent.set(agent.id, [...times, Date.now()]);
  const from = accounts().find((a) => a.id === current)?.label ?? current;
  console.log(`[kmq] ${agent.id} hết limit trên ${from}, chuyển sang ${target.label}`);
  await moveAgent(
    ctx,
    agent.id,
    target,
    `[KMQ] Tài khoản ${from} vừa hết limit, cuộc chat đã được chuyển sang ${target.label}. Hãy tiếp tục đúng phần việc đang làm dở.`,
  );
}
