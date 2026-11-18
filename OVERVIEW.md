KMQ gom việc quản lý Paseo vào một chỗ. Mở **KMQ** ở sidebar.

- **Project:** bảng mọi project, mỗi project chọn thẻ Đính kèm, Kiến trúc và Vai trò ngay tại chỗ.
- **Tài khoản:** trạng thái đăng nhập, usage 5 giờ / tuần của từng tài khoản Claude, Codex; agent mới tự chuyển sang tài khoản còn room khi tài khoản đang chọn hết limit.
- **Đính kèm:** gom thư mục phụ thành thẻ, gắn thẻ cho project để agent thấy các thư mục đó.
- **Kiến trúc:** vẽ quy trình làm asset bằng khối kéo thả (bước agent, cổng kiểm, người duyệt), chạy thử cổng kiểm trên file thật, theo dõi độ tin cậy từng khối, chạy cả quy trình thành một chat. Gắn kiến trúc cho project thì agent mới trong project đó đi theo quy trình.
- **Test tree cạnh chat:** bấm nút **Test tree** trên thanh ô nhập của chat (hoặc gõ `/tree`) để mở bảng bên cạnh, gắn chat với một thử nghiệm. Khi bạn nói trong chat "update … vào test tree", chat tự sửa đúng hộp, luật hoặc tiêu chí, và bảng đổi ngay (có lịch sử để hoàn tác). Hộp kiểm: 🚦 cổng kiểm bằng máy, ⚖️ chấm điểm bởi agent khác, 👤 người duyệt. Bảng "Độ chín" cho biết workflow còn thiếu gì để tự chạy được.
- **Vai trò:** các kiểu phối hợp agent (vd leader giao việc), chọn mặc định hoặc riêng từng project.
- **MCP:** liệt kê và kiểm tra sức khỏe MCP của mọi tài khoản, cài MCP mới bằng một câu nhờ, chia sẻ cấu hình MCP.

Dữ liệu lưu ở `~/.paseo/kmq/`. Thay đổi áp dụng cho agent mở sau đó.
