<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/nestjs-audit</h1>
  <p>An append-only audit trail for NestJS: who changed what, when and from where.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/nestjs-audit"><img src="https://img.shields.io/npm/v/@turystack/nestjs-audit" alt="npm version" /></a>
    <a href="https://github.com/turystack/nestjs-audit/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/nestjs-audit/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/nestjs-audit/actions/workflows/tests.yml"><img src="https://github.com/turystack/nestjs-audit/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/nestjs-audit/actions/workflows/build.yml"><img src="https://github.com/turystack/nestjs-audit/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/nestjs-audit/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/nestjs-audit/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/nestjs-audit">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/nestjs-audit">npm</a> ·
    <a href="https://github.com/turystack/nestjs-audit/issues">Issues</a>
  </p>
</div>

## What it solves

- **A closed catalogue:** only the actions the product declares are recorded.
- **One worker** that reads every event of the project and writes the ones in the catalogue, once each.
- **The actor from the envelope**, never from the payload.
- **A history to read** by organization, person, action and period.

## Installation

```bash
pnpm add @turystack/nestjs-audit --registry=https://registry.npmjs.org/
```

### Peer dependencies

```bash
pnpm add @nestjs/common @nestjs/core @turystack/exceptions @turystack/nestjs-database @turystack/nestjs-events @turystack/nestjs-logger drizzle-orm reflect-metadata zod --registry=https://registry.npmjs.org/
```

`@turystack/nestjs-context` in the API (with `@turystack/nestjs-server` and `@turystack/nestjs-access`) is what fills the actor block; without it every event is `system`.

## Usage

```ts
// domains/audit/src/audit.catalogue.ts — the closed set
export const memberRoleChanged = defineAuditAction({
  action: 'member_role_changed',
  subject: z.object({ membership_id: z.string(), user_id: z.string() }),
  changes: ['role_id'],
  from: MembershipUpdated,                       // a defineEvent contract, or a list of them
  map: (fact) =>
    fact.role_id === fact.previous.role_id
      ? null                                      // not this action's fact
      : {
          organization_id: fact.organization_id,  // whose data changed; null = a person's own account
          workspace_id: fact.workspace_id,
          subject: { membership_id: fact.membership_id, user_id: fact.user_id },
          changes: { role_id: { before: fact.previous.role_id, after: fact.role_id } },
          occurred_at: fact.updated_at,
        },
})

export const auditCatalogue = defineAuditCatalogue([memberRoleChanged /* , … */])
```

```ts
// the schema — the project's migrations create the table
export const databaseSchema = defineDatabaseSchema((schema) => ({
  ...eventOutboxTables(schema),
  ...auditTables(schema),
}))
```

```ts
// apps/workers/src/domains/audit/record-audit-event.handler.ts
// <stage>-<project>-adt-record-audit-event-fn: one rule (every event of the project) → its queue → this function
@Handler('eventbridge-sqs', AUDIT_TRAIL_HANDLER_OPTIONS, { queue: { maxReceive: 5 } })
export class RecordAuditEventHandler extends AuditTrailHandler {}

// its module
@Module({
  imports: [WorkersModule.register({ project: 'acme' }), DatabaseModule.register({ … }), AuditTrailModule.register({ catalogue: auditCatalogue })],
  providers: [RecordAuditEventHandler],
})
export class RecordAuditEventModule {}
```

```ts
// a project whose audit_event has more scope columns, references its organizations and
// people by foreign key, and deletes them only when a test run cleans up
const layout = {
  scopeColumns: ['store_location_id'],
  correlationColumn: 'correlation_code',
}

...auditTables(schema, layout)                    // the schema

AuditTrailModule.register({                       // the worker
  catalogue: auditCatalogue,
  ...layout,
  onMissingReference: 'discard',                  // a row naming a deleted organization or person: logged, dropped, acknowledged
  discardConstraints: ['audit_event_organization_fk', 'audit_event_actor_user_fk'], // only these; any other foreign key throws
})

defineAuditAction({
  action: 'store_location_updated',
  // …
  map: (fact) => ({
    organization_id: fact.organization_id,
    scope: { store_location_id: fact.store_location_id },
    subject: { store_location_id: fact.store_location_id },
  }),
})

defineAuditAction({
  action: 'user_created',
  // …
  // a sign-up publishes before any session carried the person: the fact names them
  actor: (fact, { actor }) =>
    actor.actor_user_id ? actor : { ...SYSTEM_ACTOR, actor_kind: 'user', actor_user_id: fact.user_id },
  map: (fact) => ({ organization_id: null, subject: { user_id: fact.user_id } }),
})
```

```ts
// the API — the Histórico's use-case passes the scope the session allows.
// The scope is stated, never implied: an organization's id, null (account-level rows),
// or all_organizations: true (the backoffice). Missing or blank → audit.scope_required.
const page = await this.auditTrailService.list({
  organization_id: session.organization_id,
  workspace_id: session.workspace_id, include_organization_wide: true,
  actor_user_id: query.actor_user_id, action: query.action,
  from: query.from, to: query.to, cursor: query.cursor, limit: 50,
})
// { items: AuditEvent[], next_cursor: string | null }

const one = await this.auditTrailService.get(id, { organization_id: session.organization_id })
const any = await this.auditTrailService.get(id, { all_organizations: true })   // backoffice
```

```ts
// a webhook: what it publishes is the provider's
// (throws when ContextModule is not registered — never records the provider as the system in silence)
declareProvider('stripe')
```

## Overview

The audit trail for NestJS — who changed what, when and from where, for every action the product declares worth remembering:

- **One append-only table**, `audit_event`, declared by `auditTables(schema)` like the outbox: the project spreads it into its schema and its migrations create it. No update, no delete — anywhere.
- **A closed catalogue**: `defineAuditAction` names each action (`<subject>_<past participle>`), its `subject` schema, the fields it records the change of, the fact(s) it comes from and how a fact becomes its row. `defineAuditCatalogue` closes the set.
- **One generic worker**: an EventBridge rule takes **every** event of the project into the trail's own SQS queue; the worker writes the catalogue's facts and skips the rest. Idempotent (`<action>:<fact identifier>`, or `<action>:<event>:<fact identifier>` for an action recorded from several events — an identifier is unique only per event; `ON CONFLICT DO NOTHING`); a failed write goes back to the queue and never touches the action it records.
- **Who acted comes from the envelope**, never from the payload: every event `@turystack/nestjs-events` publishes carries the actor block (`actor_kind`, `actor_user_id`, `session_id`, `client`, `ip_address`, `user_agent`) read off the authenticated context, beside the correlation id.
- **A history to read**: `list` by organization, workspace, actor, action, period and correlation, cursor-paged by `(occurred_at, audit_event_id)`; `get` by id. Every read states its scope.
- **The project's own layout**: `organization_id` and `workspace_id` always; more scope columns (`scopeColumns: ['store_location_id']`), set only with an organization, and the correlation column under the project's name (`correlationColumn: 'correlation_code'`) — the same options to `auditTables` and `AuditTrailModule.register`.

Rows are `is_test` when the worker writes them inside `runInTestContext` — the producer's test flag does not cross the bus; a project replaying a test run's facts wraps the worker's call.

No erasure: the trail is never redacted nor anonymized.

## Who acted

| The operation | `actor_kind` | `actor_user_id`, `session_id`, `client`, `ip_address`, `user_agent` | `correlation_id` |
|---|---|---|---|
| A signed-in person's request | `user` | from the session and the request | the request's |
| A session on an `operator` audience (`@turystack/nestjs-access`) | `operator` | the same | the request's |
| A webhook after `declareProvider(name)` | `provider` | `null` | the request's |
| A consumer, a scheduler, a script — a write derived from another | `system` | `null` | the original action's, restored by the worker |
| A request with no session (a password reset by a mailed token, a sign-up through an invitation) | `system` | `null` — unless the use-case puts the person it authenticated in the context first (`contextService.setActor`) | the request's |

An envelope whose block is malformed is written as `system` and logged as a warning (`actor_rejected`).

`auditActor()` returns the same block (plus `correlation_id`) for the operation in flight; `@turystack/nestjs-context` registers its reader at boot (`registerAuditContext`), so this package never imports it.

## Errors

| Code | Status | When |
|---|---|---|
| `audit.period_invalid` | 400 | `from` after `to`, or an unreadable instant |
| `audit.action_invalid` | 400 | a filter by an action the catalogue does not hold |
| `audit.cursor_invalid` | 400 | a cursor this history did not hand out |
| `audit.audit_event_not_found` | 404 | no such row, or another organization's |
| `audit.fact_invalid` | 500 (worker only) | a catalogue fact that cannot become its row — retried, then the DLQ |
| `audit.scope_required` | 500 | a read with no scope, a blank one, or two — a bug of the surface, never the client's |

## Architecture

`defineAuditAction` and `defineAuditCatalogue` describe themselves for the
project's architecture document (`packages/architecture`, run by `pnpm
api:generate`): each action is recorded on `globalThis`
(`Symbol.for('@turystack/nestjs-audit:architecture')`) as its name, the keys
of its subject, the fields it records the change of and the events it is
recorded from; the catalogue as the names it holds.
`@turystack/nestjs-audit/architecture` reads it back —
`describeArchitecture()` (alias `describeAuditArchitecture`) returns the
`audit` section, each action marked `catalogued`, the catalogue in `meta`;
`clearAuditArchitecture()` empties it in a test.

Only what the app imports when it boots is there: a definition no module of
the app imports is not recorded, and that is intended — the document
describes what runs, not what is lying in the repository. Names and shapes
only: never a payload, a value or an environment variable.

## Documentation

API reference and the rules: `src/AUDIT.md` and **https://tury.dev/libs/nestjs-audit**

## Development

```bash
pnpm install
pnpm typecheck
pnpm check
pnpm test
pnpm services:up && pnpm test:e2e && pnpm services:down   # Postgres on 5442
pnpm build
```

## License

[MIT](https://github.com/turystack/nestjs-audit/blob/main/LICENSE) © Turystack
