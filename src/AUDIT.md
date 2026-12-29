# Audit trail

```text
API request ── commits ──> publisher.publish(Fact, data)
                              envelope: { correlation_id, actor, published_at } ← the context (nestjs-context)
   bus ── rule { source: [<project>] } ──> <stage>-<project>-adt-record-audit-event-q ──> AuditTrailHandler
                                                                    catalogue.actionsOf(name)
                                                                    ├─ none → skipped (no row, no failure)
                                                                    └─ actor?(fact) → map(fact, { name, actor }) → rows → one insert … on conflict do nothing
                                                                       failure → thrown → SQS redelivers → DLQ
                                                                       foreign key refused + onMissingReference 'discard' → logged, acknowledged
API Histórico ──> AuditTrailService.list({ organization_id, … }) ──> audit_event
```

## The table — `auditTables(schema, options?)`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `audit_event_id` | text (`aud_…`) | no | Prefixed id; the cursor's tie-breaker |
| `organization_id` | text | yes | Whose data changed; `null` = a person's own account |
| `workspace_id` | text | yes | Narrows the organization; only with one |
| `actor_user_id` | text | yes | Who acted; set exactly for `user` and `operator` |
| `session_id` | text | yes | The sign-in; only with a person |
| `actor_kind` | text | no | `user` · `operator` · `system` · `provider` |
| `client` | text | yes | The OAuth client of the session |
| `ip_address`, `user_agent` | text | yes | Only for `user` and `operator` |
| `correlation_id` | text | yes | The operation that published; named `correlationColumn` when the project gives one (`correlation_code`) |
| each of `scopeColumns` | text | yes | A project's further scope (`store_location_id`); only with an organization |
| `action` | text | no | One of the catalogue |
| `subject` | jsonb | no | The ids the action is about — no foreign key |
| `changes` | jsonb | no | `{ field: { before, after } }`, `{}` by default |
| `fact_reference` | text | no | `<action>:<fact identifier>` — `<action>:<event>:<fact identifier>` when the action is recorded from several events, since an identifier is unique only per event (EVT-7); unique |
| `occurred_at` | timestamptz | no | When it happened, by the producer's clock |
| `created_at` | timestamptz | no | When the trail wrote it (the database's clock) |
| `is_test` | boolean | no | Added by the schema builder; `true` inside a test (`runInTest` of `nestjs-context`). Outside one, `list` and `get` answer no test row |

Checks: `audit_event_actor_kind_check`, `audit_event_actor_check` (`(actor_user_id is not null) = (actor_kind in ('user','operator'))`), `audit_event_session_check` (`session_id is null or actor_user_id is not null`), `audit_event_origin_check` (`actor_kind in ('user','operator') or num_nonnulls(ip_address, user_agent) = 0`), `audit_event_workspace_check`, and `audit_event_<column>_check` (`<column> is null or organization_id is not null`) per scope column. Indexes: unique `fact_reference`; `(organization_id, occurred_at desc, audit_event_id desc)`; `(actor_user_id, occurred_at desc)`; `(<correlation column>)`.

`options` is `{ scopeColumns?, correlationColumn? }` — snake_case names, none of the columns above, none twice (refused at boot otherwise). Pass the same value to `AuditTrailModule.register`. A project that declares its own `audit_event` (foreign keys, its own index names) keeps these columns and passes the layout to the module alone; the write names no conflict target, so any unique constraint that keys a fact — `fact_reference` alone, or with `organization_id` — makes a redelivery write nothing.

Append-only: the lib has no statement that updates or deletes a row, and the store's only writes are the insert.

## The catalogue

| Export | Description |
|---|---|
| `defineAuditAction({ action, subject, changes?, from, actor?, map })` | One action. `action` is `<subject>_<past participle>` in snake_case (a regular verb in `-ed`, or one of `IRREGULAR_PAST_PARTICIPLES`; an irregular one keeps its form under `re`/`un` — `inspection_redone`; a phrasal verb ends in its particle, one of `PHRASAL_PARTICLES` — `order_picked_up`; one of `REACHED_STATES` names the state reached — `shipment_ready`); `subject` a zod object; `changes` the snake_case fields it records; `from` one `defineEvent` contract or a list (an object-shaped event must declare `identifier`); `actor(fact, { name, actor })`, optional, returns the row's actor block when the fact names the person better than the envelope (a sign-up before any session) — consistent as the envelope's is; `map(fact, { name, actor })` — `actor` the row's block — returns `{ organization_id, workspace_id?, scope?, subject, changes?, occurred_at? }` or `null` when the fact is not this action's. Refused at definition, so a bad catalogue fails the boot |
| `defineAuditCatalogue(actions)` | The closed set: each name once. `names`, `events`, `actionsOf(event)`, `has(action)`, `schema` (a zod enum of the names, for the history filter and the OpenAPI union) |

The key names the event when the action has several `from`: adding a second event to an existing action changes the key of the first one's facts, so a fact redelivered across that deploy can be written twice.

Several actions may share one fact; each writes its own row (`member_role_changed:<id>`, `member_suspended:<id>`). The rows of one fact are all built before any is written, and written in one statement: a fact that breaks one of its actions writes none, and its retry writes them all.

### What the worker refuses — `audit.fact_invalid`

A payload that breaks its event's schema, a payload without `identifier`, a `map` that returns neither a row nor `null`, no `organization_id` (it is stated, `null` included — never defaulted), a blank `workspace_id` or one without an organization, a `scope` that is no object, names a column `scopeColumns` does not declare, holds a blank id or one without an organization, an `actor` that returns an inconsistent block, a `subject` off the action's schema, a change of an undeclared field, a change that is not `{ before, after }`, an `occurred_at` that is no instant. The reason names paths, never values. The record is retried and parked in the DLQ.

`occurred_at` is `map`'s when it returns one, else the envelope's `published_at`, else the worker's clock.

## Who acted

| Export | Description |
|---|---|
| `auditActor()` | `{ actor_kind, actor_user_id, session_id, client, ip_address, user_agent, correlation_id }` of the operation in flight, by `actorOfContext` of `@turystack/nestjs-events` — the mapping the publisher uses for every envelope |
| `registerAuditContext(reader)` | The inversion: `@turystack/nestjs-context` registers its context reader at boot and unregisters it at shutdown. Kept on `globalThis`, so two copies of this package share it |
| `declareProvider(name)` | A webhook declares its provider: the context's `provider` is set and everything the operation publishes is `provider`. `false` outside a scope; throws when no context reader is registered |

The worker never trusts the payload for the actor: the row's block is the envelope's, and an envelope without one (an app without `nestjs-context`, an older publisher) is written as `system`. A malformed or inconsistent block is dropped by `nestjs-events` on read, reaches the worker as `actor_rejected: true`, and is logged as a warning before the row is written as `system`.

A request with no session — a password reset by a mailed token, a sign-up through an invitation — is `system` too, without address or agent, unless the use-case puts the person it authenticated in the context before publishing.

The correlation id is the server's when the request sent none, or the caller's `x-correlation-id` when it sent a valid one (`@turystack/nestjs-server`): it ties a derived write to its action for tracing, and a client can reuse an id — it is no proof.

## The worker

| Export | Description |
|---|---|
| `AuditTrailHandler` | Undecorated body: `execute(event: DeliveredEvent)` → `AuditTrailService.record(event)` |
| `AUDIT_TRAIL_HANDLER_OPTIONS` | `{ allEvents: true, deduplication: { disabled: … } }` — every event of the project; no idempotency store needed, the insert is idempotent |
| `AuditTrailModule.register({ catalogue, scopeColumns?, correlationColumn?, onMissingReference? })` | Global; `AuditTrailService`, `AUDIT_CATALOGUE` and `AUDIT_TRAIL_OPTIONS`. Refuses to boot without `DatabaseModule` on PostgreSQL or without `audit_event` in the schema, or with a layout `auditColumnsOf` refuses. `onMissingReference`: `throw` (default — the record returns to its queue) or `discard` — a write a foreign key refuses (`23503`, read along the error's `cause` chain) drops the fact's rows, logs a warning with the actions, event, idempotency keys, constraint and detail, and acknowledges the record. For a project whose `audit_event` references organizations and people that are deleted only by a test run's cleanup. `discardConstraints` narrows the discard to the named foreign keys (the organization, the person, the session); any other one — a location a `map` got wrong — still throws. A discard drops every row of the fact, even of an action whose own row was fine |

Declare the handler in the audit domain's folder of the workers app (`domains/audit/` → its domain code). The rule matches the bus by `source` — the project, or `trigger.sources` when the API publishes with another `source`.

## The history — `AuditTrailService`

| Method | Description |
|---|---|
| `record(event)` | Writes the catalogue's rows of one delivered fact in one statement; `{ recorded, duplicates, skipped, discarded }` by action name |
| `list(query)` | `{ items, next_cursor }`, newest first by `(occurred_at, audit_event_id)`. The scope, exactly one of: `organization_id` (a string, or `null` = account-level rows) or `all_organizations: true` — none, a blank id or both throw `audit.scope_required`. Then `workspace_id` (+ `include_organization_wide`), `scope` (`{ <scope column>: id }`), `actor_user_id`, `action` (one or a list, each of the catalogue), `from`/`to` (inclusive), `correlation_id`, `cursor`, `limit` (1–100, default 50) |
| `get(id, scope)` | One row; `scope` is `{ organization_id }` — another organization's row, or an account-level one, is `audit.audit_event_not_found` — or `{ all_organizations: true }` |

The caller passes the scope the session allows (`console`: the session's organization; `backoffice`: `all_organizations: true`): the service reads no session.
