// "Cài cho tôi MCP Photoshop": opens a Claude chat that finds, installs and checks the MCP for every account.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { accounts, kmqHome } from "../paseo";
import { configFiles } from "./install";
import { catalog } from "./sources";

type PaseoApi = PluginHandlerContext["paseo"];

const workDir = join(kmqHome, "mcp-setup");

function prompt(text: string): string {
  const files = configFiles()
    .map((f) => `- ${f.label} (${f.family === "claude" ? "JSON, khoá mcpServers" : "TOML, bảng [mcp_servers.<tên>]"}): ${f.file}`)
    .join("\n");
  const have = catalog().map((e) => e.name).join(", ") || "chưa có";
  return `Người dùng nhờ cài MCP: "${text}"

Bạn cài MCP server cho máy Windows này, qua KMQ (plugin quản lý của Paseo). Làm theo thứ tự:
1. Tìm MCP phù hợp nhất (ưu tiên bản chính thức hoặc được dùng nhiều; xem README trên GitHub/npm/PyPI). Nếu có nhiều lựa chọn đáng cân nhắc, đưa 2-3 lựa chọn đánh số kèm một dòng ưu/nhược rồi DỪNG chờ người dùng chọn số.
2. Trước khi tải hay cài phần mềm (npm, pip, uv, plugin cho app…), nói rõ cài gì, từ đâu, rồi DỪNG chờ người dùng gõ đồng ý. Nếu MCP cần khoá API hay đăng nhập, hỏi người dùng.
3. Thêm MCP vào config của MỌI tài khoản dưới đây. Sao lưu từng file trước khi sửa (chép sang ${join(kmqHome, "backups")} với hậu tố .bak-<thời gian>). Chỉ thêm mục mới, không sửa hay xoá MCP khác:
${files}
4. Kiểm tra server khởi động được (chạy lệnh, gửi initialize và tools/list qua stdio, hoặc gọi URL), rồi báo ngắn: đã cài gì, cho tài khoản nào, có bao nhiêu tool, cần làm gì thêm (vd bật plugin trong app, mở chat mới).

MCP đã có trên máy: ${have}. Nếu trùng cái người dùng muốn thì báo luôn, không cài lại.
Người dùng hay điều khiển từ iPhone: mọi câu hỏi cần trả lời đều đánh số lựa chọn để họ trả lời bằng một số. Trả lời tiếng Việt, ngắn gọn.`;
}

const DEFAULT = "claude/claude-sonnet-5-5";

/** Every account Paseo can run, with the models it offers; accounts whose list fails are left out. */
export async function askOptions(paseo: PaseoApi) {
  const out = await Promise.all(
    accounts().map(async (a) => {
      try {
        const r = (await paseo.providers.listModels(a.id as never)) as { models?: { id?: string; label?: string; name?: string }[] };
        const models = (r.models ?? []).filter((m) => (m as { isSelectable?: boolean }).isSelectable !== false)
          .filter((m) => typeof m.id === "string")
          .map((m) => ({ id: m.id!, label: m.label || m.name || m.id! }));
        return models.length ? { id: a.id, label: a.label, models } : null;
      } catch {
        return null;
      }
    }),
  );
  return { accounts: out.filter((x): x is NonNullable<typeof x> => !!x) };
}

export async function askToInstall(paseo: PaseoApi, text: string, provider = DEFAULT): Promise<{ agentId: string }> {
  mkdirSync(workDir, { recursive: true });
  const agent = await paseo.agents.create({
    cwd: workDir,
    title: `Cài MCP: ${text.slice(0, 60)}`,
    // Paseo wants "provider/model".
    config: { provider: provider.includes("/") ? provider : DEFAULT },
    prompt: prompt(text),
  });
  return { agentId: agent.id };
}
