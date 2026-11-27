# SeaTalk bot input-form findings

Research date: November 11, 2026. Scope: repository inspection and unauthenticated public
documentation reads only. No app credentials, bot API calls, messages, deployment or runtime
changes were used for this item.

## Answer and evidence status

**Confirmed in this repository:** cards contain display text and callback buttons; there is
no native input, dropdown, date picker or form implementation. **Unverified on the platform:**
whether additional native elements exist in either group or one-to-one chat. Do not interpret
the missing implementation or inaccessible specification as proof that SeaTalk has no inputs.

The official [Open Platform overview](https://seatalk.io/features/open) advertises
“callback and redirect buttons.” This confirms the advertised button capabilities, but does
not establish their complete schema, supported targets or limits. The detailed Open Platform
documentation could not be read anonymously in this session; all platform schema claims below
are explicitly unverified.

## Official sources and access results

These are the exact public documentation URLs attempted; article availability and canonical
slugs could not be established from the unauthenticated HTML shell:

| URL | Observed result |
|---|---|
| https://open.seatalk.io/docs/interactive-message | Web reader inaccessible; direct GET HTTP 200 with JavaScript shell, no article body |
| https://open.seatalk.io/docs/interactive-message-click | Web reader inaccessible; unauthenticated article-content request HTTP 401 |
| https://open.seatalk.io/docs/send-message-to-group-chat | Web reader inaccessible; unauthenticated article-content request HTTP 401 |
| https://open.seatalk.io/docs/send-message-to-bot-user | Web reader inaccessible; unauthenticated article-content request HTTP 401 |
| https://seatalk.io/features/open | Readable official marketing overview; advertises callback/redirect buttons and workspace apps |

To distinguish a rendering issue from a readable public specification, inspected the public
site assets at `https://open.seatalk.io/static/js/main.fe537926.chunk.js` and
`https://open.seatalk.io/static/js/12.1a549b96.chunk.js`. The documentation viewer requests
`doc/articles/get` with a `custom_id`. Unauthenticated GETs to the following content URLs all
returned HTTP 401; no login or token was attempted:

- https://open.seatalk.io/api/doc/articles/get?custom_id=interactive-message
- https://open.seatalk.io/api/doc/articles/get?custom_id=interactive-message-click
- https://open.seatalk.io/api/doc/articles/get?custom_id=send-message-to-group-chat
- https://open.seatalk.io/api/doc/articles/get?custom_id=send-message-to-bot-user

Third-party search results were excluded as specification evidence. A public HTTP 200 shell
alone cannot confirm that a guessed article slug is valid or that its schema supports an element.

## Repository inventory (confirmed locally)

| Source | Current behavior |
|---|---|
| `src/seatalk.js` | All card builders use only `title`, `description`, `button`, `button_group` element types. Every button uses `button_type: "callback"` and a sender-defined `value`. No input, select, date-picker, form or redirect implementation. |
| `src/feedback-card.js` | Draft: title, description, one three-button Type group, one Confirm callback button. Completed: title and description, no buttons. Duplicate hints are display text in the completed description. |
| `src/feedback-routing.js` | Parses fixed `fb:type:<draftId>:<type>`, `fb:confirm:<draftId>` and display-only `fb:confirmed:<draftId>` values. It does not parse submitted form fields. |
| `server.js`, `parseSeaTalkEvent` | Handles `interactive_message_click`; resolves `buttonValue` from `event.button_value`, `event.value` or `event.button.value`. Uses clicker/sender/user identity fallbacks, plus message ID. It does not read a form-value map or native input submission. |
| `server.js`, webhook dispatch | Uses the receiving bot context and signature secret, routes Feedback interactions to its isolated flow, and Tasks interactions to task handlers. |
| `src/feedback-flow.js` | Sender-only Type/Confirm actions; missing identity fails closed. Incoming supported mentions/DMs create new drafts. Thread replies are ignored, and arbitrary text does not currently revise an existing Feedback draft. |

`src/seatalk.js` explicitly comments: “SeaTalk allows at most two button_group elements per
interactive message.” Its Tasks quick picks use at most two groups, generally three buttons
per group. This is a confirmed repository constraint; **the platform maximum of two remains
unverified against official documentation in this research**.

Both bots use the same `SeaTalkClient` and shared base URL, including
`/messaging/v2/group_chat`, `/messaging/v2/single_chat` and `/messaging/v2/update`, with separate
app credentials, signing secrets and callback namespaces. Group replies include `thread_id`
when available. Existing README claims about group-card support conflict with code/tests;
see [gotchas](gotchas.md). No deployed client behavior was verified here.

## Questions answered

| Question | Evidence and answer |
|---|---|
| Which interactive elements exist? | **Repository confirmed:** title, description, button and button_group. **Platform unverified:** the exhaustive element list, including whether image or additional elements exist. |
| Text input, dropdown, date picker or form in groups or DMs? | **Platform unverified in both contexts.** No such element is implemented locally; inaccessible official article bodies prevent either a supported claim or an absence claim. |
| Input submission callback fields, size limits and submit button requirement? | **Unverified / conditional.** No official input schema was readable. There is no evidence to name a field, assert a limit or require a submit button. The current parser only extracts fixed button values. |
| Can a button carry user-typed data? | **Repository confirmed:** its `value` is fixed when the server builds the card; clicking a current button does not collect text. Arbitrary callback text is not trusted as sender identity. **Platform unverified:** official field name and any additional input-binding capability. |
| Is `callback_value` the field name? | **Unverified.** Current outbound code uses `button.value`; inbound normalization primarily uses `event.button_value`. Do not rename these to `callback_value` based on the question's wording. |
| Link/URL button to an external page? | **Advertised officially:** redirect buttons. **Unverified:** exact `button_type`, URL/link fields, allowed destinations, callback emission and desktop/mobile behavior. This repo has no redirect builder. |
| Limits and client requirements? | **Unverified:** maximum total elements, title/description/value lengths, buttons per group, total button groups, minimum app/client/API version and platform-specific restrictions. Two groups is the local conservative constraint, not a newly verified API limit. |
| Tasks versus Feedback differences? | **Repository confirmed:** same client/API paths and element builders, separate credentials, signing secrets, permissions/configuration and routing. **Platform unverified:** whether the actual apps' scopes, Service Scope or client availability differ. Different credentials alone do not establish different card capabilities. |

## Feedback options and recommendation

The following effort estimates and security designs are engineering recommendations, not
claims that undocumented platform features work.

| Approach | Effort and UX | Identity, signatures and spoofing | Modules that would change |
|---|---|---|---|
| (a) Keep chat text plus button-only confirmation | Low to keep current behavior: users submit a mention/DM and choose Type/Confirm. Medium to add edits by replying; today replies do not revise drafts and thread replies are ignored. Good for short reports, less structured for multiple fields. | Keep feedback webhook signature verification and sender-only confirmation. Any future edit must bind the verified sender and explicit source/draft reference, reject ambiguous matches and enforce expiry. | None to retain current flow. For edits: `feedback-flow.js`, possibly `server.js` normalization/filtering, `feedback-card.js`, relevant integration tests; keep task routing separate. |
| (b) Native input, if officially supported | Unknown until a readable schema is obtained. Potentially the smoothest in-chat multi-field editing; implementation effort cannot be estimated reliably without submission and client semantics. | Verify webhook signatures, submitted draft identity and original sender; validate field enums/lengths and reject replay/stale submissions. Never treat an input's email field as authenticated identity. | Conditional: `feedback-card.js`, `feedback-routing.js`, `feedback-flow.js`, `server.js` callback normalization, tests. No implementation recommended on speculation. |
| (c) Redirect button to a hosted form | High: hosting, authentication, validation and submission endpoint plus platform validation. Better for long text, attachments and many fields; introduces navigation/login friction. Redirect buttons are advertised, exact external-page support is unverified. | Browser form POSTs are not SeaTalk-signed webhooks. Authenticate the user, bind the draft to its original sender, enforce authorization, CSRF/origin checks, expiry and replay protection. A URL email/draft ID alone is spoofable; a shared bearer link can be forwarded. Current dashboard owner/viewer allowlist may exclude Feedback senders, so reuse cannot be assumed. | After schema verification: redirect builder in `feedback-card.js`/`seatalk.js`; form UI under `public/`; routes in `server.js`, `access-control.js`; identity integration with `google-login.js`/`session.js` as appropriate; `feedback-flow.js` and tests. |
| (d) Button-group quick picks for Category/Type | Medium. Type already works. A second group could offer a small Category subset or staged pages; ten Categories do not fit a conservative three-button group. This is button selection, not a native dropdown. Keep at most two groups per card per the local constraint, subject to platform verification. | Retain signed callback verification, sender-only checks, draft queue and expiry; allowlist category values server-side. A copied fixed button value must not authorize a different clicker. | `feedback-card.js`, `feedback-routing.js`, `feedback-flow.js`, tests and docs; `server.js` parser can remain unchanged for the existing fixed-value pattern. |

**Recommendation:** retain (a) and the existing Type buttons now. If Category correction is
needed, evaluate (d) with a short staged choice set and preserve the conservative two-group
budget. Keep (b) pending readable official documentation and consider (c) only when long-form
reports justify hosting and authenticating a separate form. Before implementation, obtain an
accessible official specification for the exact element/link schemas, callback fields and
limits, then separately authorize live app/client checks; this research performed none.

Implementation follow-up (2026-11-27): GitHub PR cards now attempt the owner's proposed
redirect schema with an API-rejection fallback to a button-free card. This does not verify
the platform schema; all original research findings describe the pre-change inventory.
