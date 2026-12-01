// MCP và skill mà dòng tóm tắt của một nhóm nhắc tới, để máy khác (sổ tay mặc định đi theo plugin)
// biết mình thiếu gì: dòng đó vẫn vào chat nhưng kèm lời nhắc, và tab Sổ tay hiện cảnh báo.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { mcpForHandbook } from "../mcp";

export interface Needs {
  mcp: string[];
  /** Tên skill, hoặc "tiền-tố-*" khi tóm tắt viết kiểu "skill blender-*". */
  skills: string[];
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith("."));
  } catch {
    return [];
  }
}

function localSkills(): string[] {
  const roots = [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills"), join(process.env.CODEX_HOME || join(homedir(), ".codex"), "skills")];
  return [...new Set(roots.flatMap(list))];
}

const localMcp = () => mcpForHandbook().map((m) => m.name);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Cả chữ, không dính vào tên dài hơn (blender khác blender-core). */
const mentions = (text: string, name: string) => new RegExp(`(?<![\\w-])${esc(name)}(?![\\w-])`, "i").test(text);

/**
 * Tìm trong dòng tóm tắt. Chỉ nhận tên có thật (MCP/skill trên máy này, hoặc đã ghi từ trước khi
 * tóm tắt vẫn còn nhắc), để chữ thường như "MCP khi cần" không bị hiểu là tên MCP.
 */
export function detectNeeds(summary: string, prev?: Needs): Needs {
  const mcp = [...new Set([...localMcp(), ...(prev?.mcp ?? [])])].filter((n) => mentions(summary, n));
  const named = [...new Set([...localSkills(), ...(prev?.skills ?? []).filter((n) => !n.endsWith("*"))])].filter((n) => mentions(summary, n));
  const wild = [...summary.matchAll(/(?<![\w-])([A-Za-z0-9][\w-]*-)\*/g)].map((m) => `${m[1]}*`);
  return { mcp: mcp.sort(), skills: [...new Set([...named, ...wild])].sort() };
}

/** Thứ nhóm cần mà máy này không có, viết sẵn để hiện ra: "MCP x", "skill y". */
export function missingOf(needs: Needs | undefined): string[] {
  if (!needs) return [];
  const mcp = new Set(localMcp());
  const skills = localSkills();
  const out: string[] = [];
  for (const n of needs.mcp) if (!mcp.has(n)) out.push(`MCP ${n}`);
  for (const n of needs.skills) {
    const ok = n.endsWith("*") ? skills.some((s) => s.startsWith(n.slice(0, -1))) : skills.includes(n);
    if (!ok) out.push(`skill ${n}`);
  }
  return out;
}
