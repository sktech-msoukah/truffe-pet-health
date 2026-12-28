# Runbook: feedback and the support inbox (feature 008)

Requirements: US-072, FR-211, FR-212, FR-190, FR-020, FR-024, NFR-011, NFR-013, NFR-014, NFR-019, NFR-020. Executor: technical-writer (T036).

This runbook covers the support tasks for user feedback and extraction-problem reports:

1. Who can do what (section 1).
2. Read the inbox (section 2).
3. Open the permitted page view (section 3).
4. Resolve a report (section 4).
5. Retention (section 5).
6. Data subject requests (section 6).

Never paste a real user id, feedback text, page image, email or file name into a ticket or chat. Use placeholders such as `<userId>` and `<feedbackId>`. The inbox does not show the reporter's email (OQ-3). Contact the user through the support search by email when the user wrote in.

## 1. Who can do what

| Action | support | admin | rules-editor |
|---|---|---|---|
| See the inbox (all categories) | Yes | Yes | No (only `rule_error`) |
| Open a report's detail | Yes | Yes | `rule_error` only |
| View the permitted page | Yes | No | No |
| Mark as resolved | Yes | Yes | No |

Every route is in the staff guard: a user without the role, or without MFA, gets 404, not 403. Each page view and each resolution writes an audit entry (`feedback.page_viewed`, `feedback.resolved`). Views of the inbox and detail are audited as `feedback.viewed`.

## 2. Read the inbox

Open **Admin > Feedback**. Filter by status (`open`, `resolved`) and category (`bug`, `idea`, `rule_error`, `other`, `extraction_problem`).

- The list is newest first, 50 items per page. Use the next-page control to continue.
- The detail shows the category, creation date, status, text (plain text), the reporter's `userId`, the import reference (ids only), the field name and the page permission state:
  - `none`: no page was shared with the report.
  - `active` with an end date: the page can be viewed until that date.
  - `ended`: the 30-day permission has passed. The page cannot be viewed.
- A report from an import the user later deleted still shows its ids. The page view answers "no longer available".
- Staff can link from `userId` to the user metadata (002) when the user needs checking. Do not copy the user's data into a ticket.

## 3. Open the permitted page view (support only)

A user may share one page of an import with a report. The permission lasts 30 days from the report (`pagePermissionUntil`).

The **View page** action answers only when all three are true:

1. The report is `open`.
2. The permission has not ended.
3. The page still exists.

Otherwise the page view answers 404 with one of these reasons:

| Reason | Meaning | What to tell the user or do |
|---|---|---|
| `no_page_permission` | The report did not share a page | Ask the user for a new report with the page shared |
| `page_permission_ended` | More than 30 days have passed | Ask for a new report |
| `page_unavailable` | The page object is gone (the user deleted the document, or the originals were not kept) | Explain that the page is no longer available |

Rules:

- The image is shown in the page only, with a 60-second link. Nothing is copied to another place and no new copy of user documents is made.
- Links are never written to logs or tickets.
- Admins without the support role cannot open pages (404).
- Look at the page only as far as the report needs. Do not browse other pages of the import.

## 4. Resolve a report

1. Check the report text and the field name.
2. If the fix belongs to a rule or a product change, record it in the product backlog with the report id (placeholder only).
3. Choose **Mark as resolved** and confirm.

Effects: the status becomes `resolved`, the page permission is removed at once, and the report is kept for 12 months after resolution. A replay of the same resolution answers with the stored report and writes no second audit entry.

There is no "reopen" (OQ-5). If the user has a new problem, the user sends a new report.

## 5. Retention

| Data | How long |
|---|---|
| Open report | No automatic deletion (OQ-4). It is removed with the user's account. |
| Resolved report | 12 months after resolution, then deleted automatically (TTL). |
| Page permission | 30 days from the report. Removed at once on resolution. |
| Page renditions | As long as the user's document or import keeps them (007 and 005 rules). Feedback never copies them. |

If the owner wants open reports to expire after a period, that is a new decision (OQ-4). It is not done by this runbook.

## 6. Data subject requests

- **Access and export (FR-020)**: the user's export includes their own feedback: category, text, screen, import reference ids, status, created and resolved dates. It does not include page permission dates. Staff never receive feedback in an export.
- **Deletion (FR-024)**: deleting the account purges the user's feedback, open or resolved, because feedback lives in the user partition. Check that the account purge completed (002 runbook) before you confirm to the user.
- **Correction**: the user may send a new report with the correct information. Old reports are not edited.
- **Requests from the public, or from a support email**: verify the identity through the usual account channel before you open any report or page. Never reply with the page image by email.

Record each request with the date, the type (access, deletion, correction), and the action taken. Use placeholders, not the user's name or email.

## Related

- `docs/runbooks/imports.md` (the AI import pipeline, the AI configuration, the spend cap, section 6.8 for paused imports)
- `docs/runbooks/documents.md` (the document vault and page renditions)
- `docs/runbooks/platform-foundation.md` (staff guard, audit log, account purge)
