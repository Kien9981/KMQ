// Usage cards for Codex accounts KMQ manages in their own CODEX_HOME.
// Paseo's built-in Codex source only looks at ~/.codex (and OpenCode/Pi stores) globally,
// so an extra account like ~/.codex-codex-3d-art never shows in the Usage panel. This source
// fills that gap: it reads each extra account's auth.json and asks ChatGPT for its usage.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  windowFromReportedDuration,
  windowFromUsedPct,
  type UsageAccount,
  type UsageReport,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { accounts, normalize, readJson } from "../paseo";

const inputSchema = z.object({ path: z.string().min(1) }).strict();
type Input = z.infer<typeof inputSchema>;

interface CodexAuth {
  tokens?: { access_token?: string; account_id?: string; id_token?: string };
}

interface RateWindow {
  used_percent?: number;
  reset_at?: number;
  limit_window_seconds?: number | null;
}
interface RateLimit {
  primary_window?: RateWindow | null;
  secondary_window?: RateWindow | null;
}
interface UsageResponse {
  plan_type?: string;
  rate_limit?: RateLimit | null;
  additional_rate_limits?: { limit_name?: string; metered_feature?: string; rate_limit?: RateLimit | null }[] | null;
  code_review_rate_limit?: RateLimit | null;
  credits?: { balance?: number | string } | null;
}

function jwt(token: string | undefined): Record<string, any> | null {
  try {
    const part = token?.split(".")[1];
    return part ? JSON.parse(Buffer.from(part, "base64url").toString("utf8")) : null;
  } catch {
    return null;
  }
}

/** Auth files of extra Codex accounts; ~/.codex is already covered by Paseo itself. */
function extraAuthPaths(): string[] {
  const builtIn = new Set([join(homedir(), ".codex"), process.env.CODEX_HOME].filter(Boolean).map((p) => normalize(p!)));
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const a of accounts()) {
    if (a.family !== "codex") continue;
    const dir = normalize(a.configDir);
    if (builtIn.has(dir) || seen.has(dir)) continue;
    seen.add(dir);
    paths.push(join(a.configDir, "auth.json"));
  }
  return paths;
}

async function discover(): Promise<UsageAccount[]> {
  const found: UsageAccount[] = [];
  for (const path of extraAuthPaths()) {
    const tokens = readJson<CodexAuth>(path, {}).tokens;
    if (!tokens?.access_token) continue;
    const access = jwt(tokens.access_token);
    const id = jwt(tokens.id_token);
    const key =
      tokens.account_id ?? access?.["https://api.openai.com/auth"]?.chatgpt_account_id ?? hashAccountKey(path);
    const label: string | undefined =
      access?.["https://api.openai.com/profile"]?.email ?? id?.email ?? undefined;
    found.push({ key: String(key).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128), label, harness: "Codex", input: { path } });
  }
  return found;
}

function windows(rate: RateLimit | null | undefined, scope?: { id: string; label: string }, summary = false): UsageWindow[] {
  if (!rate) return [];
  return (["primary_window", "secondary_window"] as const).flatMap((slot) => {
    const w = rate[slot];
    if (!w) return [];
    const primary = slot === "primary_window";
    return [
      windowFromReportedDuration({
        durationSeconds: w.limit_window_seconds ?? null,
        unknown: {
          id: primary ? "unknown_primary" : "unknown_secondary",
          label: primary ? "Primary limit" : "Secondary limit",
          shortLabel: "",
        },
        scope,
        summary,
        utilizationPct: w.used_percent,
        resetsAt: w.reset_at != null ? new Date(Number(w.reset_at) * 1000).toISOString() : null,
        tone: toneFromUsedPct(w.used_percent),
      }),
    ];
  });
}

async function fetchUsage(raw: unknown): Promise<UsageReport> {
  const { path } = inputSchema.parse(raw) as Input;
  const tokens = readJson<CodexAuth>(path, {}).tokens;
  if (!tokens?.access_token) throw new Error("Tài khoản Codex này chưa đăng nhập");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${tokens.access_token}`,
    Accept: "application/json",
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  };
  if (tokens.account_id) headers["ChatGPT-Account-Id"] = tokens.account_id;
  const res = await fetch("https://chatgpt.com/backend-api/wham/usage", { headers, signal: (AbortSignal as any).timeout(15_000) });
  if (res.status === 401 || res.status === 403) return unavailable({ kind: "rejected", status: res.status, refreshedBy: "codex" });
  if (!res.ok) throw new Error(`Codex usage API returned ${res.status}`);
  const text = await res.text();
  if (text.trim().startsWith("<")) throw new Error("Codex usage API returned HTML");
  const u = JSON.parse(text) as UsageResponse;
  const balance = u.credits?.balance != null ? Number(u.credits.balance) : undefined;
  return {
    status: "available",
    planLabel: u.plan_type,
    windows: [
      ...windows(u.rate_limit, undefined, true),
      ...(u.additional_rate_limits ?? []).flatMap((l) => {
        const ident = l.metered_feature || l.limit_name;
        return ident ? windows(l.rate_limit, { id: `limit:${encodeURIComponent(ident)}`, label: l.limit_name || ident }) : [];
      }),
      ...windows(u.code_review_rate_limit, { id: "code_review", label: "Code review" }),
    ],
    balances:
      balance === undefined || !Number.isFinite(balance)
        ? []
        : [{ id: "credits", label: "Credits", remaining: balance, unit: "credits", tone: balanceToneFromRemaining(balance) }],
    details: [],
  };
}

// ---- Claude: same gap for extra CLAUDE_CONFIG_DIR accounts (claude-tk2…) ----

interface ClaudeOauth {
  accessToken?: string;
  expiresAt?: number;
  subscriptionType?: string;
  rateLimitTier?: string;
}
const CLAUDE_BETA = { Accept: "application/json", "anthropic-beta": "oauth-2025-04-20" };

function claudeOauth(path: string): ClaudeOauth | undefined {
  const o = readJson<{ claudeAiOauth?: ClaudeOauth }>(path, {}).claudeAiOauth;
  return o?.accessToken ? o : undefined;
}

function extraClaudePaths(): string[] {
  const builtIn = new Set([join(homedir(), ".claude"), process.env.CLAUDE_CONFIG_DIR].filter(Boolean).map((p) => normalize(p!)));
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const a of accounts()) {
    if (a.family !== "claude") continue;
    const dir = normalize(a.configDir);
    if (builtIn.has(dir) || seen.has(dir)) continue;
    seen.add(dir);
    paths.push(join(a.configDir, ".credentials.json"));
  }
  return paths;
}

async function discoverClaude(): Promise<UsageAccount[]> {
  const found: UsageAccount[] = [];
  for (const path of extraClaudePaths()) {
    const o = claudeOauth(path);
    if (!o) continue;
    const fallback = { key: hashAccountKey(path), harness: "Claude", input: { path } };
    try {
      const res = await fetch("https://api.anthropic.com/api/oauth/profile", {
        headers: { Authorization: `Bearer ${o.accessToken}`, ...CLAUDE_BETA },
        signal: (AbortSignal as any).timeout(15_000),
      });
      if (!res.ok) {
        found.push(fallback);
        continue;
      }
      const p = (await res.json()) as { account?: { uuid?: string; email?: string }; organization?: { uuid?: string } };
      const key = p.account?.uuid && p.organization?.uuid ? `${p.account.uuid}.${p.organization.uuid}` : fallback.key;
      found.push({ ...fallback, key, label: p.account?.email });
    } catch {
      found.push(fallback);
    }
  }
  return found;
}

async function fetchClaude(raw: unknown): Promise<UsageReport> {
  const { path } = inputSchema.parse(raw) as Input;
  const o = claudeOauth(path);
  if (!o) throw new Error("Tài khoản Claude này chưa đăng nhập");
  if (o.expiresAt !== undefined && o.expiresAt <= Date.now())
    return unavailable({ kind: "expired", expiresAt: new Date(o.expiresAt).toISOString(), refreshedBy: "claude" });
  const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { Authorization: `Bearer ${o.accessToken}`, ...CLAUDE_BETA },
    signal: (AbortSignal as any).timeout(15_000),
  });
  if (res.status === 401 || res.status === 403) return unavailable({ kind: "rejected", status: res.status, refreshedBy: "claude" });
  if (res.status === 429) throw new Error("Claude đang giới hạn tần suất, thử lại sau.");
  if (!res.ok) throw new Error(`Claude usage API returned ${res.status}`);
  type W = { utilization?: number; resets_at?: string | null } | null | undefined;
  const r = (await res.json()) as {
    five_hour?: W;
    seven_day?: W;
    limits?: { kind?: string; percent?: number | null; resets_at?: string | null; scope?: any }[] | null;
    extra_usage?: { is_enabled?: boolean } | null;
  };
  const win = (w: W, id: string, label: string, shortLabel: string, summary = false): UsageWindow[] =>
    w && w.utilization != null
      ? [windowFromUsedPct({ id, label, shortLabel, summary, utilizationPct: Number(w.utilization), resetsAt: w.resets_at ?? null, tone: toneFromUsedPct(Number(w.utilization)) })]
      : [];
  const scoped = (r.limits ?? []).flatMap((l) => {
    if (l.kind !== "weekly_scoped") return [];
    const s = l.scope?.model ?? l.scope?.surface;
    const name: string | undefined = s?.display_name || s?.id;
    if (!name) return [];
    const pct = l.percent == null ? null : Number(l.percent);
    return [
      windowFromUsedPct({
        id: `weekly_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        label: `Weekly · ${name}`,
        shortLabel: `wk ${name}`,
        utilizationPct: pct,
        resetsAt: l.resets_at ?? null,
        tone: toneFromUsedPct(pct),
      }),
    ];
  });
  const plan = o.subscriptionType
    ? o.subscriptionType[0].toUpperCase() + o.subscriptionType.slice(1) + (o.rateLimitTier ? ` ${o.rateLimitTier.split("_").pop()}` : "")
    : undefined;
  return {
    status: "available",
    planLabel: plan,
    windows: [...win(r.five_hour, "five_hour", "Session", "5h", true), ...win(r.seven_day, "weekly", "Weekly", "wk", true), ...scoped],
    balances: [],
    details:
      r.extra_usage?.is_enabled === undefined
        ? []
        : [{ id: "extra_usage", label: "Extra usage", value: r.extra_usage.is_enabled ? "Enabled" : "Disabled" }],
  };
}

export function contributeUsage(server: PluginServerContext): void {
  server.registerUsageSource({
    id: "kmq-codex",
    label: "Codex",
    input: inputSchema,
    discover: async (scope) => (scope.kind === "global" ? discover() : []),
    fetch: fetchUsage,
  });
  server.registerUsageSource({
    id: "kmq-claude",
    label: "Claude",
    input: inputSchema,
    discover: async (scope) => (scope.kind === "global" ? discoverClaude() : []),
    fetch: fetchClaude,
  });
}
