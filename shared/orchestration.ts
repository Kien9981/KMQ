import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Which agents a style's note goes to. */
export const StyleTarget = z.enum(["claude", "codex", "all"]);
export type StyleTarget = z.infer<typeof StyleTarget>;

/** A way of working together: a note added to new agents' system prompt. */
export const Style = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  target: StyleTarget,
  note: z.string(),
});
export type Style = z.infer<typeof Style>;

/** A project's pick: "default" follows the global default, "none" turns it off, else a style id. */
export const StylePick = z.string();

const Overview = z.object({
  styles: z.array(Style),
  /** Style id for every project that has no pick of its own, or null for none. */
  defaultStyle: z.string().nullable(),
  projects: z.array(z.object({ name: z.string(), path: z.string(), pick: StylePick })),
});
export type OrchestrationOverview = z.infer<typeof Overview>;

export const orchOverviewRpc = defineRpc({ name: "kmq.orch.overview", input: z.object({}), output: Overview });

export const orchSaveStyleRpc = defineRpc({
  name: "kmq.orch.save-style",
  input: z.object({ style: Style.extend({ id: z.string().optional() }) }),
  output: Overview,
});

export const orchDeleteStyleRpc = defineRpc({ name: "kmq.orch.delete-style", input: z.object({ id: z.string() }), output: Overview });

export const orchSetDefaultRpc = defineRpc({
  name: "kmq.orch.set-default",
  input: z.object({ id: z.string().nullable() }),
  output: Overview,
});

export const orchSetProjectRpc = defineRpc({
  name: "kmq.orch.set-project",
  input: z.object({ projectRoot: z.string(), pick: StylePick }),
  output: Overview,
});
