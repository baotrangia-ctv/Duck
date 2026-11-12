# Deadline Extraction Policy

## Nguyên tắc chung
- Deadline phải được trả về dưới dạng ngày chính xác theo định dạng MM/DD/YYYY.
- Dùng nội dung tin nhắn kết hợp với reference date được cung cấp theo múi giờ Asia/Ho_Chi_Minh; mọi phép cộng/trừ ngày đều tính theo reference date đó, không dùng ngày hệ thống khác.
- Thời gian trong ngày (giờ, buổi sáng/trưa/chiều/tối/đêm) không cần giữ lại trong Sheet, chỉ giữ phần ngày. Biểu thức có mốc giờ (ví dụ "4h chiều nay", "9h sáng mai") chỉ dùng để xác định NGÀY được neo tới ("nay"/"mai"), bỏ phần giờ khi trả kết quả.
- Khi tin nhắn nêu nhiều mốc thời gian, ưu tiên mốc được gắn nhãn deadline rõ ràng (theo sau/trước các từ như "deadline", "hạn chót", "hạn hoàn thành", "due date", "trước", "hoàn thành/hoàn tất vào ngày", "vào ngày") hơn các ngày xuất hiện ngẫu nhiên khác trong câu.
- Nếu tin nhắn nêu một khoảng ngày (ví dụ "từ ngày 20 đến 25/9", "20-25/9"), dùng ngày kết thúc của khoảng làm deadline.
- Nếu không tìm thấy deadline rõ ràng, trước tiên dùng Priority đã extract để suy ra deadline theo `TASK_PRIORITY_POLICY.md`. Nếu Priority cũng không xác định được, dùng Priority P2 và deadline mặc định là 7 ngày lịch sau reference date. Không hỏi lại.

## Biểu thức có giờ không cần prefix
- Nhận diện giờ đứng trần trong câu giao việc, kể cả khi không có "deadline", "trước" hoặc "hạn": "6h chiều nay", "9h sáng mai", "lúc 6h tối mai", "đến 17h hôm nay".
- Cũng nhận diện buổi đứng trần như "chiều nay", "sáng mai", cùng các mốc "cuối ngày", "EOD" và "COB". Chỉ dùng giờ/buổi để xác định ngày; trả ngày, không trả giờ.
- "đêm nay" và "tối nay" luôn neo vào ngày reference hiện tại, kể cả khi message tới sau 00:00.

## Ngày tuyệt đối / một phần
- Định dạng số có năm (18/9/2026, 18-9-2026, 18.9.2026...): giữ nguyên, chuẩn hoá về MM/DD/YYYY.
- Định dạng số không có năm (18/9, 18-9): đây là mốc mơ hồ về năm, không phải cụm chỉ hướng thời gian. Nếu ngày đó đã qua trong năm hiện tại, dùng năm kế tiếp gần nhất còn ở tương lai; nếu chưa qua, dùng năm hiện tại.
- Ngày viết bằng chữ ("18 tháng 9", "ngày 18 tháng 9 năm 2026", "September 18", "18th of September") áp dụng đúng quy tắc như định dạng số: có năm thì giữ nguyên, không có năm thì suy ra năm gần nhất còn ở tương lai.
- "ngày 18" hoặc "18" đứng một mình (không kèm tháng) là mốc mơ hồ tương tự: dùng lần xuất hiện gần nhất của ngày 18, tính NGHIÊM NGẶT sau ngày tin nhắn. Nếu ngày 18 của tháng hiện tại đã qua hoặc trùng ngày tin nhắn, chuyển sang ngày 18 của tháng kế tiếp.

## Cụm ngày tương đối chỉ hướng rõ ràng
Các cụm dưới đây có từ chỉ hướng tường minh (nay/mai/kia/qua, này/sau/trước) nên PHẢI suy ra đúng ngày lịch tương ứng, kể cả khi rơi vào quá khứ — không mặc định đẩy về tương lai và không trả null chỉ vì đó là ngày đã qua (task có thể đang bị quá hạn, Task Priority Policy sẽ tự đánh dấu P0 cho trường hợp này).
- hôm nay / nay / today → reference date.
- ngày mai / mai / tomorrow / tmr → reference date + 1.
- ngày kia / day after tomorrow → reference date + 2.
- hôm qua / yesterday → reference date − 1.
- hôm kia / day before yesterday → reference date − 2.

## Thứ trong tuần
Một tuần được tính từ Thứ Hai đến Chủ Nhật.
- "thứ X" không kèm định ngữ tuần: mốc mơ hồ, dùng lần xuất hiện gần nhất của thứ X tính NGHIÊM NGẶT sau ngày tin nhắn (nếu trùng thứ X của hôm nay thì lấy tuần sau).
- "thứ X tuần này": thứ X trong tuần chứa ngày tin nhắn.
- "thứ X tuần sau" / "thứ X tuần tới": thứ X của tuần kế tiếp ngay sau tuần chứa ngày tin nhắn.
- "thứ X tuần sau nữa" / "thứ X của hai tuần tới": thứ X của tuần thứ hai kể từ tuần chứa ngày tin nhắn (bỏ qua một tuần ở giữa).
- "thứ X tuần trước": thứ X của tuần liền trước tuần chứa ngày tin nhắn (kết quả có thể là quá khứ, giữ nguyên theo nguyên tắc ở mục trên).

## Biểu thức theo tuần (không kèm thứ)

Một "ngày làm việc hợp lệ" là ngày từ Thứ Hai đến Thứ Sáu và không nằm trong danh sách ngày nghỉ được cấu hình ở `HOLIDAY_DATES`. Khi một quy tắc bên dưới trước đây dùng Thứ Sáu làm ngày đại diện, phải chọn ngày làm việc hợp lệ cuối cùng của tuần tương ứng, duyệt lùi từ Chủ Nhật về Thứ Hai.

- "tuần sau" / "trong tuần sau" / "tuần tới" / "trong tuần tới": ngày làm việc hợp lệ cuối cùng của tuần kế tiếp.
- "trong tuần này": ngày làm việc hợp lệ cuối cùng của tuần chứa ngày tin nhắn.
- "trong tuần trước": ngày làm việc hợp lệ cuối cùng của tuần liền trước.
- "tuần sau nữa" / "trong hai tuần tới": ngày làm việc hợp lệ cuối cùng của tuần thứ hai kể từ tuần chứa ngày tin nhắn.
- "đầu tuần (này/sau/trước)": Thứ Hai của tuần tương ứng.
- "giữa tuần (này/sau/trước)": Thứ Tư của tuần tương ứng.
- "cuối tuần (này/sau/trước)" mang nghĩa ngày nghỉ: Chủ Nhật của tuần tương ứng.

## Biểu thức theo tháng
- "đầu tháng (này/sau/trước)": ngày 1 của tháng tương ứng.
- "giữa tháng (này/sau/trước)": ngày 15 của tháng tương ứng.
- "cuối tháng (này/sau/trước)": ngày cuối cùng của tháng tương ứng (28–31 tuỳ tháng).
- "tháng sau" / "tháng tới" / "tháng trước" đứng một mình, không kèm ngày cụ thể trong tháng: không đủ thông tin để chọn một ngày duy nhất, trả null.

- "hết tháng" / "trước hết tháng": ngày cuối của tháng hiện tại, giống "cuối tháng".
- Tháng ghi số như "cuối tháng 11", "cuối tháng 12/2026", "cuối tháng 2 năm 2028": dùng tháng đó; không có năm thì dùng năm reference hiện tại, kể cả khi đã qua. Không đẩy sang năm sau.
- Các dạng không dấu "cuoi thang", "het thang", "dau/giua thang sau/truoc" có cùng nghĩa.

## Biểu thức theo quý
- "cuối quý" / "cuối quý này" / "hết quý": ngày cuối quý chứa reference date (03/31, 06/30, 09/30 hoặc 12/31).
- "cuối quý sau/tới/trước": dịch đúng một quý; quý 4 sang quý 1 của năm sau hoặc quý 1 lùi về quý 4 năm trước.
- "đầu quý": ngày đầu quý; "giữa quý": ngày 15 của tháng thứ hai trong quý tương ứng.
- Dạng không dấu ("cuoi quy sau") có cùng nghĩa; không bỏ qua ngày đã qua.

## Biểu thức theo năm
- "cuối năm" / "cuối năm nay" / "hết năm": 12/31 năm reference hiện tại.
- "cuối năm sau/tới/trước": 12/31 năm tương ứng. "cuối năm 2028" giữ năm 2028.
- "đầu năm (nay/sau/trước)": 01/01 năm tương ứng; "giữa năm" là 06/30 năm tương ứng, kể cả khi đã qua.
- "het nam", "cuoi nam", "dau nam sau", "giua nam" có cùng nghĩa với dạng có dấu.
- Mọi kỳ tháng/quý/năm tính theo lịch, kể cả cuối tuần/ngày nghỉ. Giữ nguyên nghĩa "cuối tuần" (Chủ Nhật) và "cuối ngày"/EOD (reference date).
- Nếu có nhiều mốc, vẫn ưu tiên nhãn deadline rõ ràng. Giữ cụm gốc trong deadline_expression và trả ngày lịch thay vì null.

## Số lượng ngày/tuần/tháng tương đối (đếm số)
- "trong N ngày (nữa)", "N ngày nữa", "sau N ngày": reference date + N ngày.
- "trong N tuần (nữa)", "N tuần nữa", "sau N tuần": reference date + (N × 7) ngày.
- "trong N tháng (nữa)", "N tháng nữa", "sau N tháng": cộng N tháng theo lịch, giữ nguyên ngày trong tháng; nếu tháng đích không có ngày đó (ví dụ ngày 31 rơi vào tháng chỉ có 30 ngày), dùng ngày cuối cùng của tháng đích.

## Không đủ thông tin
- Nếu không có biểu thức ngày/thứ/tuần/tháng, trước tiên thử lấy Priority từ nhãn P0/P1/P2 hoặc ngôn ngữ ưu tiên rõ ràng, rồi suy ra deadline theo `TASK_PRIORITY_POLICY.md`.
- Nếu cả deadline và Priority đều không có tín hiệu đủ rõ, dùng mặc định P2 và deadline sau 7 ngày lịch.

- Chat numeric input remains day-first (18/9/2026 means September 18); output is month-first.

Provider deadlines: valid strict `MM/DD/YYYY` takes precedence (for example, `05/10/2026` means May 10). Otherwise the raw value is parsed as day-first or relative input, including `25/10/2026`, `25/10` and Vietnamese relative phrases. Output remains `MM/DD/YYYY`.

- `Trong hôm nay` / `trong hom nay` uses the current Vietnam reference date. Remove the entire temporal phrase, including `trong`, from the task description.
