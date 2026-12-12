// Mở chat mới / chuyển việc sang chat mới, ổn định ở mọi chat.
// Trước đây chat phải tự đoán: đọc skill paseo, gọi list_profiles, ghép provider cho create_agent…
// nên lúc làm được lúc bảo "không làm được" (create_agent còn mở subagent chứ không phải chat thường).
// KMQ cho mọi chat một tool cố định `kmq_chat_new` + một ghi chú hướng dẫn ngắn trong system prompt.
import type { AgentToolContext, PluginHookRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { setPromptBlock } from "../paseo";

const NOTE_TAG = "kmq-new-chat";
const TOOL = "kmq_chat_new";

export const NEW_CHAT_NOTE = `Mở chat mới / chuyển sang chat mới (KMQ):
- Bạn LÀM ĐƯỢC việc này. Khi người dùng bảo "mở chat mới", "tạo chat mới", "tiếp tục (chat này) bên chat mới", "chuyển sang chat mới", "chat này dài quá, sang chat khác", "giao việc này cho chat khác"… thì GỌI tool \`${TOOL}\` (MCP server paseo; tên đầy đủ trong Claude Code: mcp__paseo__${TOOL}). Nếu chưa thấy tool trong danh sách, tìm nó bằng ToolSearch "${TOOL}" rồi gọi. Không trả lời "không làm được", không bảo người dùng tự mở, không dùng create_agent cho việc này.
- mode "continue" (tiếp tục chat này): viết vào \`prompt\` một BÀN GIAO tự đủ, vì chat mới không thấy chat này: mục tiêu, việc đã xong, đang dở ở đâu, file liên quan (đường dẫn), quyết định và điều người dùng đã dặn, việc làm tiếp ngay. KMQ tự kèm thêm các tin gần nhất của chat này.
- mode "new" (chat mới cho việc khác): \`prompt\` là việc cần làm, nói rõ như người dùng nói. Người dùng chỉ bảo mở chat trống thì để prompt trống.
- Gọi xong: báo người dùng tên chat mới (nằm ở tab mới trong cùng workspace) và dừng, KHÔNG làm tiếp việc đã chuyển ở chat này.`;

type Item = { type: string; text?: string };

/** Vài tin gần nhất của chat cũ, để chat mới không mất ngữ cảnh khi bàn giao viết thiếu. */
async function recentMessages(paseo: AgentToolContext["paseo"], agentId: string): Promise<string> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 60 });
    const lines: string[] = [];
    for (const e of page.entries) {
      const item = e.item as Item;
      if ((item.type !== "user_message" && item.type !== "assistant_message") || !item.text?.trim()) continue;
      const who = item.type === "user_message" ? "Người dùng" : "AI";
      lines.push(`[${who}] ${item.text.trim().slice(0, 1500)}`);
    }
    // Giữ phần cuối, tối đa ~8000 ký tự.
    let out = "";
    for (let i = lines.length - 1; i >= 0 && out.length + lines[i]!.length < 8000; i--) out = `${lines[i]}\n\n${out}`;
    return out.trim();
  } catch {
    return "";
  }
}

const newChatTool = defineAgentTool({
  name: TOOL,
  title: "Mở chat mới",
  description:
    "Mở một CHAT MỚI (tab mới, cùng workspace, cùng model với chat này) rồi trả về ngay. Dùng khi người dùng bảo mở/tạo chat mới, tiếp tục chat này bên chat mới, chuyển sang chat khác, hoặc giao việc cho chat khác. mode \"continue\": prompt là bàn giao tự đủ (mục tiêu, đã xong, đang dở, file, quyết định, việc tiếp theo); KMQ tự kèm các tin gần nhất. mode \"new\": prompt là việc mới (để trống = chat trống).",
  input: z.object({
    mode: z.enum(["continue", "new"]).default("continue").describe("continue = tiếp tục việc của chat này; new = chat mới cho việc khác"),
    prompt: z.string().default("").describe("Tin nhắn đầu tiên gửi chat mới (với continue: bản bàn giao đầy đủ)"),
    title: z.string().default("").describe("Tên chat mới, ngắn"),
  }),
  execute: async ({ mode, prompt, title }, { agent, paseo }) => {
    try {
      const me = paseo.agents.ref(agent.id);
      await me.refresh().catch(() => null);
      const snap = me.current();
      const providerId = snap?.provider ?? agent.provider;
      const provider = snap?.model ? `${providerId}/${snap.model}` : providerId;
      const config = {
        provider,
        ...(snap?.currentModeId ? { modeId: snap.currentModeId } : {}),
        ...(snap?.thinkingOptionId ? { thinkingOptionId: snap.thinkingOptionId } : {}),
      };
      const oldTitle = (snap?.title ?? agent.title ?? "").trim();
      const name = (title.trim() || (mode === "continue" ? `${oldTitle || "Chat"} (tiếp)` : "Chat mới")).slice(0, 80);

      let first = prompt.trim();
      if (mode === "continue") {
        const recent = await recentMessages(paseo, agent.id);
        first = [
          `Đây là chat TIẾP NỐI của chat "${oldTitle || agent.id.slice(0, 8)}" (id ${agent.id}). Người dùng muốn làm tiếp ở đây. Đọc bàn giao rồi làm tiếp ngay, không hỏi lại những gì đã có.`,
          "",
          "## Bàn giao",
          first || "(chat cũ không viết bàn giao, xem các tin gần nhất bên dưới)",
          ...(recent ? ["", "## Các tin gần nhất của chat cũ (để tham khảo)", recent] : []),
        ].join("\n");
      }

      const cwd = snap?.cwd ?? agent.cwd;
      const workspaceId = snap?.workspaceId ?? agent.workspaceId;
      const opts = { config, title: name, ...(first ? { prompt: first } : {}) };
      const created = workspaceId
        ? await paseo.workspaces.ref(workspaceId).agents.create(opts)
        : await paseo.agents.create({ ...opts, cwd });
      return {
        text: `Đã mở chat mới "${name}" (id ${created.id.slice(0, 8)}, ${provider}) ở tab mới trong cùng workspace${first ? ", đã gửi tin đầu tiên" : ""}. Báo người dùng chuyển sang tab đó. Không làm tiếp việc đã chuyển ở chat này.`,
      };
    } catch (e) {
      return { text: `Chưa mở được chat mới: ${e instanceof Error ? e.message : String(e)}. Báo người dùng lỗi này.`, isError: true };
    }
  },
});

function injectTool({ request }: { request: PluginHookRequests["agent.open.before"] }) {
  if (request.purpose !== "interactive") return;
  if (request.tools.some((t) => t.name === TOOL)) return;
  return { ...request, tools: [...request.tools, newChatTool] };
}

function injectNote({ request }: { request: PluginHookRequests["agent.create.before"] }) {
  const config = { ...request.config };
  const next = setPromptBlock(config.systemPrompt, NOTE_TAG, NEW_CHAT_NOTE);
  if (next === (config.systemPrompt ?? "")) return;
  config.systemPrompt = next;
  return { ...request, config };
}

export function contributeChats(server: PluginServerContext): () => void {
  const stops = [server.addHook("agent.open.before", async (p) => injectTool(p)), server.addHook("agent.create.before", async (p) => injectNote(p))];
  return () => {
    for (const stop of stops) stop();
  };
}
