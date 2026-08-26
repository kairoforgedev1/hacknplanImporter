# Security policy

Never include a real HacknPlan API key, authorization header, user-mapping report, import-state file, or production export ZIP in an issue, commit, snapshot, or test fixture.

The importer accepts credentials only through `HACKNPLAN_API_KEY`. Generated local files are ignored by Git, but that is not a substitute for access control or secure deletion. Use a dedicated least-privilege key and revoke it when the import is complete.

The visual editor binds only to `127.0.0.1`, validates the local Host/Origin boundary, and keeps the
API key server-side. Its Execute action is bound to a server-issued plan revision, an in-memory
canonical manifest/user mapping and a private per-attempt snapshot; it also requires an exact project-name
confirmation. The UI permits only one mutation job at a time, while the shared CLI layer uses an
exclusive state-path lock to reject concurrent execution from another process. Failed creation is
automatically retryable only when a destination project ID was confirmed. A durable creation-intent
marker also blocks another create request after a process restart until the operator inspects
HacknPlan and explicitly recovers with the confirmed project ID. When a regenerated plan matches
one progressed state from an older plan revision, the UI binds execution to that state and its
confirmed destination ID; invalid, unconfirmed, or multiply matching states fail closed. Do not
proxy or publish the local editor to a network-accessible host.

If a key may have been exposed, revoke it immediately in HacknPlan under `Avatar → Settings → API → Revoke`, create a replacement only if necessary, and inspect the affected project for unexpected activity.

Please report security defects privately to the repository owner. Do not demonstrate a vulnerability against another person's HacknPlan project.
