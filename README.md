# [Craftland] Duck · SeaTalk inbox

Website local để nhận callback từ SeaTalk Open Platform Bot và hiển thị nội dung tin nhắn trên màn hình theo thời gian thực.

## Chạy local

Yêu cầu Node.js 18+.

```powershell
cd C:\_Code\craftland\AlphaIntel
Copy-Item .env.example .env
npm start
```

Mở <http://localhost:3030>. Đây chỉ là URL dashboard local; SeaTalk không thể gọi callback vào `localhost`.

Để nhận tin nhắn thật, callback URL trong SeaTalk phải là HTTPS public, ví dụ `https://<domain-public>/callback`. Khi chạy local, dùng một tunnel/reverse proxy trỏ về `http://127.0.0.1:3030` rồi dùng URL public đó trong SeaTalk. Server mặc định bind `0.0.0.0`; có thể đổi bằng biến `HOST`.

## Kết nối SeaTalk

1. Trong SeaTalk Open Platform, mở app Bot và vào `Event Callback`.
2. Dùng URL callback `https://<public-domain>/callback` khi server đã được đưa lên domain public.
3. SeaTalk sẽ gửi event `event_verification`; server tự trả lại object `event` chứa `seatalk_challenge`.
4. Khi người dùng nhắn tin cho bot, event `message_from_bot_subscriber` sẽ được nhận và hiển thị trên Activity feed.

Để bật kiểm tra chữ ký, đặt `TASKS_SEATALK_SIGNING_SECRET` trong `.env` bằng Signing Secret của SeaTalk rồi khởi động lại server. Chữ ký được kiểm tra theo công thức SeaTalk dùng trong adapter mẫu: SHA-256 của raw request body nối với signing secret.

Để bot gửi card xác nhận, cần thêm `TASKS_SEATALK_APP_ID` và `TASKS_SEATALK_APP_SECRET` lấy từ **Basic Info & Credentials** của app Bot. Có thể dùng `TASKS_SEATALK_ACCESS_TOKEN` nếu hệ thống của bạn đã cấp sẵn token. Bot tự lấy/cache App Access Token khi cần.

## Trích xuất task và ghi vào Google Sheet

Khi nhận `message_from_bot_subscriber` (hoặc event message tương đương), server lấy nội dung từ payload SeaTalk và trích xuất task từ message + metadata `mentioned_list`:

| Cột | Field |
|---|---|
| A | ID — số nguyên tự tăng, server tự tạo |
| B | Task — nội dung công việc |
| C | PIC — email người được giao |
| D | Deadline — định dạng `MM/DD/YYYY` |
| E | Priority — theo `TaskPriorityPolicy` hiện tại |
| F | Status — `TODO`, `IN PROGRESS`, `DONE` hoặc `NOT DO`; mặc định `TODO` |
| G | CreatedAt — thời điểm nhận/xác nhận task |
| H | UpdatedAt — mặc định bằng `CreatedAt` |
| I | Creator — email viết thường của người tạo task |

Thêm thủ công header `Creator` vào ô I1 của Google Sheet đang dùng. Server không ghi header.

Sau khi extract trong group chat, bot gửi phần nội dung PIC, Nội dung Task, Deadline, Priority vào thread gốc và gửi interactive card có nút **Confirm** vào chat riêng của người tạo task. SeaTalk group-chat API hiện không nhận `interactive_message`, nên đây là cách giữ được cả thread context và nút Confirm. Nếu không gửi được chat riêng, người dùng có thể reply `Confirm` trong thread. Chỉ khi Confirm thì task mới được ghi vào Google Sheet; sau khi ghi thành công, bot gửi interactive card giao task trực tiếp tới PIC. ID được tính bằng `max(ID hiện có) + 1`; các lần ghi được serialize để tránh cấp trùng ID khi có nhiều event đồng thời.

Task mới có trạng thái `TODO` trong draft, card xác nhận, Sheet và card giao việc gửi cho PIC. Việc nhận DM không đổi trạng thái. PIC bấm **Xác nhận nhận task** để đổi Sheet sang `IN PROGRESS`; Creator không thể bấm thay PIC trừ khi họ cũng là PIC. Nút acknowledgement đọc lại dòng Sheet nên vẫn xử lý được sau khi server khởi động lại. Nếu task đã có trạng thái khác `TODO`, server giữ nguyên trạng thái đó.

Nếu người dùng tiếp tục @mention bot trong cùng thread, extractor nhận draft và lịch sử gần đây làm context, chỉ cập nhật các field được yêu cầu rồi gửi lại card Confirm. Nếu task đã được ghi, lần Confirm sau sẽ update đúng dòng cũ trong Google Sheet thay vì tạo dòng mới. Callback `interactive_message_click` được xử lý riêng, không bị extract thành task mới.

Các rule extract được tách thành file Markdown để dễ chỉnh sửa:

- rules/PIC_POLICY.md — cách xác định PIC và email người gửi/người được mention.
- rules/DEADLINE_POLICY.md — cách quy đổi ngày tương đối thành MM/DD/YYYY.
- rules/TASK_PRIORITY_POLICY.md — quy ước P0/P1/P2.

Các cụm `tuần sau`/`trong tuần sau` dùng ngày làm việc hợp lệ cuối cùng của tuần kế tiếp. Mặc định thứ Bảy và Chủ Nhật là ngày nghỉ; có thể thêm ngày lễ bằng biến `HOLIDAY_DATES`, ví dụ `HOLIDAY_DATES=01/05/2026,02/09/2026`. Khi không có deadline, hệ thống ưu tiên lấy Priority để suy ra ngày: P0 là hôm nay, P1 sau 3 ngày lịch, P2 sau 7 ngày lịch; nếu không có tín hiệu Priority thì dùng P2 và deadline sau 7 ngày.

Server đọc các file này khi khởi động và ghép chúng vào EXTRACTION_PROMPT; sau khi sửa rule cần restart server.

Mặc định `TASK_EXTRACTOR=auto` sẽ ưu tiên Chatflow đang có của project, sau đó dùng Compass LLM giống project `Claude`. Nếu chưa cấu hình AI, parser vẫn xử lý được tin nhắn có nhãn rõ ràng như `PIC: an@example.com; deadline: 30/09; nội dung công việc: cập nhật dashboard`.

Đặt các biến Google Sheets và service account trong `.env`:

```env
TASK_EXTRACTOR=auto
HOLIDAY_DATES=01/05/2026,02/09/2026
CHATFLOW_API_URL=https://ai.insea.io/api/chatflows/26607/run?stream=true
CHATFLOW_API_TOKEN=your_chatflow_token
TASKS_GOOGLE_SHEETS_SPREADSHEET_ID=your_spreadsheet_id_or_full_url
TASKS_GOOGLE_SHEETS_SHEET_NAME=Sheet1
TASKS_GOOGLE_SHEETS_RANGE=A:I
GOOGLE_SERVICE_ACCOUNT_KEY_PATH=.auth/google-service-account.json
TASKS_GOOGLE_SHEETS_WRITE_ENABLED=true
GOOGLE_OAUTH_CLIENT_ID=your-web-client-id.apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=your-web-client-secret
GOOGLE_OAUTH_REDIRECT_URI=http://localhost:3030/auth/google/callback
AUTH_ALLOWLIST_PATH=.auth/allowlist.json
AUTH_SESSION_TTL_DAYS=30
# Có thể đặt AUTH_SESSION_SECRET; nếu để trống server sẽ lưu secret ngẫu nhiên trong .auth/.
AUTH_SESSION_SECRET=

# SeaTalk outbound messaging for confirmation cards/thread replies.
TASKS_SEATALK_APP_ID=your_seatalk_app_id
TASKS_SEATALK_APP_SECRET=your_seatalk_app_secret
# Optional alternative to APP_ID/APP_SECRET:
# TASKS_SEATALK_ACCESS_TOKEN=your_seatalk_access_token
SEATALK_API_BASE_URL=https://openapi.seatalk.io
```

Trong Google Cloud, bật **Google Sheets API**, tạo service account rồi tải JSON key vào `.auth/google-service-account.json` (hoặc đường dẫn đặt trong `GOOGLE_SERVICE_ACCOUNT_KEY_PATH`). Share Google Sheet với email `client_email` trong key và cấp quyền **Editor**. Không đưa key vào Git.

Tạo OAuth Client ID loại **Web application** để đăng nhập dashboard. Thêm callback `http://localhost:3030/auth/google/callback` vào **Authorized redirect URIs** (hoặc dùng callback HTTPS của domain khi deploy) và đặt cùng giá trị trong `GOOGLE_OAUTH_REDIRECT_URI`. Luồng đăng nhập chỉ yêu cầu scope `openid email`.

Mở dashboard bằng đúng host và cổng trong `GOOGLE_OAUTH_REDIRECT_URI`. Trang `/login` tự chuyển sang Google và cho chọn tài khoản; nút đăng nhập vẫn dùng được nếu cần thử lại. Sau khi đăng xuất, trang đăng nhập sẽ đứng yên. Nếu đăng nhập lỗi, xem `Mã lỗi` trên trang và dòng `Google login:` trong log server để xác định bước cần kiểm tra.

Nếu Google báo `redirect_uri_mismatch`, lỗi xuất hiện trên trang Google trước khi server nhận callback. So sánh dòng khởi động `Google login: redirect URI sent to Google = ...` với **Authorized redirect URIs** của OAuth Client ID loại **Web application** đang dùng trong `GOOGLE_OAUTH_CLIENT_ID`; scheme, host, port và path phải khớp chính xác. Mục **error details** trên trang lỗi của Google cho biết `redirect_uri` chính xác đã nhận. Thay đổi trong Cloud Console có thể mất vài phút mới có hiệu lực.

Tạo `.auth/allowlist.json` từ `allowlist.example.json`, rồi điền email vào `owners` hoặc `viewers`. Owner có thể xóa lịch sử và gửi tin nhắn thử; viewer chỉ xem dashboard. `.auth/` đã được ignore khỏi Git. Nếu `AUTH_SESSION_SECRET` để trống, server tạo secret ngẫu nhiên trong `.auth/session-secret` để giữ phiên đăng nhập qua lần restart. Luồng local thông thường vẫn dùng allowlist và Google login với `GOOGLE_OAUTH_REDIRECT_URI` khớp chính xác; xem log server khi cần kiểm tra redirect URI.

Sau khi service account có quyền truy cập Sheet, task chỉ được ghi khi người dùng bấm **Confirm** trên card và `TASKS_GOOGLE_SHEETS_WRITE_ENABLED=true`. Dashboard hiển thị trạng thái cấu hình và quyền truy cập của service account.

Nếu dashboard báo chưa truy cập được Sheet, kiểm tra `TASKS_GOOGLE_SHEETS_SPREADSHEET_ID` và share Sheet cho đúng `client_email` với quyền **Editor**. Nếu Google báo Sheets API chưa được bật, mở **APIs & Services → Library**, tìm **Google Sheets API** trong project của service account rồi bấm **Enable**.

Google Sheet dùng chín cột theo đúng thứ tự `ID`, `Task`, `PIC`, `Deadline`, `Priority`, `Status`, `CreatedAt`, `UpdatedAt`, `Creator` trong vùng `TASKS_GOOGLE_SHEETS_RANGE`. `TASKS_GOOGLE_SHEETS_SPREADSHEET_ID` có thể là ID thuần hoặc full URL của spreadsheet. Khi bật ghi Sheet, task chỉ được append sau khi Confirm; các draft đã ghi sẽ được update đúng dòng khi người dùng chỉnh sửa và Confirm lại. Với task đã ghi, PIC hoặc Creator có thể đổi Priority, Deadline và Status bằng tin nhắn quote, Task ID hoặc các nút trên card cập nhật. Nếu cột Creator trống thì chỉ PIC được chỉnh sửa. Server chống ghi trùng khi SeaTalk gửi lại cùng `event_id` hoặc `message_id`. Nút **Gửi tin nhắn thử** chỉ kiểm tra extraction và không gửi card/ghi dòng demo vào Sheet.

Hiện tại chế độ ghi Sheet vẫn tắt mặc định bằng `TASKS_GOOGLE_SHEETS_WRITE_ENABLED=false`. Dashboard vẫn hiển thị bảng **Thông tin sau khi extract payload** realtime. Khi muốn bật ghi, đặt biến này thành `true` và restart server.

Dashboard local thông thường vẫn dùng allowlist và Google login; cấu hình `.auth/allowlist.json`, OAuth Client ID loại **Web application** và `GOOGLE_OAUTH_REDIRECT_URI` như hướng dẫn trên. `AUTH_DISABLED=true` chỉ là lối tắt tạm thời cho kiểm tra tự động trên máy local; biến này bỏ qua đăng nhập, chỉ được phép với `HOST` loopback và server sẽ hiện cảnh báo rõ ràng. Nếu bind ra mạng ngoài loopback, cần đặt `TASKS_SEATALK_SIGNING_SECRET`; webhook SeaTalk vẫn là endpoint server-to-server và không dùng cookie đăng nhập.

Nếu dashboard hiển thị `local@dev` hoặc banner đỏ, `AUTH_DISABLED=true` đang được bật. Trong PowerShell chạy `Remove-Item Env:AUTH_DISABLED -ErrorAction SilentlyContinue`, xóa dòng `AUTH_DISABLED` khỏi `.env` nếu có rồi restart server. Không dán giá trị biến này vào nơi khác.

Nếu muốn dùng Compass trực tiếp (theo mẫu project `Claude`), đặt `TASK_EXTRACTOR=compass`, `COMPASS_API_KEY`, `COMPASS_BASE_URL` và `COMPASS_MODEL`.

## Endpoint

- `GET /` — giao diện dashboard.
- `GET /login` — trang đăng nhập.
- `GET /healthz` — liveness, không cần đăng nhập.
- `POST /callback` — SeaTalk callback URL.
- `POST /seatalk/callback` và `POST /webhook/seatalk` — alias callback.
- `GET /auth/login` — bắt đầu Google sign-in; callback là `GET /auth/google/callback`.
- `POST /auth/logout` — đăng xuất phiên hiện tại.
- `GET /api/me`, `/api/messages`, `/api/stream`, `/api/health`, `/api/google/status` — cần phiên owner hoặc viewer.
- `POST /api/test-message` và `DELETE /api/messages` — chỉ owner.
- `POST /webhook/github` — webhook GitHub (bắt buộc chữ ký `X-Hub-Signature-256`).
- `GET /api/github` — owner/viewer; `POST`/`DELETE /api/github/repos` và `POST /api/github/test-alert` — chỉ owner.

`GET /api/health` cần đăng nhập và trả trạng thái extractor, outbound SeaTalk và Google Sheets (`taskExtractor`, `taskExtractionConfigured`, `seatalkConfigured`, `googleSheetsWriteEnabled`, `googleSheetsConfigured`, `googleSheetsAuthorized`, `googleServiceAccountEmail`). Dùng `GET /healthz` cho liveness không cần đăng nhập.

Lịch sử hiện chỉ lưu trong bộ nhớ và sẽ reset khi restart server; đây là chủ ý để bản đầu tập trung vào việc nhận và quan sát callback.

Tài liệu tham khảo: [SeaTalk Open Platform](https://open.seatalk.io/docs/introduction-to-seatalk-open-platform) và [SeaTalk CSBot callback adapter](https://github.com/seatalk-io/cs-bot/tree/main/cs_bot/adapters/sop_bot).


## Feedback Collection

Dashboard có hai tab **Tasks Assignment** và **Feedback Collection**, với URL `#tasks` và
`#feedback`. Mỗi tab có lịch sử, số liệu, bảng dữ liệu, callback URL và trạng thái Sheet riêng.
Nút xóa lịch sử xóa cả hai tab; nút gửi thử chỉ tạo dữ liệu xem trước, không gửi card hay ghi Sheet.

Bot góp ý dùng **app SeaTalk riêng** và **Google Sheet riêng**. Callback là
`https://<public-domain>/feedback/callback` (alias `/webhook/seatalk-feedback`). Đăng ký event
nhắc tên trong nhóm, tin nhắn riêng từ subscriber và bấm nút interactive; cấp quyền gửi tin nhắn
cho người dùng bot và nhóm. Bot bỏ qua trả lời trong luồng.

Sau khi nhận góp ý, bot gợi ý Category và Type. Người gửi chọn **BUG / IMPROVEMENT /
FEATURE REQUEST**, rồi bấm **Xác nhận**. Chỉ người gửi ban đầu được thao tác. Category chỉ để
tham khảo. Thiếu email người gửi thì không ghi. Bảng mới dùng header A1:I1:

`No, Name, Category, Created At, Description, Reference (Image/Video), Type, Priority, Status`

Name là email viết thường; Created At là ngày nhận theo giờ Việt Nam, định dạng MM/DD/YYYY;
Reference là URL trong nội dung hoặc N/A; Priority=P2, Status=OPEN. Share Sheet cho service
account hiện tại với quyền Editor. Bot không tự tạo header.

Điền trọn nhóm FEEDBACK_* trong `.env` theo [hướng dẫn cấu hình](docs/feedback-config-handoff.md).
Mặc định bot góp ý chưa bật và ghi Sheet tắt; chưa có cấu hình thì callback trả 503, không ảnh
hưởng bot giao việc. Dùng FEEDBACK_EXTRACTOR=rules để không cần LLM. Bot không có nhắc việc,
cập nhật trạng thái, nghe thread hoặc sửa góp ý qua chat; draft chưa xác nhận mất khi restart.

**Chuyển đổi Deadline:** Sheet task cột D nay dùng MM/DD/YYYY. Nội dung chat như 18/9/2026
vẫn hiểu là ngày 18 tháng 9. Chủ Sheet cần chuyển dữ liệu cũ từ DD/MM/YYYY, định dạng lại cột D
và kiểm tra locale với ngày dễ nhầm tháng/ngày trước khi triển khai.

Tasks configuration uses `TASKS_SEATALK_*` / `TASKS_GOOGLE_SHEETS_*`; `TASK_EXTRACTOR` stays unchanged. Feedback uses its own `FEEDBACK_*` credentials, optional `FEEDBACK_SEATALK_ACCESS_TOKEN`, and `FEEDBACK_GOOGLE_SHEETS_RANGE` (default `A:I`). Legacy Tasks names remain accepted only through `src/env-names.js` with one names-only warning; new names take precedence and ZIPs emit only new names. Shared provider, service-account, OAuth/auth and `SEATALK_API_BASE_URL` settings remain unprefixed. See `docs/integrations-and-config.md` for the migration table.

After a successful PIC acknowledgement changes TODO to IN PROGRESS, Tasks DMs the Creator.
Creator resolution uses cached employee code, then the Sheet Creator email lookup; self and
unresolved recipients are skipped in processing state. Repeated clicks never notify the Creator.
DM errors remain in confirmation.error without undoing the write or preventing card refresh.

Tasks group/thread messages require a verified bot mention, including quoted updates, reminders
and draft revisions: mention @bot again on every follow-up. Bare @name text is insufficient.
Mention spans must match mentioned_list; explicit app_id/bot_id must match the receiving app.
Mention-specific event delivery also attests a routing mention without person identity. Generic
thread deliveries without a bot identity fail closed. Subscriber DMs and button clicks continue
to work; click identity checks are unchanged. Ignored messages have ignored_no_mention state
and remain visible through the existing dashboard/SSE path. Feedback routing is unchanged.

## No-PIC triage

Tasks routes addressed messages before creating any draft:

    verified bot mention / subscriber DM
      -> reminder command / quoted draft or task / Task ID update: existing route
      -> list request (person mentions are filters): read-only task listing
      -> explicit assignment PIC: existing task draft route
      -> Sheet link request: link or Vietnamese configuration notice
      -> anything else: three-choice intent menu; no draft or Sheet access

The list choice asks for filters; the next mentioned request, such as `@bot list task P0
chưa xong`, is independently classified. After choosing list, a filter-only follow-up such as `@bot P0`
also works for that sender in the same conversation until the menu expires; a consumed filter
request needs the list choice again or an explicit list request. Assignment help shows `@bot @PIC nội dung task,
deadline, priority`. The new additive grammar is `task-intent:<32 lowercase hex>:link|list|assign`;
existing task/feedback values are unchanged. Only the original sender can click, failing
closed for absent identity. Menus expire after 15 minutes, prune on access, and cap at 500.

Lists support TODO, IN PROGRESS, DONE, NOT DO, open tasks, PIC, creator, priority and deadline
scopes (overdue, today, Monday–Sunday this week, month). “Của tôi/mình” uses the sender email.
A verified person mention/email is a list filter; a bare name matches an email local part.
Overdue excludes DONE/NOT DO. “DONE tuần này” filters deadline, since A–I has no completion-date
column. The Vietnam calendar supplies dates. Results sort by deadline then ID, show up to 15
lines (#ID, task, PIC, status, deadline, priority), and include the remainder count plus Sheet
link when truncated. No Creator/timestamp columns are exposed in results. Listings work with
writes disabled and require configured/authorized Sheets; they only read A2:I. No new env
variables or gid lookup are required. Restart loses menus; users can mention the bot again.

Calendar deadlines now share month/quarter/year phrase recognition between deterministic
normalization and extraction. “Cuối/hết” uses the last calendar day, “đầu” the first;
“giữa tháng” is day 15, “giữa quý” the 15th of its middle month, and “giữa năm” June 30.
Explicit numbered months without a year use the reference year, even if past. Relative
previous/next periods preserve direction across year boundaries. Weekends, EOD and provider
strict MM/DD/YYYY precedence remain unchanged. The default Vietnam reference date is captured
per extraction, so long-lived processes cross midnight correctly; explicitly pinned evaluation
dates stay fixed. Provider prompts include current month/quarter/year ends. No reminder or
Sheet date contract changes are needed. Restart after editing policy files loaded at import.

The Tasks intent menu uses three standalone button elements, one per row, in this order:
“Danh sách tasks hiện tại” (existing Sheet-link action), “Lọc tasks theo yêu cầu” (ask for
filters), and “Giao task mới” (assignment help). Existing callback values and sender checks
are preserved, so previously sent menus still work. No extra button_group is added.
Natural list requests such as “các task chưa xong”, “task chưa hoàn thành”, “lọc tasks chưa
done” and unaccented/NFD equivalents go directly to read-only listing without a menu click.
Unfinished means all statuses except DONE and NOT DO; greeting/help requests still show the menu.

## Alert GitHub PR qua SeaTalk

Khi một repo đã đăng ký có **PR mới**, **PR được mở lại** hoặc **PR có commit mới** (push lên nhánh của PR), bot SeaTalk GitHub PR riêng gửi card vào **group SeaTalk cấu hình trên dashboard**.

1. Cấu hình trong `.env` (không commit giá trị thật):

   ```dotenv
   GITHUB_SEATALK_APP_ID=app_id_bot_github
   GITHUB_SEATALK_APP_SECRET=app_secret_bot_github
   GITHUB_TOKEN=pat_github_doc_repo
   GITHUB_WATCH_REPOS=owner/repo
   # GITHUB_WEBHOOK_SECRET=chuoi_ngau_nhien_dai
   # GITHUB_ALERT_SEATALK_GROUP_ID=group_id_du_phong
   ```

   Tạo app SeaTalk riêng cho GitHub PR và thêm bot đó vào group nhận alert. Có thể dùng `GITHUB_SEATALK_ACCESS_TOKEN` thay cho cặp App ID/App Secret. Bot này chỉ gửi tin nên không cần SeaTalk signing secret hay callback riêng. Restart server sau khi đổi `.env`.

   **Chuyển từ bản cũ:** GitHub PR không còn dùng app `TASKS_SEATALK_*`. Bắt buộc cấu hình credentials `GITHUB_SEATALK_*` riêng; thiếu chúng sẽ không gửi alert. Các bot Tasks/Feedback giữ nguyên cấu hình.
2. Mở dashboard → tab **GitHub PR**. Owner nhập `owner/name` (hoặc URL GitHub) rồi bấm **Đăng ký**. Tạo tab **GitHubRepos** trong Tasks Sheet với hàng tiêu đề **Repo | Added By | Added At | PR Heads | Last Poll At** (A:E). Service account đã có quyền Editor trên Tasks Sheet. Bot tự dùng Sheet này; có thể đổi bằng `GITHUB_REPOS_SPREADSHEET_ID` và `GITHUB_REPOS_SHEET_NAME`. Bot không tự tạo tiêu đề. Nếu không cấu hình Sheet (local), danh sách lưu ở `.data/github-repos.json`. Tạo thêm tab **GitHubSettings** (đổi tên bằng `GITHUB_SETTINGS_SHEET_NAME`) với tiêu đề **Key | Value | Updated By | Updated At** (A:D). Owner nhập **SeaTalk Group ID nhận alert** trên dashboard rồi bấm **Lưu**; bấm **Gửi alert thử** để kiểm tra bot đã ở trong group.
3. **Polling (phù hợp khi gateway chặn webhook):** tạo PAT GitHub và đặt `GITHUB_TOKEN`. Fine-grained PAT cần quyền đọc **Pull requests** và **Contents**, chọn từng repo cần theo dõi (có thể cần tổ chức duyệt). Server cần gọi HTTPS ra `api.github.com`. Khi đăng ký, bot kiểm tra quyền truy cập và lưu tên repo chuẩn.
4. Lần poll đầu sau khoảng 10 giây tạo **baseline, không gửi alert PR cũ**. Các lần tiếp theo mặc định cách nhau 30 giây (bỏ qua nhịp nếu lần trước còn chạy); `GITHUB_POLL_INTERVAL_SECONDS` giới hạn 30–3600. Tab hiển thị chế độ, lần poll gần nhất/tiếp theo, lỗi và thời gian tạm dừng do giới hạn API. Trên 25 repo ở 30 giây sẽ hiện cảnh báo ngân sách API; form vẫn giới hạn 200 repo.
5. Đặt `GITHUB_WATCH_REPOS=owner/repo,team/another` để giữ danh sách qua deploy ZIP mới. Repo **từ cấu hình** không gỡ được trên dashboard. Đăng ký và trạng thái PR lưu trong Sheet nên giữ được qua deploy ZIP mới. Repo chỉ từ cấu hình không được ghi vào Sheet. Nếu chỉ dùng file local, cần giữ cả danh sách và `GITHUB_POLL_STATE_PATH` qua deploy. Sheet đọc lỗi sẽ dừng poll và tự thử lại; dashboard hiển thị nơi lưu và lỗi. Token hết hạn/401: thay token riêng tư và restart.
6. **Webhook tùy chọn:** đặt `GITHUB_WEBHOOK_SECRET`, trên GitHub (quyền admin repo) vào **Settings → Webhooks → Add webhook**, Payload URL `https://<domain>/webhook/github`, Content type `application/json`, Secret đúng cấu hình, chọn **Pull requests**. Có thể chạy cùng polling; hai chế độ dùng chung bộ chống trùng trong một tiến trình.

Webhook từ repo chưa đăng ký chỉ ghi log. Nếu SeaTalk lỗi, bot giữ một sự kiện và thử lại sau 30 giây, 1/2/5 phút rồi mỗi 10 phút; dừng sau 20 lần hoặc 24 giờ và bỏ qua head đó. Khi chưa cấu hình gửi, bot chỉ cập nhật trạng thái, không dồn alert cũ. Lịch sử sự kiện/chống trùng nằm trong bộ nhớ nên restart có thể gửi lặp lại. Polling có thể bỏ lỡ PR mở rồi đóng giữa hai lần kiểm tra; tối đa 300 PR mở/repo và danh sách commit rút gọn. `GITHUB_API_BASE_URL` hỗ trợ GitHub Enterprise (ví dụ `https://host/api/v3`). Link dashboard chỉ cho phép `https://github.com/`.

Thẻ GitHub PR dùng nội dung ngắn và hai nút mở liên kết. Schema nút SeaTalk chưa được kiểm
chứng thực tế: nếu API từ chối, bot gửi lại thẻ không có nút kèm link PR và giữ dạng này đến
restart. **Gửi alert thử** gửi mẫu PR cập nhật hai commit, dashboard báo dạng có nút hay fallback.
GitHub có thể cập nhật danh sách chậm vài giây đến khoảng một phút sau push; chu kỳ 30 giây
không bảo đảm tổng độ trễ 30 giây. SIGINT/SIGTERM dừng cả poll và lịch thử gửi lại.

Group ID lưu trên website được ưu tiên hơn `GITHUB_ALERT_SEATALK_GROUP_ID`; để trống rồi lưu để
quay về biến môi trường. Thay group có hiệu lực ngay, kể cả lần thử lại đang chờ; không gửi lại
alert đã gửi. Tab GitHubSettings giữ cấu hình qua deploy ZIP mới. Khi không có Sheet (local),
cấu hình lưu ở `.data/github-settings.json`; cần tự giữ file này. Đọc cấu hình lỗi sẽ chặn lưu
để tránh ghi đè và dùng group dự phòng nếu có. Viewer chỉ thấy “Đã cấu hình”; owner mới thấy ID.
Hai thẻ **Thêm Webhook trên GitHub** và **Thêm GitHub Token** luôn hiện kèm trạng thái riêng.
Bảng sự kiện hiển thị commit mới (tối đa ba dòng), draft/force push và liên kết so sánh an toàn.

Dòng GitHubRepos trống hoàn toàn được bỏ qua. Dòng sai/trùng hiện cảnh báo số dòng trên dashboard;
repo hợp lệ vẫn được poll. Sửa các dòng cảnh báo trước khi thêm/gỡ repo; bot tự đọc lại khi thử
thao tác hoặc ở lần poll tiếp theo. Khi gỡ, bot ghi danh sách trước rồi mới xóa phần dư để tránh
mất toàn bộ đăng ký nếu ghi lỗi. Card **Gửi alert thử** không chứa email người yêu cầu.
