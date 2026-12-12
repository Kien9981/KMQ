// "Dọn dữ liệu cũ": tìm file/thư mục trong ~/.paseo/kmq mà KMQ không còn đọc tới, chuyển vào thùng rác khi bạn chọn.
// Không bao giờ xoá hẳn: Linux dùng thùng rác hệ thống (gio trash), máy khác chuyển vào ~/.paseo/kmq/_thung-rac/<ngày>.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { cleanupScanRpc, cleanupTrashRpc, type CleanupItem } from "../shared/cleanup";
import { kmqHome } from "./paseo";

const DAY = 86_400_000;
const BACKUP_DAYS = 14;
const fallbackTrash = join(kmqHome, "_thung-rac");

function size(p: string): number {
  try {
    const st = lstatSync(p);
    if (!st.isDirectory()) return st.size;
    return readdirSync(p).reduce((n, f) => n + size(join(p, f)), 0);
  } catch {
    return 0;
  }
}

const text = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const list = (p: string) => {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
};

/** Nội dung còn đang dùng: mọi tree (lab.json + file tree trong project) và script kiểm máy ở gốc lab-work. */
function inUseText(): string {
  const lab = text(join(kmqHome, "lab.json"));
  const parts = [lab];
  try {
    const labs = (JSON.parse(lab).labs ?? []) as { id: string; project?: string }[];
    for (const l of labs) if (l.project) parts.push(text(join(l.project, ".kmq", "tree", `${l.id}.json`)));
  } catch {
    /* lab.json hỏng: coi như mọi thứ trong lab-work đang dùng (không đề xuất dọn). */
    return "\u0000all";
  }
  const work = join(kmqHome, "lab-work");
  for (const f of list(work)) if (/\.(sh|py|bat|ps1|json)$/i.test(f)) parts.push(text(join(work, f)));
  return parts.join("\n");
}

function scan(): CleanupItem[] {
  const out: CleanupItem[] = [];
  const add = (path: string, label: string, why: string) => existsSync(path) && out.push({ path, label, why, bytes: size(path) });
  add(join(kmqHome, "architecture.json"), "architecture.json", "Dữ liệu tab Xây dựng kiến trúc cũ, đã thay bằng Work tree.");
  for (const f of list(kmqHome)) if (/^lab\.json\.bak/.test(f)) add(join(kmqHome, f), f, "Bản sao lưu cũ của Work tree.");
  add(join(kmqHome, "lab-runs"), "lab-runs/", "Lượt chạy kiểu cũ, KMQ không còn đọc.");
  const backups = join(kmqHome, "backups");
  const walkBackups = (dir: string, rel: string) => {
    for (const f of list(dir)) {
      const p = join(dir, f);
      let st;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      // Thư mục nhóm (homes, skills…) thì xét từng bản bên trong.
      if (st.isDirectory() && !rel && ["homes", "skills"].includes(f)) walkBackups(p, `${f}/`);
      else if (Date.now() - st.mtimeMs > BACKUP_DAYS * DAY) add(p, `backups/${rel}${f}`, `Bản sao lưu hơn ${BACKUP_DAYS} ngày.`);
    }
  };
  walkBackups(backups, "");
  const used = inUseText();
  if (used !== "\u0000all") {
    const work = join(kmqHome, "lab-work");
    for (const f of list(work)) {
      const p = join(work, f);
      try {
        if (!lstatSync(p).isDirectory()) continue;
      } catch {
        continue;
      }
      // So đúng cả tên (A không bị coi là đang dùng chỉ vì có A2).
      const named = new RegExp(`lab-work(?:/|\\\\\\\\|\\\\)${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[/\\\\"'\\s]|$)`);
      if (!named.test(used)) add(p, `lab-work/${f}/`, "Thư mục làm việc của Work tree mà không tree nào và không script kiểm máy nào còn dùng.");
    }
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

function hasGio(): boolean {
  return process.platform === "linux" && spawnSync("gio", ["help"], { stdio: "ignore" }).status === 0;
}

function toTrash(p: string, gio: boolean, stamp: string): boolean {
  if (gio && spawnSync("gio", ["trash", "--", p], { stdio: "ignore" }).status === 0) return true;
  try {
    const dest = join(fallbackTrash, stamp, p.slice(kmqHome.length + 1).replace(/[\\/]/g, "__"));
    mkdirSync(join(fallbackTrash, stamp), { recursive: true });
    renameSync(p, dest);
    return true;
  } catch {
    return false;
  }
}

const trashName = () => (hasGio() ? "Thùng rác của máy" : fallbackTrash);

export function contributeCleanup(server: PluginServerContext): () => void {
  server.handle(cleanupScanRpc, () => ({ items: scan(), trash: trashName() }));
  server.handle(cleanupTrashRpc, ({ paths }) => {
    const allowed = new Set(scan().map((i) => i.path));
    const gio = hasGio();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    let moved = 0;
    const failed: string[] = [];
    for (const p of paths) {
      if (!allowed.has(p)) continue;
      if (toTrash(p, gio, stamp)) moved++;
      else failed.push(p);
    }
    return { items: scan(), trash: trashName(), moved, failed };
  });
  return () => {};
}
