KMQ gom việc quản lý Paseo vào một chỗ. Mở **KMQ** ở sidebar.

- **Project:** bảng mọi project, mỗi project chọn thẻ Đính kèm, Work tree và Vai trò ngay tại chỗ.
- **Tài khoản:** trạng thái đăng nhập, usage 5 giờ / tuần của từng tài khoản Claude, Codex; agent mới tự chuyển sang tài khoản còn room khi tài khoản đang chọn hết limit.
- **Đính kèm:** gom thư mục phụ thành thẻ, gắn thẻ cho project để agent thấy các thư mục đó.
- **Work tree cạnh chat:** bấm nút **Work tree** trên thanh ô nhập của chat (hoặc gõ `/tree`), rồi bấm **Bắt đầu**. Mọi việc làm trong chat, đi **từng mục tiêu một**: chat hỏi mục tiêu quan trọng đầu tiên, đề xuất 2-3 cách thử kèm kiểm công cụ đã đủ chưa, bạn đồng ý thì chạy. Bảng cạnh chat để xem tổng thể, sửa hộp và bấm quyết định.
- **6 loại hộp:** 🎯 Mục tiêu (một câu + "đạt khi"), 🧪 Cách thử (🤖 AI / 🤝 AI + người / 👤 Người), 🚦 Kiểm máy (script đo, server chạy), ⚖️ So (2 bản cạnh concept, bạn bấm **A hơn / B hơn**), 🔒 Đã chốt (bản tốt nhất + công thức, chỉ bạn chốt), ⛔ Tắc (hết hạn mức mà chưa đạt). Chuột phải trên canvas để thêm hộp, kéo nốt để nối dây.
- **Tree gọn, ít dây:** sửa tiếp cùng cách làm là **phiên bản** v2, v3… trong chính hộp 🧪 (không thêm hộp). Mỗi chặng chỉ một ⚖️, các vòng so nằm trong nó; dây A/B → ⚖️ tự vẽ (nét đứt). 🚦 hiện thành huy hiệu ✓/✗ trên 🧪 được kiểm. Cách thử thua hoặc đã loại thì mờ đi, có nút ẩn hẳn. Bấm 🔒 chốt thì chặng tự gọn: 🔒 chỉ còn một dây vào.
- **Tiêu chí do bạn giữ:** chat không tự đổi "đạt khi", hạn mức hay ngưỡng 🚦 đã có; nó chỉ đề xuất (✏️), bạn bấm **Đồng ý / Không** trên bảng. Mỗi lần bạn chê, chat đề xuất thêm dòng 🆕 vào "đạt khi", và điều đo được thì biến thành 🚦 (có sẵn `gates/image/parts_alike.py` so các chi tiết lặp có giống nhau không).
- **Giao việc không chặn:** chat chính giao các cách thử cho chat riêng chạy song song rồi làm tiếp; xong thì nhận tin "📦" kèm bàn giao. Chat được giao không sửa được tree.
- **Chắc bước nào khoá bước đó:** chặng đã 🔒 thì chat không sửa/xoá được, và 🚦 của chặng đã chốt được chạy lại khi làm chặng sau. Thanh chặng trên bảng cho thấy ngay đang tắc ở đâu; mục "Đang chờ bạn" liệt kê chỗ cần bấm A/B, chốt hay tự làm.
- **Bài học:** chat tự ghi 🧪, bạn bấm để chốt thành 📜 luật. Lượt sau chat được nhắc lại.
- **Đi theo tree cho asset mới:** tạo chat mới, bấm **Work tree**, chọn một tree → **Đi theo**. Chat làm asset mới đúng các chặng đã 🔒 (kết quả vào lượt chạy riêng, tree không bị đè), rồi làm tiếp phần chưa chốt. Không phân biệt test/workflow: mọi thứ là work tree, chỉ khác tree nào đã ngon (chạy nhiều lần đạt) và tree nào đang làm.
- **Work tree (tab KMQ):** tổng quan mọi tree, độ ngon (số lượt chạy đạt, chặng yếu), mở chat của tree. **Nhân bản cho loại model khác** giữ hộp, bản chốt và bài học.
- **Tree lưu kèm project:** tree đã gán project được ghi vào `<project>/.kmq/tree/<id>.json`, commit cùng script kiểm máy lên git để máy khác dùng.
- **Mở chat mới:** bảo chat "mở chat mới" hoặc "tiếp tục chat này bên chat mới" là nó mở ngay một tab mới cùng workspace, cùng model; kiểu tiếp tục thì tự kèm bàn giao và các tin gần nhất. Áp dụng cho chat Claude và Codex.
- **Vai trò:** các kiểu phối hợp agent (vd leader giao việc), chọn mặc định hoặc riêng từng project.
- **MCP:** liệt kê và kiểm tra sức khỏe MCP của mọi tài khoản, cài MCP mới bằng một câu nhờ, chia sẻ cấu hình MCP.

Dữ liệu lưu ở `~/.paseo/kmq/`. Thay đổi áp dụng cho agent mở sau đó.
