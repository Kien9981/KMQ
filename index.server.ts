import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeAccounts } from "./server/accounts";
import { contributeArchitecture } from "./server/architecture";
import { contributeFolders } from "./server/folders";
import { contributeLab } from "./server/lab";
import { contributeMcp } from "./server/mcp";
import { contributeOrchestration } from "./server/orchestration";
import { contributeSkills } from "./server/skills";
import { contributeStatus } from "./server/status";

// Each KMQ module registers its own RPCs and hooks; more modules plug in here.
export default function contribute(server: PluginServerContext) {
  const stops = [
    contributeMcp(server),
    contributeFolders(server),
    contributeOrchestration(server),
    contributeArchitecture(server),
    contributeLab(server),
    contributeAccounts(server),
    contributeSkills(server),
    contributeStatus(server),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
