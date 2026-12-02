import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const HealthState = z.enum(["ok", "auth", "down", "unknown", "checking", "skipped"]);
export type HealthState = z.infer<typeof HealthState>;

export const Health = z.object({
  state: HealthState,
  checkedAt: z.string().nullable(),
  ms: z.number().nullable(),
  tools: z.number().nullable(),
  error: z.string().nullable(),
});
export type Health = z.infer<typeof Health>;

/** One MCP server as seen across every account's own config. Secrets never leave the server. */
export const ServerView = z.object({
  name: z.string(),
  transport: z.enum(["stdio", "http", "sse"]),
  /** Command line or URL, for display. */
  target: z.string(),
  /** Accounts whose own CLI config already has this server. */
  accounts: z.array(z.string()),
  /** Accounts that could take this server but don't have it yet. */
  missing: z.array(z.string()),
  /** Only usable inside Codex (needs Codex's own runtime); never injected or checked. */
  codexOnly: z.boolean(),
  /** Turned off in its source config. */
  disabled: z.boolean(),
  /** Why it won't just run on someone else's machine (local files, an app that must run); empty means it will. */
  setup: z.array(z.string()),
  health: Health,
});
export type ServerView = z.infer<typeof ServerView>;

/**
 * What a project gets on top of each account's own MCP servers.
 * "default" follows the global choice; "all" is every working server; "pick" is a hand-picked list.
 */
export const Selection = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }),
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("all") }),
  z.object({ mode: z.literal("pick"), servers: z.array(z.string()) }),
]);
export type Selection = z.infer<typeof Selection>;

export const GlobalSelection = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("all") }),
  z.object({ mode: z.literal("pick"), servers: z.array(z.string()) }),
]);

export const McpSettings = z.object({
  /** Minutes between automatic checks; 0 turns them off. */
  intervalMin: z.number().int().min(0).max(1440),
  /** Tell agents which MCP servers are down so they don't hang waiting on them. */
  warnAgents: z.boolean(),
});
export type McpSettings = z.infer<typeof McpSettings>;

const Overview = z.object({
  servers: z.array(ServerView),
  accounts: z.array(z.object({ id: z.string(), label: z.string(), family: z.string() })),
  defaultSelection: GlobalSelection,
  settings: McpSettings,
  checking: z.boolean(),
});

export const mcpOverviewRpc = defineRpc({ name: "kmq.mcp.overview", input: z.object({}), output: Overview });

export const mcpCheckRpc = defineRpc({
  name: "kmq.mcp.check",
  /** Omit name to check every server. */
  input: z.object({ name: z.string().optional() }),
  output: Overview,
});

export const mcpSetDefaultRpc = defineRpc({
  name: "kmq.mcp.set-default",
  input: z.object({ selection: GlobalSelection }),
  output: Overview,
});

/** Deletes the server from every account's own CLI config (each file is backed up first). */
export const mcpRemoveRpc = defineRpc({
  name: "kmq.mcp.remove",
  input: z.object({ name: z.string() }),
  output: z.object({ removedFrom: z.array(z.string()), backups: z.array(z.string()) }),
});

/** Copies servers into every account's own CLI config that lacks them (each file is backed up first). Omit names for all. */
export const mcpInstallRpc = defineRpc({
  name: "kmq.mcp.install",
  input: z.object({ names: z.array(z.string()).optional() }),
  output: z.object({ installedTo: z.array(z.string()), backups: z.array(z.string()) }),
});

export const mcpSetSettingsRpc = defineRpc({
  name: "kmq.mcp.set-settings",
  input: McpSettings,
  output: Overview,
});

// ---- Share, info, and asking an agent to install ----

/** Writes the servers to a .kmq-mcp.json file in Downloads; secrets are blanked out. */
export const mcpExportRpc = defineRpc({
  name: "kmq.mcp.export",
  input: z.object({ names: z.array(z.string()).min(1), note: z.string().optional() }),
  output: z.object({
    file: z.string(),
    json: z.string(),
    /** The message to paste: a short how-to for people and AI agents, with the JSON inside. */
    chat: z.string(),
    /** "server.KEY" values replaced by a fill-in marker. */
    blanked: z.array(z.string()),
    /** Hand-written MCPs whose source folder goes along: "name: N file từ <dir>". */
    packed: z.array(z.string()),
    /** Files left out of a packed folder because they may hold secrets. */
    skipped: z.array(z.string()),
  }),
});

/** A received MCP file the user can install, found in Downloads or Desktop. */
export const InboxFile = z.object({ path: z.string(), name: z.string(), servers: z.array(z.string()), modifiedAt: z.string() });
export type InboxFile = z.infer<typeof InboxFile>;
export const mcpInboxRpc = defineRpc({ name: "kmq.mcp.inbox", input: z.object({}), output: z.object({ files: z.array(InboxFile) }) });

/** Where a bundle comes from: a file on the Paseo machine, or the text itself. */
const BundleSource = z.object({ file: z.string().optional(), text: z.string().optional() });

export const ImportServer = z.object({
  name: z.string(),
  transport: z.enum(["stdio", "http", "sse"]),
  target: z.string(),
  about: z.string().nullable(),
  /** Where the MCP comes from (npm, PyPI, git, hand-written…), in words. */
  origin: z.string().nullable(),
  /** Already in some account's config: skipped. */
  exists: z.boolean(),
  /** Values the sender blanked out: "KEY". */
  needs: z.array(z.string()),
  warnings: z.array(z.string()),
  /** What KMQ fixes by itself to fit this machine (unpacked source, re-pointed paths, runtime by name). */
  changes: z.array(z.string()),
  /** Still needs setting up on this machine; an agent chat does it after install. */
  setup: z.array(z.string()),
});
export type ImportServer = z.infer<typeof ImportServer>;

export const mcpImportPreviewRpc = defineRpc({
  name: "kmq.mcp.import-preview",
  input: BundleSource,
  output: z.object({ servers: z.array(ImportServer), from: z.string().nullable(), note: z.string().nullable() }),
});

export const mcpImportRpc = defineRpc({
  name: "kmq.mcp.import",
  input: BundleSource.extend({
    names: z.array(z.string()),
    /** "server.KEY" → value, for blanked-out secrets. */
    fill: z.record(z.string(), z.string()),
  }),
  /** agentId: the chat opened to finish setting up servers that need more than a config entry. */
  output: z.object({
    installedTo: z.array(z.string()),
    backups: z.array(z.string()),
    agentId: z.string().nullable(),
    /** The setup chat was needed but could not be opened. */
    setupError: z.string().nullable(),
  }),
});

export const McpAbout = z.object({
  summary: z.string(),
  /** "ai": written by a model from the tool list; "server": the server's own words. */
  source: z.enum(["ai", "server", "none"]),
  server: z.string().nullable(),
  tools: z.array(z.object({ name: z.string(), description: z.string() })),
});
export type McpAbout = z.infer<typeof McpAbout>;

export const mcpAboutRpc = defineRpc({
  name: "kmq.mcp.about",
  input: z.object({ name: z.string(), refresh: z.boolean().optional() }),
  output: McpAbout,
});

/** Opens a chat whose agent finds and installs the MCP the user describes. */
export const mcpAskRpc = defineRpc({
  name: "kmq.mcp.ask",
  /** provider: "account/model", e.g. "claude-tk2/claude-opus-5-5". */
  input: z.object({
    text: z.string().min(2),
    provider: z.string().optional(),
    /** Set when fixing a server that fails its check, instead of installing a new one. */
    fix: z.object({ name: z.string(), error: z.string().nullable() }).optional(),
  }),
  output: z.object({ agentId: z.string() }),
});

/** Accounts and their models, for picking who does the install. */
export const mcpAskOptionsRpc = defineRpc({
  name: "kmq.mcp.ask-options",
  input: z.object({}),
  output: z.object({
    accounts: z.array(z.object({ id: z.string(), label: z.string(), models: z.array(z.object({ id: z.string(), label: z.string() })) })),
  }),
});
