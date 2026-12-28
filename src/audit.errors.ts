import {
	BadRequestError,
	InternalServerError,
	NotFoundError,
} from '@turystack/exceptions'

/*
 * Each class carries the stable code `audit.<name>` and a human message,
 * keeping its category's status and `instanceof`. No row content, no actor,
 * no payload in the message: `nestjs-server` answers it to the client, and a
 * log line carries it.
 */

/** The history's period starts after it ends. HTTP 400. */
export class AuditPeriodInvalidError extends BadRequestError {
	static readonly code = 'audit.period_invalid'

	constructor() {
		super(
			'The period starts after it ends.',
			undefined,
			AuditPeriodInvalidError.code,
		)
	}
}

/** The history filtered by an action the catalogue does not declare. HTTP 400. */
export class AuditActionInvalidError extends BadRequestError {
	static readonly code = 'audit.action_invalid'

	constructor() {
		super(
			'The action is not one of the audit catalogue.',
			undefined,
			AuditActionInvalidError.code,
		)
	}
}

/** The page cursor is not one this history handed out. HTTP 400. */
export class AuditCursorInvalidError extends BadRequestError {
	static readonly code = 'audit.cursor_invalid'

	constructor() {
		super(
			'The page cursor is not valid.',
			undefined,
			AuditCursorInvalidError.code,
		)
	}
}

/** No such audit event — or it is another organization's. HTTP 404. */
export class AuditEventNotFoundError extends NotFoundError {
	static readonly code = 'audit.audit_event_not_found'

	constructor() {
		super(
			'The audit event does not exist.',
			undefined,
			AuditEventNotFoundError.code,
		)
	}
}

/**
 * A fact the catalogue declares could not become a row: its payload breaks
 * its event's schema, it carries no `identifier`, or the action's `map`
 * returned what the action does not declare. The worker throws it, so the
 * record goes back to its queue and, after its retries, to the DLQ — never
 * silently dropped. HTTP 500 (it never reaches a client).
 */
export class AuditFactInvalidError extends InternalServerError {
	static readonly code = 'audit.fact_invalid'

	/** The catalogue action — for the log line. */
	readonly action: string

	/** The event's name — for the log line. */
	readonly event: string

	/** What is wrong, without any of the payload's values. */
	readonly reason: string

	constructor(action: string, event: string, reason: string) {
		super(
			`The fact ${event} cannot be recorded as ${action}: ${reason}.`,
			undefined,
			AuditFactInvalidError.code,
		)
		this.action = action
		this.event = event
		this.reason = reason
	}
}

/**
 * A read of the history stated no scope — or two: an organization's id,
 * `null` for the account-level rows, or `all_organizations: true`. A
 * programming error of the surface, never the client's: HTTP 500, so a
 * session value that came back `undefined` fails loud instead of reading
 * every tenant's rows.
 */
export class AuditScopeRequiredError extends InternalServerError {
	static readonly code = 'audit.scope_required'

	constructor() {
		super(
			'The audit history needs its scope: an organization, the account level, or all organizations.',
			undefined,
			AuditScopeRequiredError.code,
		)
	}
}
