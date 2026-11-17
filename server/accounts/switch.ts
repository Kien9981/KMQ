// Moves a running Claude chat to another account: KMQ remembers which account the agent should
// use, points CLAUDE_CONFIG_DIR at it whenever the session opens, and reopens the session.
// Works because every account shares ~/.claude/projects (see homes.ts), so history follows.
import type { PluginBeforeRequests, PluginHookContext, PluginLifecycleEvents } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { accounts, kmqHome, normalize, providerFamily, readJson, writeJson, type Account } from "../paseo";
import { isShared, mainClaudeDir } from "./homes";
import { isAuthNotice, isLimitNotice } from "../../shared/accounts";

const storePath = join(kmqHome, "accounts.json");

interface Store {
  /** agentId → account id the agent runs on, when KMQ moved it */
  agentAccounts?: Record<string, string>;
  /** agentId → the account whose sign-in failed under it, and when */
  authErrors?: Record<string, { accountId: string; at: number; reason?: "auth" | "limit" }>;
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

export function authErrors(): Record<string, { accountId: string; at: number; reason?: "auth" | "limit" }> {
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

function setAuthError(agentId: string, accountId: string | null, reason: "auth" | "limit" = "auth"): void {
  if (!accountId && authErrors()[agentId] === undefined) return;
  patchStore((d) => {
    const map = { ...(d.authErrors ?? {}) };
    if (accountId) map[agentId] = { accountId, at: Date.now(), reason };
    else delete map[agentId];
    d.authErrors = map;
  });
}

/** An account a chat can move to: Claude, and either the main folder or one that shares it. */
export function canHostMovedChats(a: Account): boolean {
  return a.family === "claude" && (normalize(a.configDir) === normalize(mainClaudeDir) || isShared(a.configDir));
}

/**
 * An account that talks to an API key / gateway (ANTHROPIC_BASE_URL, token or key in its settings)
 * instead of a Claude subscription. It bills per use: never chosen automatically, only when the user
 * picks it on the in-chat card, and its own env is applied in full when the chat opens on it.
 */
const GATEWAY_KEYS = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];

function gatewayEnv(a: Account): Record<string, string> {
  const env = readJson<{ env?: Record<string, unknown> }>(join(a.configDir, "settings.json"), {}).env ?? {};
  return Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string" && v)) as Record<string, string>;
}

export function usesApiGateway(a: Account): boolean {
  const env = gatewayEnv(a);
  return GATEWAY_KEYS.some((k) => !!env[k]);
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
  if (usesApiGateway(a)) {
    // A chat moved from a subscription account may still carry that account's sign-in in its env,
    // which wins over the gateway and gives "401 Invalid bearer token". Use only the gateway's own.
    for (const k of [...GATEWAY_KEYS, "CLAUDE_CODE_OAUTH_TOKEN"]) delete env[k];
    Object.assign(env, gatewayEnv(a));
  }
  return { ...request, env };
}

// ---- Noticing a limit or a lost sign-in ----

export { isAuthNotice, isLimitNotice };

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
  mode: () => { autoSwitch: boolean; askBeforeSwitch: boolean },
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
  const limited = texts.some(isLimitNotice);
  if (event.outcome.kind !== "failed" && !limited) setAuthError(agent.id, null);

  const { autoSwitch, askBeforeSwitch } = mode();
  if (limited && family === "claude") exhausted.set(current, Date.now() + 60 * 60_000);
  if (limited && family === "claude" && autoSwitch && askBeforeSwitch) {
    console.log(`[kmq] ${agent.id} hết limit trên ${current}, chờ người dùng chọn tài khoản.`);
    setAuthError(agent.id, current, "limit");
    return;
  }
  if (!autoSwitch || family !== "claude" || !texts.some(isLimitNotice)) return;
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
