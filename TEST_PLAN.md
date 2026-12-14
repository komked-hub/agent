# Verification Plan — Draft

No implementation exists in this starter kit. Use this checklist when features are built; define test tooling after the stack is approved.

## Authentication and authorization

- Valid and invalid login, password reset, session expiry.
- Each role can access only permitted modules and records.
- Counseling and individual donor/support records are inaccessible to unauthorized users.
- Admin-only configuration endpoints reject unauthorized calls, including direct API requests.

## Receipt workflow

- Each requested input format is accepted or clearly rejected with a useful message.
- OCR values retain provenance and confidence.
- Missing and low-confidence values enter review; no value is invented.
- Duplicate detection flags likely duplicates without silently deleting data.
- Reviewer corrections persist with an audit trail.
- Drive original and accounting-system handoff references are correct.
- Filename fields can be independently edited, removed, reordered, and previewed.
- Folder rules behave as configured; failures remain recoverable.

## Team calendar

- Hover over a date for more than 500 ms. The selection stays unchanged and the details remain closed. Click, tap, or activate the date with the keyboard to open details. Click it again or press Escape to close.
- Count POST requests to `/api/calendar` separately from clock and task requests. Open the dashboard, calendar and team view in quick succession and verify one request for the same month.
- Reload the same signed-in tab after 10 minutes. With browser storage available, verify no additional request until 30 minutes after the initial response. After a longer background pause, verify a single refresh on return.
- Check that a new month loads immediately, returning to a fresh month reuses its data, and manual refresh starts a new 30-minute period.
- Confirm logout and authorization failures clear the calendar cache. A new login must never display another session's saved schedule.

## 콤콤하우스

- For the current snapshot, verify both approved roles on all three views. Confirm timestamp, redaction of upcoming names, rejection of writes and malformed inputs, and no Google requests. Check HTTP 401 without a session in production. Run all live integration scenarios below with mock data only.

- Run `node --test tests/kkh.test.mjs` in apps/ops-hub. With the original ID set via the environment, the mocked round-trip test also checks the pinned file. No live writes.
- With both approved roles, add long and short applications, check the exact target columns, pending status, Seoul timestamp, vacancy checks and hidden contract fields. Simulate a lost reply, retry in the same dialog and verify a single appended row. Verify read-only and emergency stop reject creates.
- Open the drawer and direct route. Check the two source tabs, historical totals, branch filters, duplicate occupants, vacancies and unassigned applicants. Check search and aggregate CSV without names.
- Use synthetic responses for both roles. Verify changed fields, reread, stale update, retry after timeout, disabled writes, formula locks, rejected room collisions, schema drift and unauthenticated rejection.
- Verify administrators alone can bind the source or change layout. With a test fixture, restore the prior cell values and confirm the initial dashboard. Do not modify production responses during QA.

## Configurable pages

- Authorized admins can edit/remove supported page components.
- Non-admin users cannot change page configuration.
- Invalid layouts are rejected safely and changes are auditable.

## Reliability and privacy

- Transient errors retry within configured limits.
- Idempotent resume does not create duplicate records or send duplicate actions.
- Manual rerun works for authorized users and records its actor.
- Failure notifications reach configured administrators.
- Emergency stop halts the selected automation.
- Daily backup is created and can be restored.
- AI processing and retention follow the per-data-type configuration.
- Logs do not expose secrets or unnecessary sensitive content.

## Release checks

- Production contains no `admin/admin` shared login.
- Repository contains no secrets, receipt images, or personal records.
- Recovery and access-control acceptance criteria have named owners.
