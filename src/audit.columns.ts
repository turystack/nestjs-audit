import {
	AUDIT_CORRELATION_COLUMN,
	AUDIT_EVENT_BASE_COLUMNS,
} from '@/audit.constants.js'

/**
 * The project's layout of `audit_event` beyond the columns every trail has,
 * as `auditTables` and `AuditTrailModule.register` take it — the same value
 * to both, so the table and the statements agree.
 */
export type AuditTableOptions = {
	/**
	 * Scope columns the project adds after `organization_id` and
	 * `workspace_id`: nullable text, set only with an organization, written
	 * from `map`'s `scope` and filtered by the history's `scope`
	 * (`partner_location_id`, `project_id`). None when absent.
	 */
	scopeColumns?: readonly string[]
	/**
	 * The column that holds the operation's correlation id;
	 * `correlation_id` when absent. A project whose naming keeps `_id` for
	 * keys names it otherwise (`correlation_code`).
	 */
	correlationColumn?: string
}

/** The layout, resolved and checked. */
export type AuditTrailColumns = {
	/** The extra scope columns, in the order the project declared them. */
	scope: readonly string[]
	/** The correlation id's column. */
	correlation: string
}

/** A column name: snake_case, so it is safe to write into a statement. */
const COLUMN_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/

function refuse(why: string): never {
	throw new Error(`[audit] ${why}`)
}

/**
 * Resolves the layout and refuses one the statements could not trust: a
 * name that is not snake_case (it is written into SQL), a name of a column
 * every trail already has, or a column named twice.
 */
export function auditColumnsOf(
	options: AuditTableOptions | undefined,
): AuditTrailColumns {
	const scope = options?.scopeColumns ?? []
	const correlation = options?.correlationColumn ?? AUDIT_CORRELATION_COLUMN

	if (!Array.isArray(scope)) {
		refuse('scopeColumns is a list of column names')
	}

	const seen = new Set<string>()

	for (const column of [
		...scope,
		correlation,
	]) {
		if (typeof column !== 'string' || !COLUMN_NAME.test(column)) {
			refuse(`"${String(column)}" is no snake_case column name`)
		}

		const isReserved =
			AUDIT_EVENT_BASE_COLUMNS.has(column) ||
			(column !== correlation && column === AUDIT_CORRELATION_COLUMN)

		if (isReserved) {
			refuse(`${column} is a column every audit_event already has`)
		}

		if (seen.has(column)) {
			refuse(`${column} is named twice`)
		}

		seen.add(column)
	}

	return Object.freeze({
		correlation,
		scope: Object.freeze([
			...scope,
		]),
	})
}
