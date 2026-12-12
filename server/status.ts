// One small call the sidebar polls: what needs the user's attention right now.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { kmqStatusRpc, mcpDismissLostRpc, mcpReconnectRpc } from "../shared/accounts";
import { downServers } from "./mcp";
import { dismiss, longerMcpTimeout, lostChats, onTurnEndedReconnect, reconnect } from "./mcp/lost";

export function contributeStatus(server: PluginServerContext): () => void {
  server.handle(kmqStatusRpc, async (_input, ctx) => {
    let mcpLost: Awaited<ReturnType<typeof lostChats>> = [];
    try {
      mcpLost = await lostChats(ctx.paseo);
    } catch {
      // Agents unavailable: report MCP servers only.
    }
    return { mcpDown: downServers(), mcpLost };
  });
  server.handle(mcpReconnectRpc, async ({ agentId }, ctx) => {
    await reconnect(ctx.paseo, agentId);
    return { ok: true };
  });
  server.handle(mcpDismissLostRpc, async ({ agentId, servers }) => {
    dismiss(agentId, servers);
    return { ok: true };
  });
  const stops = [
    server.addHook("agent.open.before", async (p) => longerMcpTimeout(p)),
    server.addHook("agent.turn.after", async (event, ctx) => onTurnEndedReconnect(event, ctx, () => true)),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
