// "Cài cho tôi MCP Photoshop": opens a Claude chat that finds, installs and checks the MCP for every account.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { accounts, kmqHome } from "../paseo";
import { configFiles } from "./install";
import type { SetupJob } from "./share";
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

function fixPrompt(name: string, error: string | null): string {
  const files = configFiles()
    .map((f) => `- ${f.label} (${f.family === "claude" ? "JSON, khoá mcpServers" : "TOML, bảng [mcp_servers.<tên>]"}): ${f.file}`)
    .join("\n");
  const entry = catalog().find((e) => e.name === name);
  return `MCP server "${name}" trên máy Windows này đang lỗi khi KMQ (plugin quản lý của Paseo) kiểm tra.
Lỗi: ${error ?? "không rõ"}
Config hiện tại: ${entry ? JSON.stringify(entry.config, null, 2) : "không tìm thấy"}

Config của các tài khoản:
${files}

Làm theo thứ tự:
1. Tự chẩn đoán: chạy thử đúng lệnh trong config, xem lệnh/đường dẫn có tồn tại không (where, Test-Path), thiếu runtime (node, uv, python), sai phiên bản, thiếu biến môi trường, app đi kèm (vd Blender, Unity) chưa mở hoặc chưa bật add-on/plugin.
2. Báo ngắn nguyên nhân. Trước khi tải hay cài phần mềm, nói rõ cài gì, từ đâu, rồi DỪNG chờ người dùng gõ đồng ý. Việc người dùng phải tự làm trong app (bật add-on, bấm Connect…) thì hướng dẫn từng bước đánh số.
3. Nếu phải sửa config: sao lưu file trước (chép sang ${join(kmqHome, "backups")} với hậu tố .bak-<thời gian>), chỉ sửa mục "${name}", sửa ở mọi tài khoản có mục này.
4. Kiểm tra lại: gửi initialize và tools/list qua stdio (hoặc gọi URL), báo đã chạy chưa và có bao nhiêu tool.
Người dùng hay điều khiển từ iPhone: câu hỏi nào cũng đánh số lựa chọn. Trả lời tiếng Việt, ngắn gọn.`;
}

const NL = "\n";

function setupPrompt(job: SetupJob): string {
  const files = configFiles()
    .map((f) => `- ${f.label} (${f.family === "claude" ? "JSON, khoá mcpServers" : "TOML, bảng [mcp_servers.<tên>]"}): ${f.file}`)
    .join(NL);
  const list = job.servers
    .map(
      (x) => `### ${x.name}${x.about ? NL + x.about : ""}
Config gốc trên máy người gửi (đã điền khoá người nhận nhập, nếu có):
${JSON.stringify(x.config, null, 2)}
Còn thiếu trên máy này:
${x.reasons.map((r) => `- ${r}`).join(NL)}`,
    )
    .join(NL + NL);
  return `Người dùng vừa nhập MCP từ file người khác gửi${job.from ? ` (máy ${job.from})` : ""}. KMQ (plugin quản lý của Paseo) đã chép config vào mọi tài khoản, nhưng các MCP dưới đây cần cài thêm mới chạy được trên máy Windows này.
${job.note ? `${NL}Ghi chú của người gửi:${NL}${job.note}${NL}` : ""}
${list}

Config của các tài khoản:
${files}

Làm theo thứ tự, từng MCP một:
1. Đoán ra đây là MCP gì (tên, đường dẫn, gói, README trên GitHub/npm/PyPI) và cần gì: mã nguồn/script, runtime (node, uv, python), app đi kèm (vd Blender, Unity, Substance Painter) và add-on/plugin của app đó.
2. Kiểm tra máy này đã có gì (where, Test-Path, tìm app đã cài). Báo ngắn còn thiếu gì. Trước khi tải hay cài phần mềm, nói rõ cài gì, từ đâu, rồi DỪNG chờ người dùng gõ đồng ý. Việc người dùng phải tự làm trong app (bật add-on, bấm Connect…) thì hướng dẫn từng bước đánh số.
3. Sửa config cho đúng máy này (đường dẫn mới…). Sao lưu file trước (chép sang ${join(kmqHome, "backups")} với hậu tố .bak-<thời gian>), chỉ sửa mục của MCP đó, sửa ở mọi tài khoản có mục này. Không sửa hay xoá MCP khác.
4. Kiểm tra: gửi initialize và tools/list qua stdio (hoặc gọi URL), báo đã chạy chưa và có bao nhiêu tool.
Người dùng có thể không rành kỹ thuật và hay điều khiển từ iPhone: câu hỏi nào cũng đánh số lựa chọn. Trả lời tiếng Việt, ngắn gọn.`;
}

const DEFAULT = "claude/claude-sonnet-5-5";

/** After importing a bundle: a chat that sets up what the config alone can't (local files, apps, add-ons). */
export async function askToSetup(paseo: PaseoApi, job: SetupJob, provider = DEFAULT): Promise<{ agentId: string }> {
  mkdirSync(workDir, { recursive: true });
  const agent = await paseo.agents.create({
    cwd: workDir,
    title: `Cài MCP: ${job.servers.map((x) => x.name).join(", ").slice(0, 60)}`,
    config: { provider },
    prompt: setupPrompt(job),
  });
  return { agentId: agent.id };
}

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

export async function askToInstall(
  paseo: PaseoApi,
  text: string,
  provider = DEFAULT,
  fix?: { name: string; error: string | null },
): Promise<{ agentId: string }> {
  mkdirSync(workDir, { recursive: true });
  const agent = await paseo.agents.create({
    cwd: workDir,
    title: fix ? `Sửa MCP: ${fix.name}` : `Cài MCP: ${text.slice(0, 60)}`,
    // Paseo wants "provider/model".
    config: { provider: provider.includes("/") ? provider : DEFAULT },
    prompt: fix ? fixPrompt(fix.name, fix.error) : prompt(text),
  });
  return { agentId: agent.id };
}
