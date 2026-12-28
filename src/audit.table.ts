import type { createSchemaBuilder } from '@turystack/nestjs-database/postgresql'
import { sql } from 'drizzle-orm'
// Names drizzle-orm from this package, so the declaration of `auditTables`
// refers to the project's drizzle-orm, not to a copy inside nestjs-database.
import type {} from 'drizzle-orm/pg-core'

import { type AuditTableOptions, auditColumnsOf } from '@/audit.columns.js'
import { AUDIT_EVENT_ID_PREFIX } from '@/audit.constants.js'

type SchemaBuilder = ReturnType<typeof createSchemaBuilder>

/**
 * The audit trail, as a table of the project's schema. The project owns it:
 * spread it into `defineDatabaseSchema`, and its migrations create it like
 * any other table. This lib ships no migration.
 *
 * One row per committed catalogue action, **append-only**: this lib exposes
 * no update and no delete, and nothing else writes it — the worker inserts
 * from the facts the domains publish after commit.
 *
 * - `audit_event_id` — a prefixed id (`aud_…`, time-ordered), the history's
 *   tie-breaker after `occurred_at`.
 * - `organization_id` — whose data changed; `null` for a person's own
 *   account. `workspace_id` narrows it; set only with an organization.
 * - `actor_user_id`, `session_id`, `client`, `ip_address`, `user_agent` —
 *   who acted, through which sign-in and app, from where; set only when a
 *   person did (`user`, `operator`), `null` for `system` and `provider`.
 * - `actor_kind` — `user`, `operator`, `system` or `provider`.
 * - `correlation_id` — the operation that published the fact; a write a
 *   consumer or a job derived from another has no actor and ties back to
 *   the person's action by it.
 * - `action` — one of the catalogue (`<subject>_<past participle>`).
 * - `subject` — the ids the action is about (no foreign key: the trail
 *   outlives the rows it names). `changes` — `{ field: { before, after } }`,
 *   `{}` when nothing declared changed.
 * - `fact_reference` — `<action>:<fact id>`, unique: a redelivered fact is
 *   written once.
 * - `occurred_at` — when the action happened, by the producer's clock;
 *   `created_at` — when the trail wrote the row.
 * - `is_test` — not declared here: the schema builder of
 *   `@turystack/nestjs-database` adds it to every table.
 *
 * The checks hold the actor block consistent in the database too: a person
 * exactly for `user` and `operator`, a session only with a person, an
 * address and an agent only for a person.
 *
 * `options` — the project's layout, the same value `AuditTrailModule`
 * takes: `scopeColumns` adds a nullable text column per name, each set only
 * with an organization (a check per column), and `correlationColumn`
 * renames `correlation_id` (and its index).
 *
 * @example
 * ```ts
 * import { auditTables } from '@turystack/nestjs-audit'
 *
 * export const databaseSchema = defineDatabaseSchema((schema) => ({
 *   user: schema.table({ … }),
 *   ...auditTables(schema),
 * }))
 *
 * // a trail also scoped by location, with the project's own correlation name
 * ...auditTables(schema, {
 *   scopeColumns: ['partner_location_id'],
 *   correlationColumn: 'correlation_code',
 * })
 * ```
 */
export function auditTables(
	schema: SchemaBuilder,
	options?: AuditTableOptions,
) {
	const columns = auditColumnsOf(options)
	const extra = Object.fromEntries(
		[
			...columns.scope,
			columns.correlation,
		].map((column) => [
			column,
			schema.text(),
		]),
	) as Record<string, ReturnType<SchemaBuilder['text']>>
	const columnOf = (table: unknown, name: string) =>
		(table as Record<string, ReturnType<SchemaBuilder['text']>>)[name] as never

	return {
		audit_event: schema.table(
			{
				action: schema.text().notNull(),
				actor_kind: schema.text().notNull(),
				actor_user_id: schema.text(),
				audit_event_id: schema.id(AUDIT_EVENT_ID_PREFIX),
				changes: schema.jsonb().notNull().default({}),
				client: schema.text(),
				...extra,
				created_at: schema
					.timestamp({
						withTimezone: true,
					})
					.notNull()
					.defaultNow(),
				fact_reference: schema.text().notNull(),
				ip_address: schema.text(),
				occurred_at: schema
					.timestamp({
						withTimezone: true,
					})
					.notNull(),
				organization_id: schema.text(),
				session_id: schema.text(),
				subject: schema.jsonb().notNull(),
				user_agent: schema.text(),
				workspace_id: schema.text(),
			},
			(table) => [
				schema
					.uniqueIndex('audit_event_fact_reference_key')
					.on(table.fact_reference),
				schema
					.index('audit_event_organization_id_occurred_at_index')
					.on(
						table.organization_id,
						table.occurred_at.desc(),
						table.audit_event_id.desc(),
					),
				schema
					.index('audit_event_actor_user_id_occurred_at_index')
					.on(table.actor_user_id, table.occurred_at.desc()),
				schema
					.index(`audit_event_${columns.correlation}_index`)
					.on(columnOf(table, columns.correlation)),
				schema.check(
					'audit_event_actor_kind_check',
					sql`${table.actor_kind} in ('user', 'operator', 'system', 'provider')`,
				),
				schema.check(
					'audit_event_actor_check',
					sql`(${table.actor_user_id} is not null) = (${table.actor_kind} in ('user', 'operator'))`,
				),
				schema.check(
					'audit_event_session_check',
					sql`${table.session_id} is null or ${table.actor_user_id} is not null`,
				),
				schema.check(
					'audit_event_origin_check',
					sql`${table.actor_kind} in ('user', 'operator') or num_nonnulls(${table.ip_address}, ${table.user_agent}) = 0`,
				),
				schema.check(
					'audit_event_workspace_check',
					sql`${table.workspace_id} is null or ${table.organization_id} is not null`,
				),
				...columns.scope.map((column) =>
					schema.check(
						`audit_event_${column}_check`,
						sql`${columnOf(table, column)} is null or ${table.organization_id} is not null`,
					),
				),
			],
		),
	}
}
