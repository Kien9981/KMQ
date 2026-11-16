// Workflow thử nghiệm và kiến trúc gọi được trong chat như skill: /kmq-<tên>.
// KMQ ghi SKILL.md vào thư mục skills của mọi tài khoản Claude và Codex. Mỗi bản có file đánh dấu,
// nên KMQ chỉ ghi đè hay xoá những thư mục của chính nó, không đụng skill người dùng tự làm.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accounts, readJson } from "./paseo";
import { mainClaudeDir } from "./accounts/homes";

const MARKER = ".kmq-workflow.json";

interface Marker {
  owner: string;
}

function skillRoots(): string[] {
  const roots = new Map<string, string>();
  const add = (dir: string) => {
    let key = dir;
    try {
      key = realpathSync(dir);
    } catch {
      // Chưa có thư mục: tạo khi ghi.
    }
    roots.set(key.toLowerCase(), dir);
  };
  add(join(mainClaudeDir, "skills"));
  for (const a of accounts()) add(join(a.configDir, "skills"));
  return [...roots.values()];
}

const yaml = (s: string) => JSON.stringify(s.replace(/\s+/g, " ").trim());

/** Ghi (hoặc cập nhật) skill `name` thuộc `owner` vào mọi tài khoản. */
export function writeSkill(owner: string, name: string, description: string, body: string): void {
  const text = `---\nname: ${name}\ndescription: ${yaml(description)}\n---\n\n${body}\n`;
  for (const root of skillRoots()) {
    const dir = join(root, name);
    try {
      if (existsSync(join(dir, "SKILL.md"))) {
        const m = readJson<Marker | null>(join(dir, MARKER), null);
        if (!m || m.owner !== owner) continue; // thư mục của người dùng hoặc của workflow khác
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), text, "utf8");
      writeFileSync(join(dir, MARKER), JSON.stringify({ owner } satisfies Marker), "utf8");
    } catch {
      // Chat đang đọc có thể khoá file trên Windows; lần lưu sau ghi lại.
    }
  }
}

/** Xoá mọi skill của `owner`, trừ tên `keep` (khi đổi tên thì bản cũ bị dọn). */
export function removeSkills(owner: string, keep = ""): void {
  for (const root of skillRoots()) {
    let names: string[] = [];
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name === keep) continue;
      const m = readJson<Marker | null>(join(root, name, MARKER), null);
      if (m?.owner === owner) rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

/** Skill có tên này đã thuộc người khác chưa (để báo trùng tên). */
export function skillTaken(owner: string, name: string): boolean {
  return skillRoots().some((root) => {
    const dir = join(root, name);
    if (!existsSync(join(dir, "SKILL.md"))) return false;
    return readJson<Marker | null>(join(dir, MARKER), null)?.owner !== owner;
  });
}
