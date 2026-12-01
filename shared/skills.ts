import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * A skill the user made. "local": a folder in ~/.claude/skills. "codex": one only in ~/.agents/skills (Codex).
 * "cloud": made on claude.ai and copied by KMQ into ~/.claude/skills so every account has it.
 */
export const Skill = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  kind: z.enum(["local", "codex", "cloud"]),
  path: z.string(),
  /** For "cloud": the account folders on claude.ai that hold it. */
  accounts: z.number().optional(),
  modified: z.number(),
  /** Usable on the other side too (Codex for a Claude skill, Claude for a Codex one). */
  shared: z.boolean(),
});
export type Skill = z.infer<typeof Skill>;

const Overview = z.object({ skills: z.array(Skill), backups: z.string() });
export type SkillsOverview = z.infer<typeof Overview>;

export const skillsOverviewRpc = defineRpc({ name: "kmq.skills.overview", input: z.object({}), output: Overview });

/** Local/codex: moves the folder to KMQ's backups. Cloud: removes KMQ's copy and stops copying it. */
export const skillDeleteRpc = defineRpc({ name: "kmq.skills.delete", input: z.object({ id: z.string() }), output: Overview });

