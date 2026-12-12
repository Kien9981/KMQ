// Nút "Dọn dữ liệu cũ": chỉ hiện khi KMQ thấy file/thư mục cũ không còn dùng. Bạn tick rồi chuyển vào thùng rác.
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { cleanupScanRpc, cleanupTrashRpc } from "../shared/cleanup";
import type { Styles } from "./styles";
import { ModalActions, ZoneButton } from "./ui";

const KEY = ["kmq", "cleanup"];
const COLOR = "#64748B";

export function mb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CleanupButton({ s }: { s: Styles }) {
  const qc = useQueryClient();
  const toast = useToast();
  const scanRpc = useRpc(cleanupScanRpc);
  const trashRpc = useRpc(cleanupTrashRpc);
  const q = useQuery({ queryKey: KEY, queryFn: () => scanRpc({}), staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const trash = useMutation({
    mutationFn: () => trashRpc({ paths: [...picked] }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, { items: r.items, trash: r.trash });
      setPicked(new Set());
      if (r.failed.length) toast.error(`Không chuyển được ${r.failed.length} mục. Có thể đang được mở ở chỗ khác.`);
      else toast.show(`Đã chuyển ${r.moved} mục vào ${r.trash}. Lấy lại được từ đó nếu cần.`, { variant: "success" });
      if (!r.items.length) setOpen(false);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
  });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const total = items.reduce((n, i) => n + i.bytes, 0);
  const pickedBytes = items.filter((i) => picked.has(i.path)).reduce((n, i) => n + i.bytes, 0);
  const toggle = (p: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  return (
    <View style={[s.row, { justifyContent: "flex-end" }]}>
      <ZoneButton
        label={`Dọn dữ liệu cũ (${mb(total)})`}
        icon="Trash2"
        color={COLOR}
        onPress={() => {
          setPicked(new Set(items.map((i) => i.path)));
          setOpen(true);
        }}
        s={s}
      />
      <Modal title="Dọn dữ liệu cũ của KMQ" open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <Modal.Content>
          <Text style={s.muted}>
            Các mục dưới đây KMQ không còn dùng tới. Chọn mục muốn dọn: chúng được chuyển vào {q.data?.trash ?? "thùng rác"}, không xoá hẳn, lấy lại được nếu cần.
          </Text>
          <View style={{ gap: 6 }}>
            {items.map((i) => {
              const on = picked.has(i.path);
              return (
                <Pressable
                  key={i.path}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(i.path)}
                  style={[s.row, { gap: 8, alignItems: "flex-start", padding: 8, borderRadius: 8, borderWidth: 1, borderColor: on ? COLOR : s.c.border }]}
                >
                  <Text style={{ fontSize: 15 }}>{on ? "☑" : "☐"}</Text>
                  <View style={[s.grow, { gap: 2 }]}>
                    <Text style={s.strong}>
                      {i.label} <Text style={s.muted}>· {mb(i.bytes)}</Text>
                    </Text>
                    <Text style={[s.muted, { fontSize: 12 }]}>{i.why}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          <ModalActions
            onCancel={() => setOpen(false)}
            confirm={picked.size ? `Chuyển ${picked.size} mục (${mb(pickedBytes)}) vào thùng rác` : "Chưa chọn mục nào"}
            disabled={!picked.size}
            busy={trash.isPending}
            danger
            onConfirm={() => trash.mutate()}
            s={s}
          />
        </Modal.Content>
      </Modal>
    </View>
  );
}
