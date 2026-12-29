import { isInTestContext } from '@turystack/nestjs-database'
import type { ActorKind } from '@turystack/nestjs-events'
import { type SQL, sql } from 'drizzle-orm'

import type { AuditChange } from '@/audit.action.js'
import { type AuditTrailColumns, auditColumnsOf } from '@/audit.columns.js'
import type { AuditCursor } from '@/audit.cursor.js'
import type { AuditEvent } from '@/audit.types.js'

/** A client that runs one statement: the drizzle client of the project's database. */
export type SqlExecutor = {
	execute(query: SQL): Promise<{
		rows: Record<string, unknown>[]
	}>
}

/** One row as the worker writes it; `created_at` is the database's clock. */
export type AuditRow = Omit<AuditEvent, 'created_at'> & {
	is_test: boolean
}

/** The history's filters, already checked and normalized. */
export type AuditStoreFilter = {
	/** `{ value: null }` — the account-level rows; absent — every organization's. */
	organization?: {
		value: string | null
	}
	workspace?: {
		id: string
		includeOrganizationWide: boolean
	}
	actor_user_id?: string
	actions?: readonly string[]
	from?: Date
	to?: Date
	correlation_id?: string
	/** Rows of these values of the extra scope columns. */
	scope?: Record<string, string>
	/** Rows strictly after this one, in the history's order. */
	after?: AuditCursor
}

/** The columns a read selects, the correlation one under its TypeScript name. */
function selectOf(columns: AuditTrailColumns): SQL {
	return sql.raw(
		[
			'audit_event_id',
			'organization_id',
			'workspace_id',
			...columns.scope,
			'actor_kind',
			'actor_user_id',
			'session_id',
			'client',
			'ip_address',
			'user_agent',
			columns.correlation === 'correlation_id'
				? 'correlation_id'
				: `${columns.correlation} as correlation_id`,
			'action',
			'subject',
			'changes',
			'fact_reference',
			'occurred_at',
			'created_at',
		].join(', '),
	)
}

/** The columns an insert writes, in the order {@link valuesOf} lists them. */
function insertColumnsOf(columns: AuditTrailColumns): SQL {
	return sql.raw(
		[
			'audit_event_id',
			'organization_id',
			'workspace_id',
			...columns.scope,
			'actor_kind',
			'actor_user_id',
			'session_id',
			'client',
			'ip_address',
			'user_agent',
			columns.correlation,
			'action',
			'subject',
			'changes',
			'fact_reference',
			'occurred_at',
			'is_test',
		].join(', '),
	)
}

function valuesOf(row: AuditRow, columns: AuditTrailColumns): SQL {
	const scope = columns.scope.map((column) => sql`${row.scope[column] ?? null}`)

	return sql`(${sql.join(
		[
			sql`${row.audit_event_id}`,
			sql`${row.organization_id}`,
			sql`${row.workspace_id}`,
			...scope,
			sql`${row.actor_kind}`,
			sql`${row.actor_user_id}`,
			sql`${row.session_id}`,
			sql`${row.client}`,
			sql`${row.ip_address}`,
			sql`${row.user_agent}`,
			sql`${row.correlation_id}`,
			sql`${row.action}`,
			sql`${JSON.stringify(row.subject)}::jsonb`,
			sql`${JSON.stringify(row.changes)}::jsonb`,
			sql`${row.fact_reference}`,
			sql`${row.occurred_at.toISOString()}::timestamptz`,
			sql`${row.is_test}`,
		],
		sql`, `,
	)})`
}

function text(value: unknown): string | null {
	return value === null || value === undefined ? null : String(value)
}

function instant(value: unknown): Date {
	return value instanceof Date ? value : new Date(String(value))
}

function json<T>(value: unknown, fallback: T): T {
	if (value === null || value === undefined) {
		return fallback
	}

	return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

/** The rule of the repositories, by hand: outside a test, a test row is not read. */
function realRowsOnly(): SQL[] {
	return isInTestContext()
		? []
		: [
				sql`is_test = false`,
			]
}

/** A row the database returned, as the history hands it out. */
export function auditEventOf(
	row: Record<string, unknown>,
	scopeColumns: readonly string[] = [],
): AuditEvent {
	return {
		action: String(row.action),
		actor_kind: String(row.actor_kind) as ActorKind,
		actor_user_id: text(row.actor_user_id),
		audit_event_id: String(row.audit_event_id),
		changes: json<Record<string, AuditChange>>(row.changes, {}),
		client: text(row.client),
		correlation_id: text(row.correlation_id),
		created_at: instant(row.created_at),
		fact_reference: String(row.fact_reference),
		ip_address: text(row.ip_address),
		occurred_at: instant(row.occurred_at),
		organization_id: text(row.organization_id),
		scope: Object.fromEntries(
			scopeColumns.map((column) => [
				column,
				text(row[column]),
			]),
		),
		session_id: text(row.session_id),
		subject: json<Record<string, unknown>>(row.subject, {}),
		user_agent: text(row.user_agent),
		workspace_id: text(row.workspace_id),
	}
}

/**
 * The trail's statements over `audit_event`, raw SQL on the executor the
 * caller hands in. Insert and read only: the trail is append-only, and this
 * store has no update and no delete.
 */
export class AuditStore {
	private readonly _columns: AuditTrailColumns

	/** Over the project's layout of `audit_event`; the lib's own when absent. */
	constructor(columns: AuditTrailColumns = auditColumnsOf(undefined)) {
		this._columns = columns
	}

	/**
	 * Writes one row unless its `fact_reference` is already there — a
	 * redelivered fact. `true` when this call wrote it.
	 */
	async insert(executor: SqlExecutor, row: AuditRow): Promise<boolean> {
		const written = await this.insertMany(executor, [
			row,
		])

		return written.has(row.fact_reference)
	}

	/**
	 * Writes the rows of one fact in one statement, each unless its key is
	 * already there; answers the keys this call wrote. One round trip
	 * whatever the number of actions, and all or nothing: a row the database
	 * refuses fails the statement, so a retry writes them all.
	 *
	 * The conflict names no target: whatever unique constraint the project's
	 * table keys a fact by — `fact_reference` alone, or with the
	 * organization — a redelivery writes nothing. `created_at` is the
	 * column's default, the statement's instant.
	 */
	async insertMany(
		executor: SqlExecutor,
		rows: readonly AuditRow[],
	): Promise<Set<string>> {
		if (rows.length === 0) {
			return new Set()
		}

		const values = sql.join(
			rows.map((row) => valuesOf(row, this._columns)),
			sql`, `,
		)
		const result = await executor.execute(
			sql`insert into audit_event (${insertColumnsOf(this._columns)}) values ${values} on conflict do nothing returning fact_reference`,
		)

		return new Set(result.rows.map((row) => String(row.fact_reference)))
	}

	/** Up to `limit` rows matching `filter`, newest first. */
	async list(
		executor: SqlExecutor,
		filter: AuditStoreFilter,
		limit: number,
	): Promise<AuditEvent[]> {
		const conditions: SQL[] = []

		if (filter.organization) {
			conditions.push(
				filter.organization.value === null
					? sql`organization_id is null`
					: sql`organization_id = ${filter.organization.value}`,
			)
		}

		if (filter.workspace) {
			conditions.push(
				filter.workspace.includeOrganizationWide
					? sql`(workspace_id = ${filter.workspace.id} or workspace_id is null)`
					: sql`workspace_id = ${filter.workspace.id}`,
			)
		}

		if (filter.actor_user_id !== undefined) {
			conditions.push(sql`actor_user_id = ${filter.actor_user_id}`)
		}

		if (filter.actions && filter.actions.length > 0) {
			conditions.push(
				sql`action in (${sql.join(
					filter.actions.map((action) => sql`${action}`),
					sql`, `,
				)})`,
			)
		}

		if (filter.from) {
			conditions.push(
				sql`occurred_at >= ${filter.from.toISOString()}::timestamptz`,
			)
		}

		if (filter.to) {
			conditions.push(
				sql`occurred_at <= ${filter.to.toISOString()}::timestamptz`,
			)
		}

		if (filter.correlation_id !== undefined) {
			conditions.push(
				sql`${sql.raw(this._columns.correlation)} = ${filter.correlation_id}`,
			)
		}

		for (const [column, value] of Object.entries(filter.scope ?? {})) {
			conditions.push(sql`${sql.raw(this._scopeColumn(column))} = ${value}`)
		}

		if (filter.after) {
			conditions.push(
				sql`(occurred_at, audit_event_id) < (${filter.after.occurred_at.toISOString()}::timestamptz, ${filter.after.audit_event_id})`,
			)
		}

		conditions.push(...realRowsOnly())

		const where =
			conditions.length > 0
				? sql`where ${sql.join(conditions, sql` and `)}`
				: sql``
		const result = await executor.execute(
			sql`select ${selectOf(this._columns)} from audit_event ${where} order by occurred_at desc, audit_event_id desc limit ${limit}`,
		)

		return result.rows.map((row) => auditEventOf(row, this._columns.scope))
	}

	/** The row with this id, when there is one. */
	async get(
		executor: SqlExecutor,
		auditEventId: string,
	): Promise<AuditEvent | undefined> {
		const result = await executor.execute(
			sql`select ${selectOf(this._columns)} from audit_event where ${sql.join(
				[
					sql`audit_event_id = ${auditEventId}`,
					...realRowsOnly(),
				],
				sql` and `,
			)}`,
		)
		const [row] = result.rows

		return row ? auditEventOf(row, this._columns.scope) : undefined
	}

	/** A scope column the layout declares — never a name the caller made up. */
	private _scopeColumn(column: string): string {
		if (!this._columns.scope.includes(column)) {
			throw new Error(
				`[audit] ${column} is no scope column of audit_event — declare it in scopeColumns`,
			)
		}

		return column
	}
}
