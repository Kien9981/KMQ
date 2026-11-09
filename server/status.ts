// One small call the sidebar polls: what needs the user's attention right now.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { kmqStatusRpc } from "../shared/accounts";
import { downServers } from "./mcp";

export function contributeStatus(server: PluginServerContext): () => void {
  server.handle(kmqStatusRpc, () => ({ mcpDown: downServers() }));
  return () => {};
}
