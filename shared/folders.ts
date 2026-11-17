import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** One folder inside a tag, with the user's rule for agents about it. */
export const TagFolder = z.object({ path: z.string(), rule: z.string() });

/** A folder tag: a named, iconed set of folders that any project can wear. */
export const FolderTag = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  folders: z.array(TagFolder),
});
export type FolderTag = z.infer<typeof FolderTag>;

const Overview = z.object({
  tags: z.array(FolderTag.extend({ missing: z.array(z.string()) })),
  projects: z.array(z.object({ name: z.string(), path: z.string(), tags: z.array(z.string()) })),
});
export type FoldersOverview = z.infer<typeof Overview>;

export const foldersOverviewRpc = defineRpc({ name: "kmq.folders.overview", input: z.object({}), output: Overview });

/** Create (id empty) or replace a tag. */
export const folderTagSaveRpc = defineRpc({
  name: "kmq.folders.save-tag",
  input: z.object({ tag: FolderTag.extend({ id: z.string().optional() }) }),
  output: Overview,
});

export const folderTagDeleteRpc = defineRpc({
  name: "kmq.folders.delete-tag",
  input: z.object({ id: z.string() }),
  output: Overview,
});

export const folderProjectSetRpc = defineRpc({
  name: "kmq.folders.set-project",
  input: z.object({ projectRoot: z.string(), tags: z.array(z.string()) }),
  output: Overview,
});

/** Open the OS folder picker on the host; path is null when cancelled. */
export const folderPickRpc = defineRpc({
  name: "kmq.folders.pick",
  input: z.object({ start: z.string().optional() }),
  output: z.object({ path: z.string().nullable() }),
});
