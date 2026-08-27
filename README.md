# HacknPlan Project Export Importer

A dry-run-first Node.js/TypeScript CLI for reconstructing a HacknPlan project from HacknPlan's CSV export ZIP. It validates the complete archive, builds an explicit plan, maps destination IDs and master data, performs only opted-in writes, resumes safely after interruption, and re-reads the destination for verification.

The importer is intentionally conservative. It never calls a HacknPlan `DELETE` endpoint, never modifies the source project, never guesses email addresses or destination IDs, and never treats a successful `POST` as proof that the full import is correct.

HacknPlan's public API is still a beta `v0` API. Review the generated plan and reports before every execution.

## Supported exports

The current parser understands the standard HacknPlan project export files:

```text
project_data.csv
boards_data.csv
milestones_data.csv
project_users_data.csv
workitem_data.csv
subtasks_data.csv
workitem_users_data.csv
workitem_dependencies_data.csv
workitem_tags_data.csv
workitem_worklogs_data.csv
categories_data.csv
tags_data.csv
design_element_types_data.csv
stages_data.csv
importance_levels_data.csv
```

Empty relationship files are valid. The parser supports UTF-8 BOMs, quoted commas, embedded newlines, and empty descriptions. Missing required columns, malformed records, duplicate entity IDs, inconsistent project IDs, or dangling references are fatal preflight errors. Additional columns from a future beta export are retained as a warning instead of silently changing import behavior.

The ZIP is read with entry-count, path, compression, per-entry, and total-uncompressed-size guards. Archive entries are never extracted to disk.

## Requirements and installation

- Node.js 20 or newer
- A HacknPlan export ZIP
- A HacknPlan API key only for live inspection, verification, or execution

```bash
git clone <repository-url>
cd hacknplanImporter
npm install
npm run importer -- --help
```

The repository uses a `pnpm-lock.yaml`; `pnpm install` is also supported.

## Local visual editor

Start the browser-based planning workspace:

```bash
npm run ui
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173). The server binds only to the
local loopback interface. The API key stays on the server and is never returned to browser code.
Uploading, editing, generating, and downloading a plan are local operations; only the separately
confirmed Execute action contacts HacknPlan or permits writes.

In the editor you can:

- include or exclude boards and work items
- choose the new destination-project name and rename milestones and retained boards
- select only the source-project people who should be mapped or invited; nobody is selected by default
- leave **Restore ticket assignments** off (the default) to import every ticket unassigned, or enable it to restore assignments only for selected people
- review the cost metric automatically reused from the ZIP export
- retain a ticket-ID selection such as `1-20,24`
- bulk-assign every included ticket to a stage such as `Planned`
- search the source data and edit titles, descriptions, boards, stages, categories, priorities,
  and estimated costs before planning
- download the resulting `import-plan.json` and its matching `edit-manifest.json`

Generating a plan writes an isolated report bundle so a second browser tab cannot overwrite the
first tab's work:

```text
reports/ui-sessions/<session-id>/revisions/<plan-revision>/edit-manifest.json
reports/ui-sessions/<session-id>/revisions/<plan-revision>/import-plan.json
```

The schema-v4 edit manifest contains the complete board, work-item, milestone-name, user, and
assignment-policy selection. It is tied to the source project and exact ZIP SHA-256 and preserves
immutable source IDs. Older schema-v1, schema-v2, and schema-v3 manifests remain supported. Apply a manifest in the CLI by
passing the same unmodified source ZIP:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --edit-manifest "reports/ui-sessions/<session-id>/revisions/<plan-revision>/edit-manifest.json" \
  --create-project
```

That command remains a dry run. Review the session's `import-plan.json`, then add `--execute` only
when you intend to create data in HacknPlan. Every resume must use the same ZIP and edit manifest
so the saved source-ID mappings continue to describe the same selected dataset.

### Reusing an export as a template

Creating a project requires a string `costMetric`, while the CSV stores a numeric `CostMetricId`.
The importer converts the known export IDs (`1` = `hours`, `2` = `days`, `3` = `points`) and reuses
that value automatically. The editor displays the ZIP value as read-only because it is part of the
source project rather than an import-shaping choice. This also lets an export serve as a template
after its original HacknPlan project has been deleted or is no longer accessible.

An explicit CLI `--cost-metric` remains available as a forward-compatibility override for an
unknown future export ID. Overrides are bound to the reviewed plan revision, so changing one
invalidates a previously confirmed execution token.

### Execute from the UI

With `HACKNPLAN_API_KEY` configured in `.env`, generate the plan and use **Create project in
HacknPlan**. The confirmation dialog shows the exact new project name and selected counts, then
requires you to type that project name and acknowledge that real data will be created. When the
plan safely matches an incomplete saved import, the action is instead labeled **Resume project
import** and identifies the confirmed destination project ID.

The **People to add** section is opt-in. Selecting a person retains that source user for mapping
and invitation. **Restore ticket assignments** is a separate option and is off by default: with it
off, every imported ticket is unassigned even when people are added to the project; with it on,
assignments are restored only for selected people. Worklogs belonging to unselected people are
omitted. During execution, an existing destination member is reused. A missing member is invited
only when the live source lookup provides an authoritative email address. The execution
confirmation shows both the selected-person count and assignment policy.

On the first execution, the importer creates a new HacknPlan project. HacknPlan's empty automatic
board may be renamed and reused for the first retained board; other retained boards are created.
The source project is never renamed or modified. If execution was previously started for that exact
shaped import and a destination project ID was safely recorded, Retry/Resume uses its saved state
and the same destination project. This also works after restarting the UI or upgrading the tool:
state files for the exact ZIP are validated against the plan's mutation-affecting data, and one
unambiguous compatible state is reused even if its older plan-revision hash differs. Multiple
matching states, malformed state, an unconfirmed destination, or an unresolved project-creation
attempt blocks execution instead of guessing. If an attempt ends without a confirmed destination
ID, inspect HacknPlan and the local reports/state before proceeding; do not delete the state to
force another create-project request.

Execution is bound to an immutable in-memory manifest and user-mapping revision plus a private
per-attempt snapshot; editing either downloadable file after confirmation cannot change what that
UI execution runs.
Only one UI execution can run at a time, and the shared CLI layer also holds an exclusive filesystem
lock for the selected state path so another UI/CLI process cannot execute the same import
concurrently. Once an attempt starts, that browser session cannot reshape the plan; upload the ZIP
again to begin a different import. The UI reuses the CLI's live preflight, rate limiting, resumable
state, reports, and post-import verification. It never performs cleanup or calls a DELETE endpoint.

A new project can be created before all destination master-data compatibility is known. If a later
check fails, HacknPlan may contain an empty or partially reconstructed project. Review the reported
blocker and resume the same plan; the importer preserves state and does not automatically delete or
roll back that project.

## API key and minimum scopes

Create a dedicated key in HacknPlan:

```text
Avatar → Settings → API → Create
```

Select only:

```text
Projects Read
Projects Admin
Work Items Read
Work Items Write
```

These are the minimum inferred scopes for the operations used here. HacknPlan's Swagger document does not annotate scopes per endpoint. Design Model scopes are not needed when the export contains no design-model data. Workspace scopes are needed only when the selected project-creation workflow requires an explicit workspace operation outside this importer.

Copy the example environment file and insert the key locally:

```bash
cp .env.example .env
```

```dotenv
HACKNPLAN_API_KEY=your_key_here
```

`.env`, generated state, reports, logs, and ZIP files are ignored by Git. The key is read only from `HACKNPLAN_API_KEY`, sent as `Authorization: ApiKey …`, and redacted from logs and errors. Do not paste a key into command-line arguments, reports, source files, tests, or support messages.

## Dry run—the default

```bash
npm run importer -- --zip "./Moderator Madness_exportdata.zip"
```

or explicitly:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --dry-run
```

Without `--execute`, the CLI performs no remote mutation. It parses and validates the ZIP, computes its SHA-256 hash, scans relationships and attachment placeholders, and writes an offline plan. If an API key and target are available, it also performs read-only authentication, source lookup, destination inspection, master-data mapping, user resolution, and conflict detection.

An API key is not required for archive-only analysis. Missing live information is then shown as unresolved rather than invented.

## Create a new destination project

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --create-project \
  --execute
```

Optional explicit creation values:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --create-project \
  --project-name "Moderator Madness" \
  --cost-metric "Hours" \
  --hours-per-day 8 \
  --workspace-id 123 \
  --execute
```

The live create-project schema requires a string `costMetric`, so the importer converts the ZIP's
known numeric `CostMetricId` to its API name and reuses it automatically. `--cost-metric` overrides
that conversion and is normally needed only if HacknPlan introduces an unknown export ID.

HacknPlan does not document automatic default-board creation as an invariant. After creating a project, the importer inspects the project and boards. A single empty board may be reused only when the state proves this importer just created the destination; otherwise source boards are created normally. Nothing is deleted if an extra board exists.

## Import into an existing project

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --target-project-id 123456 \
  --execute
```

The destination is inspected before writes. A destination with existing work items is rejected by default. To deliberately perform a non-destructive merge:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --target-project-id 123456 \
  --allow-nonempty-target \
  --execute
```

This override never authorizes deletion, cleanup, replacement, or modification of unrelated destination data.

## Personal/free accounts and master data

HacknPlan Personal does not currently expose normal master-data customization. The importer reads destination categories, stages, and importance levels and maps them by normalized name:

- trim leading/trailing whitespace
- case-insensitive
- otherwise exact

Numeric source IDs are never reused. Missing or ambiguous required values stop work-item creation and are listed with the available destination values.

`--allow-master-data-create` is an advanced opt-in. It is attempted only for entities whose current API contract is sufficiently specified and whose subscription permits it. The live Swagger does not document the accepted stage-status enum, so the importer will not invent a missing stage status. A subscription or schema rejection is reported without deleting anything.

## Users, mappings, and invitations

Exported project-user rows contain no email address. The importer tries to read the live source project's users and matches primarily by HacknPlan user ID. It then maps existing destination members by authoritative global ID/email.

In the local UI, choose people under **Shape import → People to add**. Nobody is selected by
default. Generating a UI plan with one or more selected people binds that selection and invitation
permission to the reviewed plan revision; executing that plan automatically enables the same
`--invite-users` behavior. Downloaded manifests retain the selection, but a manual CLI execution
still requires the explicit `--invite-users` flag before invitations are allowed.

Generated mappings are written to:

```text
reports/user-mapping.json
```

Unresolved values remain `null`. You can safely populate authoritative values and rerun. Never synthesize an email from a username.

Execution does not send invitations unless `--invite-users` is also present:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --target-project-id 123456 \
  --invite-users \
  --execute
```

HacknPlan has no public pending-invitation listing endpoint. Local import state is therefore the duplicate-invitation guard. A successfully sent invitation that remains pending is reported; assignments wait until the invited user can be authoritatively re-read as a destination member.

An unresolved assignment does not abort otherwise safe work-item restoration. Each unresolved row reports source work-item ID/title, source user ID/username, and reason.

## Dates and descriptions

Export timestamps often have no UTC offset. Raw values are always retained. Historical creation, update, completion, creator, and joining timestamps cannot be written through the supported API.

Importable start/due dates without an offset require an explicit IANA timezone:

```text
--source-timezone Asia/Singapore
```

The importer never silently treats an offset-less date as UTC.

Descriptions are sent unchanged, including empty strings, blank lines, and `$1`/`$2`-style tokens. `--append-source-metadata` is the only option that permits adding immutable timestamp notes; it is off by default.

## Attachment placeholders and optional recovery

Every description is scanned for `$N` tokens and reported in:

```text
reports/attachment-placeholders.json
```

The normal CSV ZIP contains neither attachment binaries nor token-to-file metadata, so no token is removed or rewritten.

Optional live recovery is explicit:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --target-project-id 123456 \
  --copy-attachments-from-source \
  --attachment-form-field file \
  --execute
```

The live Swagger declares an attachment upload endpoint but does not specify its multipart field name. For that reason execution requires a field name that you have independently verified; the importer will not guess one. Downloads are accepted only from safe HTTPS URLs, the API key is never forwarded to the file host, and `--max-attachment-bytes` defaults to Personal's current 5 MiB per-file limit.

By default, downloads are restricted to the configured HacknPlan API host. If current attachment metadata points at a separate trusted file host, allow that exact host explicitly (repeat the option for multiple hosts):

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --target-project-id 123456 \
  --copy-attachments-from-source \
  --attachment-form-field file \
  --attachment-download-host files.example.invalid \
  --execute
```

Do not allow a host you have not independently verified from current HacknPlan attachment metadata.

Re-upload order, card-picture toggling, and `$N` placeholder relinking are verified where possible but cannot be guaranteed by the current API. Attachment failures are isolated from the core import and reported.

## Resume and duplicate protection

Execution state is saved atomically after every successfully created major resource:

```text
.import-state/<zip-sha256>.json
```

It records the archive hash, source/destination project IDs, old-to-new mappings, completed per-item operations and phases, recoverable/fatal failures, timestamps, and tool version. It never stores the API key.

On rerun, mapped destination objects are validated before work resumes. A crash after item 40 resumes with the next unmapped source ID instead of matching by title or creating duplicates. State from a different ZIP hash or source project is rejected.

For an originally empty existing target, the CLI accepts the now-nonempty destination as a safe resume only when the complete live work-item ID set exactly equals the IDs persisted in that archive's state. Missing or unexpected IDs block before mutation. A deliberately nonempty merge must repeat `--allow-nonempty-target` on every resume because unrelated pre-existing items are intentionally not claimed by importer state. The same exact-ID check protects importer-created project resumes from ambiguous committed-but-unrecorded work-item requests.

HacknPlan v0 does not expose idempotency keys. There is therefore an unavoidable narrow ambiguity if the server commits a mutation but the network loses its response before the generated ID can be persisted. The client performs the bounded transient retries required by the API workflow, records failures, and never guesses a mapping; inspect the destination and state before retrying an operation after such an ambiguous transport failure.

For project creation specifically, the importer atomically saves a `projectCreationAttempt` marker
before sending the POST. A pending or ambiguous marker with no confirmed destination ID blocks all
later create-mode runs, including after a restart. Do not delete the marker or state simply to force
a retry. If inspection confirms that HacknPlan did create the project, recover by rerunning with the
same ZIP, edit manifest, and state file while explicitly targeting the confirmed ID:

```bash
npm run importer -- \
  --zip "./Moderator Madness_exportdata.zip" \
  --edit-manifest "reports/ui-sessions/<session-id>/revisions/<plan-revision>/edit-manifest.json" \
  --state ".import-state/ui/<matching-state-file>.json" \
  --target-project-id <confirmed-project-id> \
  --execute
```

That recovery validates and binds the supplied project ID, marks it as the importer-created
destination, clears the ambiguous marker atomically, and continues without another project-create
POST. If no matching project exists, keep the state and investigate the failed request before
choosing a genuinely new import/state.

Do not delete the state file while an execution is incomplete. Duplicate titles are valid and are never used as the work-item idempotency key.

Live execution also creates an exclusive sibling lock named `<state-file>.execution.lock`. It is
released automatically on a normal exit and is never deleted merely because it looks old. If a
crash leaves one behind, confirm that no importer process is still running before removing it
manually; removing a live lock can permit duplicate remote mutations.

Use `--state-dir <directory>` to relocate hash-named state, or `--state <file>` to pin one explicit state file. `--report-dir <directory>` relocates reports. A custom `--user-mapping <file>` is both consumed and atomically updated while the standard report copy is still produced.

Missing tags are mapped by exact normalized name. Creation is disabled by default; `--create-missing-tags` is the explicit opt-in when the account and API support it. Missing stages always fail closed because the current Swagger does not define the accepted stage-status values.

## Verification-only mode

```bash
npm run importer -- \
  --verify \
  --target-project-id 123456 \
  --state ".import-state/<zip-sha256>.json"
```

Verification is read-only. After normal execution it is also run automatically. The verifier independently re-reads the destination and checks mapped project resources, titles, descriptions, boards/backlog, categories, stages, importance, and resolvable assignments. Differences are written rather than hidden behind successful HTTP statuses.

Exact card ordering is not a verification requirement because HacknPlan exports do not include a reliable `boardIndex`.

## Reports

The report directory defaults to `reports/` and contains:

```text
preflight-report.json
import-plan.json
id-mapping.json
user-mapping.json
unresolved-assignments.json
attachment-placeholders.json
import-result.json
verification-report.json
final-summary.md
```

Visual-editor plan revisions contain the same report set plus `edit-manifest.json` beneath
`reports/ui-sessions/<session-id>/revisions/<plan-revision>/`. Each execution attempt writes its own
result bundle beneath that revision's `executions/<job-id>/` directory.

Generated reports distinguish:

```text
RESTORED
PARTIALLY RESTORED
NOT RESTORABLE THROUGH CURRENT API
NOT PRESENT IN EXPORT
SKIPPED BY SUBSCRIPTION LIMIT
UNRESOLVED
```

Reports can include user emails and project content, so they are ignored by Git and should be handled as sensitive local files.

## Rate limiting and retries

All API traffic passes through one client. It schedules no more than approximately four requests per second with low concurrency, below HacknPlan's documented five-per-second/IP ceiling.

The client retries network errors, `429`, and transient `5xx` responses with bounded exponential backoff and jitter. `Retry-After` is honored when present, although HacknPlan does not promise the header. Invalid or permanent `4xx` requests are not retried. `401` and `403` stop core execution with a scope/permission explanation; explicitly optional premium functionality may be skipped and reported.

## Known limitations

Not restorable through the current API:

- source project, milestone, board, work-item, and relationship IDs
- historical creation/update/completion timestamps and creator identities
- source owner/module configuration (safe current destination defaults are used)
- historical completion time after applying a completed stage
- final/logged cost as historical data
- exact board card ordering without export ordering metadata
- source user emails when the source project is inaccessible
- attachments absent from the ZIP
- guaranteed `$N` attachment-placeholder relinking

Partially restorable or API-dependent:

- automatic/default board identity when the source project cannot be read
- pending invitations
- premium dependencies
- missing master-data creation on Personal
- attachment upload/card-picture behavior due gaps in Swagger
- API-normalized line endings in descriptions

Not present data is reported separately from unsupported data. Empty subtasks, dependencies, tags, work logs, and design-model files produce no unnecessary writes.

## Troubleshooting

### `401 Unauthorized`

The key is invalid/revoked or was copied incorrectly. Create a fresh dedicated key and update `.env`.

### `403 Forbidden`

The key lacks a required scope, the underlying user lacks project permission, or the operation requires a subscription feature. Check both key scopes and project membership.

### `LIVE_API_PREFLIGHT_FAILED: HacknPlan network request failed`

A transport fault, not an authorization one. The message names the underlying reason in
parentheses — `ENOTFOUND` for DNS, `ECONNRESET` or `ETIMEDOUT` for a dropped connection, a
`UND_ERR_*` code for a proxy or TLS problem. Nothing was written, so retry the same plan once
connectivity is restored; the retry reuses the saved state.

While the preflight is failing the source project cannot be read at all, so
`PROJECT_COST_METRIC_UNRESOLVED` is deliberately not also reported — it would name a consequence
rather than the cause.

### `PROJECT_COST_METRIC_UNRESOLVED`

The ZIP contains an unrecognized `CostMetricId`, the source project did not provide a usable value,
and no explicit CLI override was given. Pass `--cost-metric`; the browser intentionally keeps this
source setting read-only. See [Reusing an export as a template](#reusing-an-export-as-a-template).

### Missing category, stage, or importance level

Create/select an empty project whose defaults contain the exported names. On Personal, normal master-data customization is unavailable. Do not substitute a similarly named value unless it is actually equivalent.

### Existing target rejected

Select an empty destination. Use `--allow-nonempty-target` only after reviewing the conflict plan and accepting a non-destructive merge.

### State mapping inconsistency

Do not remove destination resources created by an incomplete import. Restore access or inspect the state/report before deciding whether a fresh destination and fresh state are appropriate.

### Saved destination project returns `404`

A `404` does not by itself prove that the destination was deleted; the authenticated API user may
have lost project membership. Confirm the project is absent both in the HacknPlan web app and from
the authenticated project list before retiring any state. If access was removed, restore access and
resume the existing state.

If the destination was deliberately deleted, stop the active UI/importer and archive the matching
state file outside the active state directory instead of destroying it. Then upload the ZIP again
and regenerate the exact shaped plan. The UI must show **Create project in HacknPlan** with no
destination project ID; a page that still says **Resume** is stale and must not be executed.

### `board.projectId` or `board.boardId` must be an integer

Some live board update responses omit documented identity fields even after the update has
committed. Current versions ignore the incomplete update body and read the board back from its
authoritative project/board URL, validating both IDs before continuing. Restart the UI after
updating, regenerate the same shaped plan, confirm the recorded destination project ID, and retry.
The saved state reuses the existing project, milestone, and board; do not delete them or start a
second project.

### Work-item creation reports HTTP `201` as a failure

HacknPlan work-item creation can return either `200` or `201`, and work-item creator and assignee
records embed compact users without the fields returned by full user endpoints. Current versions
accept both successful statuses and decode those compact users separately. If an older version
stopped after showing a generated work-item ID, do not immediately retry: the request committed and
its local source-to-destination mapping must be recovered first to prevent a duplicate.

### `429` or temporary server failures

The importer waits and retries within bounded limits. If failures persist, rerun with the same ZIP and state after HacknPlan recovers.

### Attachment `400`, `409`, or `415`

Check the verified multipart field, file-size/storage limit, URL availability, and current subscription. Core work items remain resumable.

## Development and tests

Tests use mocked fetch transports and generated fixture archives; real credentials are never required.

```bash
npm run typecheck
npm test
npm run build
npm run check
```

Networking tests cover authentication and permission responses, permanent conflicts, throttling, transient failures, timeouts, pagination, and redaction. Safety tests assert that dry run performs no mutation, source paths are never mutated, no `DELETE` request is available, nonempty targets are rejected, and interrupted work-item creation resumes without duplicates.

## Revoke the key afterward

When the migration and verification are complete:

```text
Avatar → Settings → API → Revoke
```

Delete the local `.env` if the key is no longer needed. HacknPlan API keys do not expire automatically.

## Official references audited

- [API introduction](https://hacknplan.com/docs/developers/api-introduction)
- [Authentication and scopes](https://hacknplan.com/docs/developers/api-authentication)
- [Live API reference](https://hacknplan.com/docs/developers/api-reference)
- [API limitations and rate limit](https://hacknplan.com/docs/developers/api-limitations-recommendations)
- [HacknPlan pricing and plan capabilities](https://hacknplan.com/pricing)
