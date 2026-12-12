# KMQ

Plugin cho Paseo, quản lý tất cả ở một chỗ:

- **Sổ tay:** hướng dẫn ngắn mọi chat mới đọc trước, chi tiết đọc khi cần.
- **Project:** mỗi project chọn thẻ Đính kèm và Work tree ngay tại chỗ.
- **Tài khoản:** usage của từng tài khoản Claude, Codex; tự chuyển tài khoản khi hết limit.
- **Đính kèm:** gom thư mục phụ thành thẻ để agent thấy.
- **Work tree:** làm việc trong chat theo từng mục tiêu, bảng cạnh chat để bấm A/B và chốt; Paseo báo khi tree đang chờ bạn.
- **Mở chat mới:** bảo chat "mở chat mới" hoặc "tiếp tục bên chat mới".
- **Skill:** Claude và Codex dùng chung skill.
- **MCP:** kiểm sức khoẻ, cài và chia sẻ MCP.
- **Dọn dữ liệu cũ:** nút cuối trang KMQ chuyển file KMQ không còn dùng vào thùng rác.

Chi tiết từng phần: xem `OVERVIEW.md`.

## Cài

Cần Paseo 0.21 trở lên, Git, và quyền xem repo này (được mời vào repo).

```bash
paseo plugin add git:Kien9981/kmq
```

Lần đầu Git có thể mở trình duyệt để đăng nhập GitHub. Cài xong, mở **KMQ** ở sidebar Paseo.

## Cập nhật

```bash
paseo plugin update kmq
```

Hoặc bật tự cập nhật trong **Paseo Cafe**.

## Ghi chú

- KMQ đọc tài khoản và cấu hình MCP trên chính máy bạn. Mỗi người tự đăng nhập tài khoản của mình.
- Dữ liệu của KMQ lưu ở `~/.paseo/kmq/`. Thay đổi áp dụng cho agent mở sau đó.
