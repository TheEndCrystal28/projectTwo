# Error Code Reference

This document lists every error code currently added to the app's warning and error toast popups.

Codes are added automatically by the shared `toast()` function in `script.js`. Warning (`warn`) and error (`err`) popups receive a code; successful actions and ordinary informational popups do not. Multiple messages can share a category code.

## Codes

| Code | Category | Typical causes | What to check |
| --- | --- | --- | --- |
| `E-READONLY-001` | Read-only copy | Attempting to change data in a read-only offline copy. | Open the live application instead of an exported read-only copy. |
| `E-AUTH-001` | Teacher authentication | Empty/incorrect password, unconfigured password, or a general login/password problem. | Check the password; for setup problems, ask the administrator to configure the server-side password. |
| `E-AUTH-002` | Expired/missing teacher session during save | Save endpoint returned HTTP 401 because the teacher session expired or is missing. | **Log in to teacher mode again**, then click the save-status indicator (`修改未保存`) to retry. Pending changes remain queued in the current page while it stays open. |
| `E-AUTH-003` | Permission/session authorization | Save endpoint returned HTTP 403 or the session lacks permission. | Log out and back in. If it continues, ask the administrator to check server permissions. |
| `E-AUTH-004` | Rate limiting | Too many requests or failed login attempts. | Wait briefly before trying again. |
| `E-SERVER-002` | API connection failure | Browser cannot reach the save API, often due to network, proxy, or stopped Python service. | Check the network and `magic-rewards.service`; then click the save-status indicator to retry. |
| `E-SERVER-003` | Server internal error | API returned HTTP 5xx. | Wait briefly, then click the save-status indicator to retry. If it persists, ask the administrator to inspect the Python service logs. |
| `E-SERVER-004` | Request too large | API returned HTTP 413. | Reduce the amount of data changed in one operation and retry. |
| `E-SERVER-005` | Rejected save request | API returned HTTP 400 or 409, often invalid data or a record conflict. | Check the detailed error text and the input. If it looks valid, report the code and exact message. |
| `E-WISH-001` | Wishes | Missing/invalid wish input or a wish submission/action problem. | Check the wish text, selected student, and the message details. |
| `E-REDEEM-001` | Shop redemption | Insufficient honor coins, exhausted stock, or a redemption request that failed. | Check the student's honor balance, item stock, and the server response. |
| `E-IMPORT-001` | Photo/text score import | Missing photo/text, invalid score format, parse failure, or no student match. The photo workflow uses text extracted by another app; this app does not run OCR itself. | Paste extracted text in the expected format, check each name and score, and resolve unmatched rows before committing. |
| `E-SCORE-001` | Scores and rounds | Invalid score operation, missing score/round state, or an operation involving score records/undo/reset. | Check the selected scoring dimension, value, active round, and the affected records. |
| `E-CLASS-001` | Students and groups | Missing student/group selection, invalid group membership, or a solo-group capacity issue. | Check the selected student/group and membership rules. |
| `E-VALIDATION-001` | General input validation | Required input missing, empty field, invalid selection, or a value that fails a general validation check. | Follow the popup's message and provide the required valid input. |
| `E-UNKNOWN-001` | Unclassified warning/error | A warning or error message did not match a more specific category. | Record the complete message and code, then report both when debugging. |

## How to report a problem

1. Copy the complete popup text, including its `E-...` code.
2. Note what you clicked immediately before it appeared.
3. If the problem concerns saving or login, include the approximate time and whether other users see it too.
4. Never include the teacher password, session cookie, or other secrets in a bug report.

## Implementation notes

- Codes identify broad failure categories, not individual occurrences. Several messages intentionally share a code.
- Code assignment is centralized in `toastErrorCode()` in `script.js`, so popup text and its code stay together.
- Only warning/error toasts are coded; success and informational toasts remain unchanged.
