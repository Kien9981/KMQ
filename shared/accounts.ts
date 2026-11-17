import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const LoginState = z.enum(["ok", "expired", "none", "api"]);
export type LoginState = z.infer<typeof LoginState>;

export const UsageWindow = z.object({
  id: z.string(),
  label: z.string(),
  usedPct: z.number(),
  resetsAt: z.string().nullable(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;

export const AccountView = z.object({
  id: z.string(),
  label: z.string(),
  family: z.enum(["claude", "codex"]),
  configDir: z.string(),
  /** subscription: Claude/ChatGPT login; api: API key or proxy in settings.json */
  kind: z.enum(["subscription", "api"]),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  login: LoginState,
  usage: z
    .object({
      windows: z.array(UsageWindow),
      fetchedAt: z.string().nullable(),
      /** true when read from the CLI's own cache rather than asked live */
      cached: z.boolean(),
      credits: z.string().nullable(),
      error: z.string().nullable(),
    })
    .nullable(),
  /** Usable for a new agent right now: signed in and no window at 100%. */
  usable: z.boolean(),
  skills: z.number(),
  /** Skills and chat history shared with ~/.claude (always true for the main login). */
  shared: z.boolean(),
});
export type AccountView = z.infer<typeof AccountView>;

export const AccountSettings = z.object({
  /** Move a new agent off an account that can't run it (signed out or at a limit). */
  redirectNewAgents: z.boolean(),
  /** Move a running Claude chat to another account when the CLI says this one is out. */
  autoSwitch: z.boolean(),
  /** With autoSwitch: show a card in the chat and wait for the user instead of moving on its own. */
  askBeforeSwitch: z.boolean(),
});
export type AccountSettings = z.infer<typeof AccountSettings>;

const Overview = z.object({
  accounts: z.array(AccountView),
  settings: AccountSettings,
  /** A sign-in started from KMQ that is still waiting for the browser. */
  pendingLogin: z.object({ id: z.string(), url: z.string().nullable(), output: z.string() }).nullable(),
});
export type AccountsOverview = z.infer<typeof Overview>;

export const accountsOverviewRpc = defineRpc({
  name: "kmq.accounts.overview",
  input: z.object({ refresh: z.boolean().optional() }),
  output: Overview,
});

export const accountLoginRpc = defineRpc({ name: "kmq.accounts.login", input: z.object({ id: z.string() }), output: Overview });

export const accountLoginCancelRpc = defineRpc({ name: "kmq.accounts.login-cancel", input: z.object({}), output: Overview });

export const accountShareRpc = defineRpc({
  name: "kmq.accounts.share",
  input: z.object({ id: z.string() }),
  output: z.object({ linked: z.array(z.string()), failed: z.array(z.object({ name: z.string(), error: z.string() })), copied: z.number(), kept: z.number(), backup: z.string() }),
});

export const AgentRow = z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  /** Paseo project the chat belongs to, by name. */
  project: z.string().nullable(),
  /** Last activity, ISO. */
  updatedAt: z.string().nullable(),
  provider: z.string(),
  /** Account the chat runs on now (KMQ's choice, else its provider). */
  account: z.string(),
  movedByKmq: z.boolean(),
  status: z.string(),
});
export type AgentRow = z.infer<typeof AgentRow>;

export const accountAgentsRpc = defineRpc({ name: "kmq.accounts.agents", input: z.object({}), output: z.object({ agents: z.array(AgentRow) }) });

export const accountMoveAgentRpc = defineRpc({
  name: "kmq.accounts.move-agent",
  input: z.object({ agentId: z.string(), accountId: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

export const accountSettingsRpc = defineRpc({ name: "kmq.accounts.settings", input: AccountSettings, output: Overview });

export const accountMoveAllRpc = defineRpc({
  name: "kmq.accounts.move-all",
  input: z.object({ from: z.string(), to: z.string() }),
  output: z.object({ moved: z.number(), skipped: z.number() }),
});

/** Adds a Claude or Codex account: its own folder, a Paseo provider, then the CLI's sign-in. */
export const accountAddRpc = defineRpc({
  name: "kmq.accounts.add",
  input: z.object({ family: z.enum(["claude", "codex"]), name: z.string() }),
  output: z.object({ id: z.string(), configDir: z.string() }),
});

/** Removes an added account (never the built-in Claude/Codex). Its folder stays on disk. */
export const accountRemoveRpc = defineRpc({ name: "kmq.accounts.remove", input: z.object({ id: z.string() }), output: Overview });

/** What needs the user now, polled by the sidebar: MCP servers that are down. */
const Status = z.object({
  mcpDown: z.array(z.string()),
  /** Claude chats whose MCP server failed to connect when the session opened. */
  mcpLost: z.array(z.object({ agentId: z.string(), title: z.string(), servers: z.array(z.string()) })),
});
export type KmqStatus = z.infer<typeof Status>;
export const kmqStatusRpc = defineRpc({ name: "kmq.status", input: z.object({}), output: Status });

/** Reopens a chat so the MCP servers it lost start again; history stays. */
export const mcpReconnectRpc = defineRpc({ name: "kmq.mcp.reconnect", input: z.object({ agentId: z.string() }), output: z.object({ ok: z.boolean() }) });

/** Stops warning that this chat lost these MCP servers. */
export const mcpDismissLostRpc = defineRpc({
  name: "kmq.mcp.dismiss-lost",
  input: z.object({ agentId: z.string(), servers: z.array(z.string()) }),
  output: z.object({ ok: z.boolean() }),
});

// ---- Lost sign-in, shown inside the chat itself ----

const AUTH = [
  /^Not logged in\b/i,
  /^Please run \/login\b/i,
  /^Invalid API key\b/i,
  /^OAuth (?:token|session) (?:has )?expired\b/i,
  /^(?:API Error: )?401\b[\s\S]*(?:authentication_error|OAuth|invalid x-api-key)/i,
  /^Failed to authenticate\b/i,
];

/** The CLI saying this account is signed out or its sign-in expired (never a chat that merely talks about it). */
export function isAuthNotice(text: string): boolean {
  const t = text.replace(/^\[System Error\]\s*/, "").trim();
  return t.length < 600 && AUTH.some((re) => re.test(t));
}

const APOS = "['’]";
const LIMIT = [
  new RegExp(`^You${APOS}ve hit your (?:5-hour |session |weekly |Opus |Sonnet |Fable )?limit\\b`, "i"),
  new RegExp(`^You${APOS}ve reached your (?:Fable|Opus|Sonnet|Haiku)(?: [\\w.]{1,10})? limit\\b`, "i"),
  new RegExp(`^You${APOS}re out of (?:usage credits|extra usage)\\b`, "i"),
  /^Claude AI usage limit reached\b/i,
];

/** The CLI's own short "hit your limit" notice, never a chat that merely talks about limits. */
export function isLimitNotice(text: string): boolean {
  const t = text.replace(/^\[System Error\]\s*/, "").trim();
  return t.length < 400 && LIMIT.some((re) => re.test(t));
}

export const ChatAuthState = z.object({
  accountId: z.string(),
  label: z.string(),
  family: z.string(),
  /** The chat still sits on a signed-out account or its last turn failed to sign in. */
  failing: z.boolean(),
  /** Why the chat stopped: lost sign-in, or a usage limit waiting for the user to choose. */
  reason: z.enum(["auth", "limit"]),
  running: z.boolean(),
  /** paid: an API key / gateway account, billed per use; listed last and confirmed before moving. */
  targets: z.array(z.object({ id: z.string(), label: z.string(), paid: z.boolean() })),
});
export type ChatAuthState = z.infer<typeof ChatAuthState>;

export const chatAuthStateRpc = defineRpc({ name: "kmq.chat.auth-state", input: z.object({ agentId: z.string() }), output: ChatAuthState });

/** Moves one chat to another account and sends its last message again so it carries on. */
export const chatSwitchRpc = defineRpc({
  name: "kmq.chat.switch",
  input: z.object({ agentId: z.string(), accountId: z.string() }),
  output: z.object({ resent: z.boolean() }),
});
