# HacknPlan API audit

Audited on 2026-08-25 before implementation.

Primary source: `https://api.hacknplan.com/swagger/docs/v0`

```text
OpenAPI: 2.0
API version: v0 (beta)
Host: api.hacknplan.com
Scheme: HTTPS
Downloaded document SHA-256:
9d9b2e34cf1b7c7d9cc5d05222feb87352116b1df74b1cdca3ae6113c3d6baf7
```

Supporting official pages:

- https://hacknplan.com/docs/developers/api-reference
- https://hacknplan.com/docs/developers/api-authentication
- https://hacknplan.com/docs/developers/api-limitations-recommendations
- https://hacknplan.com/docs/tasks/attachments
- https://hacknplan.com/docs/tasks/dependencies
- https://hacknplan.com/pricing

## Import-relevant verified behavior

- Authentication is `Authorization: ApiKey <key>`.
- The documented ceiling is 5 requests/second/IP. This importer targets 4 requests/second with low concurrency.
- `POST /v0/projects` requires string `name` and `costMetric`; the export's numeric `CostMetricId`
  must first be converted to the corresponding API name.
- A project response exposes `defaultBoardId`, but automatic board creation is not documented as an invariant.
- Project users expose email under `projectUser.user.email`.
- `POST /v0/projects/{id}/users` can return 200 for invitation sent or 201 with a newly added user. There is no public pending-invitation listing endpoint.
- Milestone create accepts `name`, `generalInfo`, `startDate`, and `dueDate`. It has no description field.
- Board create/patch accepts `name`, `description`, `generalInfo`, dates, and `milestoneId`.
- Reusing HacknPlan's automatic board uses full `PUT` replacement. Source-null dates and milestone
  membership are omitted from that complete payload so the documented PUT semantics reset them;
  PATCH does not reliably clear those generated values when sent as JSON `null`.
- The live board PATCH response has been observed omitting the documented `projectId` and
  `boardId`. After updating a known board, the client therefore discards the incomplete response
  body and reads the board from its authoritative project/board URL. That read remains strict and
  both returned IDs must match the request path.
- Category, stage, and importance-level list endpoints return raw arrays.
- Work-item listing is paged and has a maximum page size of 100. `boardId=0` is documented as the backlog filter.
- Work-item creation has returned both the live-Swagger `200` and the generic create status `201`;
  both are accepted. Its embedded creator is a compact user without `email` or `creationDate`,
  while full user/member endpoints remain strictly decoded.
- Work-item `assignedUsers` entries contain normal membership fields, but their nested users use
  the same compact representation without `email` or `creationDate`. Work-item assignees therefore
  use a scoped compact decoder; project-user list/read responses remain strict.
- Work-item create has no `stageId`; PATCH supports `stageId` and must follow creation.
- Assignment, dependency, and tag relationship endpoints accept a bare integer JSON body. Subtask creation accepts a bare JSON string.
- Attachment listing is paged. Attachment metadata contains a file URL and size.
- Attachment upload exists, but Swagger declares neither `multipart/form-data` nor a multipart field name.
- Card-picture update is described as set/unset with no body, which behaves like a toggle and requires read-before-write verification.

## Deliberate safety decisions for specification gaps

- Convert only the known export `CostMetricId` values (`1` = `hours`, `2` = `days`, `3` = `points`).
  Unknown IDs are not guessed: use the authoritative live-source value or an explicit CLI
  `--cost-metric` override, which is bound to the reviewed plan revision.
- Never infer the source default board from CSV data.
- Never resend an invitation recorded as sent in local state.
- Never create a missing stage from an undocumented status enum value.
- Never upload an attachment without an explicitly supplied, independently verified multipart field name.
- Never send the API key to a file URL returned by the API.
- Never claim that re-upload order recreates `$N` description-token relationships.
- Tolerate and validate both object and array milestone update responses because the live schema conflicts with its endpoint description.
- Tolerate a missing board `projectId` only on a project-scoped create response. After update or
  patch, require a complete authoritative read whose project and board IDs match the request URL.
- Honor `Retry-After` if present, but do not assume HacknPlan will return it.

This file records the contract used for this release. Because `v0` is beta, rerun the audit before updating endpoint behavior.
