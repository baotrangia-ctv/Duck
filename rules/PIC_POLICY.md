# PIC Extraction Policy

- PIC is the person responsible for the task, not automatically the sender.
- Use event.message.text.mentioned_list to match mentions by username, email, employee_code, location, and length.
- Ignore the bot mention used only to route the message.
- For phrases such as "giao cho @A", "log task cho @A", "ghi task cho @A", or "tạo task cho @A", select the mentioned person after the assignment phrase.
- If exactly one non-routing person is mentioned, select that person as PIC even when the message uses a different assignment verb.
- If the message does not name another assignee, or uses first-person wording such as "tôi", "mình", "em", "tớ", "me", or "myself", assign the task to the sender.
- Read the sender email from the first available payload field among event.email, event.message.sender.email, event.sender.email, event.user.email, event.from.email, event.employee_email, and event.sender_email.
- PIC must be an email address. If the selected person has no email in the payload, return null; never invent or infer an email.

- Route concrete first-person work to a normal sender-assigned draft: `tôi cần/phải/sẽ/muốn/đang/dự định/định <verb>`, `mình cần/sẽ/phải <verb>`, `em sẽ/cần/phải <verb>`, `tôi làm/lo/nhận <work>`, `để tôi/mình/em <verb>`, and `tôi tự <verb>`. Common unaccented forms such as `toi can` and `minh se` have the same meaning; use whole Unicode words.
- Explicit person mentions, PIC labels and email assignees take precedence over sender fallback. Never replace another assignee because the sender says `tôi cần`.
- First-person list/link requests (`các task tôi giao`, `task của tôi`, `tôi muốn xem task chưa xong`, `cho tôi link task`) retain query routing; vague help (`tôi cần giúp đỡ`) remains unknown. Reminder, Task ID and status-update routing runs before draft creation.
- Task-content terms `assign task`, `giao task`, and `log task` do not cancel first-person ownership. Only a leading assignment command without a PIC retains unknown/help routing.
- Remove the first-person/modal wrapper from the task description, preserving the work itself. With reference date 2026-10-22, `Trong hôm nay tôi cần polish xong bot assign task` means sender PIC, deadline `10/22/2026`, priority P0, task `Polish xong bot assign task`.
