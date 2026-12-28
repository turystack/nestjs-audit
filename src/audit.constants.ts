/** The table the trail writes to, one row per committed catalogue action. */
export const AUDIT_EVENT_TABLE = 'audit_event'

/**
 * The prefix of `audit_event_id` (`aud_…`): a time-ordered prefixed id, the
 * list's tie-breaker after `occurred_at`. The project gives no other table
 * this prefix.
 */
export const AUDIT_EVENT_ID_PREFIX = 'aud'

/** Rows a page of the history holds when the caller names no `limit`. */
export const AUDIT_LIST_DEFAULT_LIMIT = 50

/** The most rows one page of the history holds. */
export const AUDIT_LIST_MAX_LIMIT = 100

/** The DI token of the catalogue `AuditTrailModule.register` was given. */
export const AUDIT_CATALOGUE = Symbol.for(
	'@turystack/nestjs-audit/AUDIT_CATALOGUE',
)

/** The DI token of the trail's table layout `AuditTrailModule.register` resolved. */
export const AUDIT_TRAIL_OPTIONS = Symbol.for(
	'@turystack/nestjs-audit/AUDIT_TRAIL_OPTIONS',
)

/** The column of the operation's correlation id when the project names no other. */
export const AUDIT_CORRELATION_COLUMN = 'correlation_id'

/**
 * The columns every `audit_event` has: a project's scope column or
 * correlation column takes none of these names.
 */
export const AUDIT_EVENT_BASE_COLUMNS: ReadonlySet<string> = new Set([
	'action',
	'actor_kind',
	'actor_user_id',
	'audit_event_id',
	'changes',
	'client',
	'created_at',
	'fact_reference',
	'ip_address',
	'is_test',
	'occurred_at',
	'organization_id',
	'session_id',
	'subject',
	'updated_at',
	'user_agent',
	'workspace_id',
])
