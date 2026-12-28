import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common'
import { generateId } from '@turystack/fields/id'
import { DatabaseService, isInTestContext } from '@turystack/nestjs-database'
import {
	type EnvelopeActor,
	type EventContract,
	readEnvelopeActor,
	SYSTEM_ACTOR,
} from '@turystack/nestjs-events'
import type { DeliveredEvent } from '@turystack/nestjs-events/workers'
import { LoggerService } from '@turystack/nestjs-logger'

import type {
	AuditAction,
	AuditCatalogue,
	AuditChange,
	AuditEntry,
} from '@/audit.action.js'
import { type AuditTrailColumns, auditColumnsOf } from '@/audit.columns.js'
import {
	AUDIT_CATALOGUE,
	AUDIT_EVENT_ID_PREFIX,
	AUDIT_EVENT_TABLE,
	AUDIT_LIST_DEFAULT_LIMIT,
	AUDIT_LIST_MAX_LIMIT,
	AUDIT_TRAIL_OPTIONS,
} from '@/audit.constants.js'
import { decodeAuditCursor, encodeAuditCursor } from '@/audit.cursor.js'
import {
	AuditActionInvalidError,
	AuditEventNotFoundError,
	AuditFactInvalidError,
	AuditPeriodInvalidError,
	AuditScopeRequiredError,
} from '@/audit.errors.js'
import {
	type AuditRow,
	AuditStore,
	type AuditStoreFilter,
	type SqlExecutor,
} from '@/audit.store.js'
import type {
	AuditEvent,
	AuditGetScope,
	AuditListQuery,
	AuditPage,
	AuditRecordResult,
	AuditTrailOptions,
} from '@/audit.types.js'

/** Postgres' `foreign_key_violation`: the row names something not there. */
const FOREIGN_KEY_VIOLATION = '23503'

/**
 * The foreign key a failed write broke, when that is why it failed —
 * looked for along the `cause` chain, where a driver or an ORM wraps it.
 */
function missingReferenceOf(error: unknown):
	| {
			constraint: string | null
			detail: string | null
	  }
	| undefined {
	let current: unknown = error

	for (let depth = 0; depth < 5 && isRecord(current); depth += 1) {
		if (current.code === FOREIGN_KEY_VIOLATION) {
			return {
				constraint:
					typeof current.constraint === 'string' ? current.constraint : null,
				detail: typeof current.detail === 'string' ? current.detail : null,
			}
		}

		current = current.cause
	}

	return undefined
}

/** The fact's `identifier` (`EVT-7`), as the idempotency key reads it. */
function identifierOf(fact: unknown): string | undefined {
	if (!fact || typeof fact !== 'object') {
		return undefined
	}

	const identifier = (
		fact as {
			identifier?: unknown
		}
	).identifier

	if (typeof identifier === 'string' && identifier.trim() !== '') {
		return identifier
	}

	if (typeof identifier === 'number' && Number.isFinite(identifier)) {
		return String(identifier)
	}

	return undefined
}

/** Every organization's rows — the platform operator's scope. */
const ALL = Symbol('all organizations')

/**
 * The organization a read is scoped to, stated and never implied: an id,
 * `null` (account-level rows), or every organization when
 * `all_organizations` is `true`. Anything else — no scope, a blank id, both —
 * throws, rather than read every tenant's rows because a session's value
 * came back `undefined`.
 */
function scopeOf(scope: {
	all_organizations?: boolean
	organization_id?: string | null
}): string | null | typeof ALL {
	const all = scope?.all_organizations === true
	const organization = scope?.organization_id
	const hasOrganization =
		organization === null ||
		(typeof organization === 'string' && organization.trim() !== '')

	if (all === hasOrganization) {
		throw new AuditScopeRequiredError()
	}

	return all ? ALL : (organization as string | null)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function instantOf(value: Date | string | undefined): Date | undefined {
	if (value === undefined) {
		return undefined
	}

	const date = value instanceof Date ? value : new Date(value)

	return Number.isNaN(date.getTime()) ? undefined : date
}

/** The zod issue paths, never the values: a reason is logged. */
function pathsOf(error: unknown): string {
	const issues =
		(
			error as
				| {
						issues?: {
							path?: PropertyKey[]
						}[]
				  }
				| undefined
		)?.issues ?? []
	const paths = [
		...new Set(
			issues.map(
				(issue) => (issue.path ?? []).map(String).join('.') || '(root)',
			),
		),
	]

	return paths.join(', ') || '(root)'
}

/**
 * The trail: writes the catalogue's actions from the facts the worker
 * receives, and reads them back for the history.
 *
 * Writing is append-only and idempotent — one row per
 * `<action>:<fact identifier>`, `ON CONFLICT (fact_reference) DO NOTHING` —
 * and never in the producer's request: the worker writes after the fact is
 * on the bus, so a failed write is retried from its queue and never undoes
 * the action it records. There is no update and no delete.
 */
@Injectable()
export class AuditTrailService implements OnModuleInit {
	private readonly _logger = new LoggerService('AuditTrail')
	private readonly _columns: AuditTrailColumns
	private readonly _store: AuditStore
	private readonly _discardsMissingReference: boolean
	private readonly _discardConstraints?: ReadonlySet<string>
	private _executor?: () => SqlExecutor

	constructor(
		@Inject(AUDIT_CATALOGUE) private readonly _catalogue: AuditCatalogue,
		@Optional()
		@Inject(DatabaseService)
		private readonly _database?: DatabaseService,
		@Optional()
		@Inject(AUDIT_TRAIL_OPTIONS)
		options?: AuditTrailOptions,
	) {
		this._columns = auditColumnsOf(options)
		this._store = new AuditStore(this._columns)
		this._discardsMissingReference = options?.onMissingReference === 'discard'
		this._discardConstraints =
			options?.discardConstraints === undefined
				? undefined
				: new Set(options.discardConstraints)
	}

	/** The catalogue this trail records. */
	get catalogue(): AuditCatalogue {
		return this._catalogue
	}

	/**
	 * Refuses to boot on a database that cannot hold the trail: no
	 * `DatabaseModule`, an engine that is not PostgreSQL, or a schema without
	 * `audit_event` (`auditTables`).
	 */
	onModuleInit(): void {
		const database = this._database

		if (!database) {
			throw new Error(
				'[audit] AuditTrailModule needs DatabaseModule (@turystack/nestjs-database) on PostgreSQL',
			)
		}

		const isSql =
			typeof (
				database.raw as
					| {
							execute?: unknown
					  }
					| undefined
			)?.execute === 'function'

		if (!isSql) {
			throw new Error(
				'[audit] the audit trail is a PostgreSQL table: this database engine has no audit_event',
			)
		}

		if (!database.hasTable(AUDIT_EVENT_TABLE)) {
			throw new Error(
				`[audit] the schema has no ${AUDIT_EVENT_TABLE} table — spread auditTables(schema) (@turystack/nestjs-audit) into defineDatabaseSchema and generate the migration`,
			)
		}

		this._executor = () => database.raw as unknown as SqlExecutor
	}

	private _sql(): SqlExecutor {
		if (!this._executor) {
			this.onModuleInit()
		}

		return (this._executor as () => SqlExecutor)()
	}

	/**
	 * Records one delivered fact: every action of the catalogue recorded from
	 * its event becomes a row, with the actor block and the correlation id
	 * the envelope carried. A fact no action declares is recognised and
	 * skipped — no row, no failure. A fact the catalogue declares but that
	 * cannot become its row throws `audit.fact_invalid`, and a failed write
	 * throws as it is: the worker then returns the record to its queue.
	 */
	async record(event: DeliveredEvent): Promise<AuditRecordResult> {
		const result: AuditRecordResult = {
			discarded: [],
			duplicates: [],
			recorded: [],
			skipped: [],
		}
		if (this._catalogue.actionsOf(event.name).length === 0) {
			this._logger.debug('Not an audited fact — skipped', {
				event: event.name,
			})
			return result
		}

		// Every row is built before any is written: a fact that breaks one of
		// its actions writes none, and its retry writes them all.
		const { rows, skipped } = this.rowsOf(event)

		result.skipped.push(...skipped)

		const written = await this._write(event, rows)

		if (written === undefined) {
			result.discarded.push(...rows.map((row) => row.action))
			return result
		}

		for (const row of rows) {
			if (written.has(row.fact_reference)) {
				result.recorded.push(row.action)
			} else {
				result.duplicates.push(row.action)
			}
		}

		if (result.recorded.length > 0) {
			this._logger.info('Audit event recorded', {
				actions: result.recorded.join(','),
				event: event.name,
			})
		}

		return result
	}

	/**
	 * The rows one delivered fact makes, built and checked as {@link record}
	 * writes them, and written nowhere: the catalogue's test reads what each
	 * fact becomes without a database. `skipped` names the actions whose
	 * `map` said the fact is none of theirs.
	 *
	 * @throws {AuditFactInvalidError} a fact the catalogue declares that cannot become its row
	 */
	rowsOf(event: DeliveredEvent): {
		rows: AuditRow[]
		skipped: string[]
	} {
		const rows: AuditRow[] = []
		const skipped: string[] = []

		for (const action of this._catalogue.actionsOf(event.name)) {
			const row = this._rowOf(action, event)

			if (row) {
				rows.push(row)
			} else {
				skipped.push(action.action)
			}
		}

		return {
			rows,
			skipped,
		}
	}

	/**
	 * One page of the history, newest first, narrowed by `query`. The caller
	 * — the surface's use-case — passes the scope the session allows;
	 * nothing here reads the session. The scope is never implied: an
	 * organization's id, `null` for the account-level rows, or
	 * `all_organizations: true` — a missing or blank one throws
	 * `audit.scope_required` instead of reading every tenant's rows.
	 *
	 * @throws {AuditScopeRequiredError} no scope, or both

	 * @throws {AuditActionInvalidError} an action the catalogue does not hold
	 * @throws {AuditPeriodInvalidError} `from` after `to`, or an unreadable instant
	 * @throws {AuditCursorInvalidError} a cursor this history did not hand out
	 */
	async list(query: AuditListQuery): Promise<AuditPage> {
		const requested =
			typeof query.limit === 'number' && Number.isFinite(query.limit)
				? Math.trunc(query.limit)
				: AUDIT_LIST_DEFAULT_LIMIT
		const limit = Math.min(Math.max(requested, 1), AUDIT_LIST_MAX_LIMIT)
		const filter = this._filterOf(query)
		// One row more than the page: whether a next page exists, without a count.
		const rows = await this._store.list(this._sql(), filter, limit + 1)
		const items = rows.slice(0, limit)
		const last = items.at(-1)

		return {
			items,
			next_cursor:
				rows.length > limit && last
					? encodeAuditCursor({
							audit_event_id: last.audit_event_id,
							occurred_at: last.occurred_at,
						})
					: null,
		}
	}

	/**
	 * One row by id, in a scope stated as in {@link list}: an organization's
	 * id refuses a row of another organization — or an account-level one —
	 * as if it did not exist (`SCP-7`); `all_organizations: true` (the
	 * platform operator) reads any row.
	 *
	 * @throws {AuditEventNotFoundError}
	 * @throws {AuditScopeRequiredError}
	 */
	async get(auditEventId: string, scope: AuditGetScope): Promise<AuditEvent> {
		const organization = scopeOf(scope)
		const event = await this._store.get(this._sql(), auditEventId)
		const isOutOfScope =
			organization !== ALL && event?.organization_id !== organization

		if (!event || isOutOfScope) {
			throw new AuditEventNotFoundError()
		}

		return event
	}

	/**
	 * The fact's rows in one statement; the keys written, or `undefined` when
	 * a foreign key refused them and the trail discards such a fact.
	 */
	private async _write(
		event: DeliveredEvent,
		rows: readonly AuditRow[],
	): Promise<Set<string> | undefined> {
		try {
			return await this._store.insertMany(this._sql(), rows)
		} catch (error) {
			const missing = this._discardsMissingReference
				? missingReferenceOf(error)
				: undefined
			const isDiscarded =
				missing !== undefined &&
				(this._discardConstraints === undefined ||
					this._discardConstraints.has(missing.constraint ?? ''))

			if (!missing || !isDiscarded) {
				throw error
			}

			this._logger.warn(
				'Audit event discarded — it names a row that no longer exists',
				{
					actions: rows.map((row) => row.action).join(','),
					constraint: missing.constraint,
					correlation_id: event.correlation_id ?? null,
					detail: missing.detail,
					event: event.name,
					fact_references: rows.map((row) => row.fact_reference).join(','),
				},
			)

			return undefined
		}
	}

	private _filterOf(query: AuditListQuery): AuditStoreFilter {
		const actions =
			query.action === undefined
				? undefined
				: typeof query.action === 'string'
					? [
							query.action,
						]
					: [
							...query.action,
						]

		for (const action of actions ?? []) {
			if (!this._catalogue.has(action)) {
				throw new AuditActionInvalidError()
			}
		}

		const from = query.from === undefined ? undefined : instantOf(query.from)
		const to = query.to === undefined ? undefined : instantOf(query.to)
		const isUnreadable =
			(query.from !== undefined && !from) || (query.to !== undefined && !to)

		if (isUnreadable || (from && to && from > to)) {
			throw new AuditPeriodInvalidError()
		}

		const organization = scopeOf(query)

		return {
			...(organization !== ALL && {
				organization: {
					value: organization,
				},
			}),
			...(query.workspace_id !== undefined && {
				workspace: {
					id: query.workspace_id,
					includeOrganizationWide: query.include_organization_wide === true,
				},
			}),
			...(query.actor_user_id !== undefined && {
				actor_user_id: query.actor_user_id,
			}),
			...(actions && {
				actions,
			}),
			...(from && {
				from,
			}),
			...(to && {
				to,
			}),
			...(query.correlation_id !== undefined && {
				correlation_id: query.correlation_id,
			}),
			...(query.scope !== undefined && {
				scope: query.scope,
			}),
			...(query.cursor !== undefined && {
				after: decodeAuditCursor(query.cursor),
			}),
		}
	}

	/** The row one action makes of one fact, or `undefined` when `map` says it is none of its. */
	private _rowOf(
		action: AuditAction,
		event: DeliveredEvent,
	): AuditRow | undefined {
		const invalid = (reason: string) =>
			new AuditFactInvalidError(action.action, event.name, reason)
		const contract = action.from.find(
			(candidate: EventContract) => candidate.name === event.name,
		) as EventContract
		const parsed = contract.schema.safeParse(event.data)

		if (!parsed.success) {
			throw invalid(
				`the payload breaks the event's schema at ${pathsOf(parsed.error)}`,
			)
		}

		const identifier = identifierOf(event.data)

		if (identifier === undefined) {
			throw invalid(
				'the payload carries no identifier — the row is keyed by <action>:<identifier>',
			)
		}

		if (event.actor_rejected) {
			this._logger.warn(
				'The fact carried a malformed actor block — recorded as the system’s',
				{
					action: action.action,
					event: event.name,
				},
			)
		}

		const delivered: EnvelopeActor = event.actor ?? {
			...SYSTEM_ACTOR,
		}
		const actor = action.actor
			? readEnvelopeActor(
					action.actor(parsed.data as never, {
						actor: delivered,
						name: event.name,
					}),
				)
			: delivered

		if (!actor) {
			throw invalid(
				'actor returned no consistent actor block — a person exactly on user and operator, a person’s fields only with one',
			)
		}

		const entry = action.map(parsed.data as never, {
			actor,
			name: event.name,
		}) as AuditEntry | null | undefined

		if (entry === null) {
			return undefined
		}

		if (!isRecord(entry)) {
			throw invalid('map returned neither a row nor null')
		}

		const organizationId = entry.organization_id
		const isOrganization =
			organizationId === null ||
			(typeof organizationId === 'string' && organizationId !== '')

		if (!isOrganization) {
			throw invalid(
				'map returned no organization_id — the organization whose data changed, or null for a person’s own account',
			)
		}

		const workspaceId = entry.workspace_id ?? null
		const isWorkspace =
			workspaceId === null ||
			(typeof workspaceId === 'string' && workspaceId !== '')

		if (!isWorkspace) {
			throw invalid('map returned a workspace_id that is not an id')
		}

		if (workspaceId !== null && organizationId === null) {
			throw invalid('map returned a workspace_id without an organization_id')
		}

		const scope = this._scopeOf(entry.scope, organizationId, invalid)

		const subject = action.subject.safeParse(entry.subject)

		if (!subject.success || !isRecord(subject.data)) {
			throw invalid(
				`the subject breaks the action's schema at ${subject.success ? '(root)' : pathsOf(subject.error)}`,
			)
		}

		const changes = this._changesOf(action, entry.changes, invalid)
		const occurredAt =
			entry.occurred_at === undefined
				? (instantOf(event.published_at) ?? new Date())
				: instantOf(entry.occurred_at)

		if (!occurredAt) {
			throw invalid('map returned an occurred_at that is no instant')
		}

		return {
			...actor,
			action: action.action,
			audit_event_id: generateId(AUDIT_EVENT_ID_PREFIX),
			changes,
			correlation_id: event.correlation_id ?? null,
			// One fact, one key per action. An action recorded from several
			// events names the event too: two events' identifiers are unique
			// only per event (EVT-7), and one would otherwise swallow the other.
			fact_reference:
				action.from.length > 1
					? `${action.action}:${event.name}:${identifier}`
					: `${action.action}:${identifier}`,
			is_test: isInTestContext(),
			occurred_at: occurredAt,
			organization_id: organizationId,
			scope,
			subject: subject.data,
			workspace_id: workspaceId,
		}
	}

	/** Every declared scope column's value — `null` when `map` left it out. */
	private _scopeOf(
		scope: unknown,
		organizationId: string | null,
		invalid: (reason: string) => AuditFactInvalidError,
	): Record<string, string | null> {
		if (scope !== undefined && scope !== null && !isRecord(scope)) {
			throw invalid('map returned a scope that is not { column: id }')
		}

		const given = (scope ?? {}) as Record<string, unknown>

		for (const column of Object.keys(given)) {
			if (!this._columns.scope.includes(column)) {
				throw invalid(
					`map returned a scope of ${column}, a column scopeColumns does not declare`,
				)
			}
		}

		const values: Record<string, string | null> = {}

		for (const column of this._columns.scope) {
			const value = given[column] ?? null
			const isId = value === null || (typeof value === 'string' && value !== '')

			if (!isId) {
				throw invalid(`map returned a ${column} that is not an id`)
			}

			if (value !== null && organizationId === null) {
				throw invalid(`map returned a ${column} without an organization_id`)
			}

			values[column] = value
		}

		return values
	}

	private _changesOf(
		action: AuditAction,
		changes: unknown,
		invalid: (reason: string) => AuditFactInvalidError,
	): Record<string, AuditChange> {
		if (changes === undefined || changes === null) {
			return {}
		}

		if (!isRecord(changes)) {
			throw invalid(
				'map returned changes that are not { field: { before, after } }',
			)
		}

		const declared = new Set<string>(action.changes)
		const normalized: Record<string, AuditChange> = {}

		for (const [field, change] of Object.entries(changes)) {
			if (change === undefined) {
				continue
			}

			if (!declared.has(field)) {
				throw invalid(
					`map returned a change of ${field}, a field the action does not declare`,
				)
			}

			const isChange =
				isRecord(change) && 'before' in change && 'after' in change

			if (!isChange) {
				throw invalid(`the change of ${field} is not { before, after }`)
			}

			normalized[field] = {
				after: change.after ?? null,
				before: change.before ?? null,
			}
		}

		return normalized
	}
}
