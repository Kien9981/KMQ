import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { kmqStatusRpc } from "../shared/accounts";

export const STATUS_KEY = ["kmq", "status"];

/** What needs the user now: MCP servers that are down. */
export function useStatus() {
  const status = useRpc(kmqStatusRpc);
  return useQuery({ queryKey: STATUS_KEY, queryFn: () => status({}), refetchInterval: 30_000 });
}
