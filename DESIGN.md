# UX and Design Outline

## Product surfaces

- **Web app:** primary experience for launch.
- **Mobile:** later expansion; initial web must remain responsive enough for phone receipt capture if that is approved.
- **Admin edit page:** authorized users can configure supported page components and finance filename rules.

## Navigation

P0 modules to represent: Communication, Briefing, Finance, Calendar, Tasks, Analytics, and CRM. Final navigation labels, landing page, and role-based visibility are `TBD`.

## Finance experience

- Receipt inbox with source, submitter, received time, review state, and exception indicators.
- Receipt review view showing original file and extracted candidate values together.
- Clear distinction between OCR suggestion and approved data.
- Mark low-confidence/missing fields and likely duplicates for human review.
- Filename-rule editor with independent field rows, drag/reorder controls, edit/remove actions, and live preview.
- Folder-rule settings with validation and an example destination preview.

## Admin configurability

- Page-component editor supports editing/removing supported components.
- Show unsaved changes and preview before applying.
- Confirm destructive removal and record who changed configuration.
- Enforce admin role on the server.

The operations hub currently offers the existing administrator and team member roles. Administrators can create active accounts, assign either role, and set other accounts' login status. Account changes are audited. Every signed-in user can change their own password from 계정 관리. The detailed module-level access matrix is `TBD`.

Approved accounts have a display name for task assignments. A task selected from the team roster is linked to one account. Earlier name-only tasks appear for a unique matching name. A contact is visible to the team member who registers it and to administrators. The receipt reader runs in the browser and displays OCR suggestions beside the image for the user to verify.

## 콤콤하우스

The read-only production snapshot can receive signed updates from a separately approved standalone Apps Script every 30 minutes. The trigger reads only permitted ranges. The server encrypts the latest projection in Vercel runtime cache for up to two hours. Cache eviction or expiry restores the manually supplied baseline with a visible warning. Without activation, the production mode is a manually refreshed, read-only snapshot. It takes precedence over the live integration below. Only approved administrators and members can view current resident names, rooms, stay type, move and contract dates, aggregate statistics and anonymous upcoming stays. The operator replaces the production secret and deploys again to refresh. No public sharing, client persistence, Google sign-in, application changes or write access in this mode.

### Live integration (inactive in snapshot mode)

The existing drawer opens `#kkh`. Google Sheets remains the source of record. Approved administrators and members can read and update operational fields across branches. Only administrators can configure the pinned source or edit page layouts. Approved administrators and team members may also append a new row directly to 장기신청서 or 단기신청서 from the web app. The original forms remain available. Deletion, personal exports and additional retention are TBD.

New rows require a name, branch and status. The initial status is 대기자. A current occupant must have an available room. The form choice determines the stay type at creation. Optional category and dates are stored only if entered. Contract dates apply to long stays only. The server assigns a Seoul timestamp and uses Sheets appendCells with an opaque retry marker in the same atomic batch. The marker contains only a request fingerprint and timestamp in workbook developer metadata. Retrying within the same dialog checks the original request and verifies the saved row. Opening a new dialog starts a separate request. Appending a spreadsheet row does not submit a Google Forms response.

시트 대시보드 opens the read-only view of 🖥️대시보드 by its tab ID. It displays the sheet’s formatted totals and year columns, branch room records with move and contract history, and the full waitlist with status and interview fields. The sheet's 총 지점 formula counts operational rooms, so the web label is 운영 호실. The separate 입주 현황 panel reads columns A–F of 시트23 by its tab ID. Both views use the existing approved member and administrator roles.

입주 운영 reads selected columns of 장기신청서 and 단기신청서 plus the room inventory and long-form historical totals from 🖥️대시보드. It returns name, affiliation category, site, room, occupancy status, stay type, move dates and applicable contract dates. No personal rows are copied into Supabase, browser storage or logs. CSV contains only aggregate room counts. Refresh on opening, manually and every five minutes while visible outside the editor. 입주자 and 퇴주예정자 count as current. Count an occupied room once, show overlapping records separately, and flag a contract end or fallback departure date within 60 days or overdue.

Identify a submission by tab ID and timestamp. Compare the version of the relevant cells on a fresh read, patch only changed cells, and verify by rereading. Replay with identical values is a no-op. This optimistic check cannot exclude an external edit between the final read and Sheets batch update. Preserve formulas, name, role and original response timestamp. Log opaque operation hashes and state only. Layout changes retain existing administrator audit controls.

## Accessibility and responsive behavior

Use keyboard-accessible controls, readable contrast, clear error messages, and responsive layouts. Confirm the design system and localization strategy before implementation.


## Read-only team sources

The six confirmed sources are pinned server-side. Their identifiers, channel metrics and chat rows stay outside source control. Existing Google Drive sharing applies to source links. Receipt export must skip the pinned report and folder. The team channel view includes all eleven source labels. Parenthesized view counts are text with no inferred meaning. Channel and chat captures are manually replaced. Chatting in the app remains separate from sheet history. The chat log maps 이름 to author and 대상 to recipient and leaves blank recipients unspecified. Approved administrators and members can view the read-only team history, including blank recipients, under the same access policy as team messages. Retention of older versions is TBD.
