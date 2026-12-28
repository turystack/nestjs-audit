import type { ActorKind } from '@turystack/nestjs-events'

import type { AuditCatalogue, AuditChange } from '@/audit.action.js'
import type { AuditTableOptions } from '@/audit.columns.js'

/** One row of the trail, as the history reads it. */
export type AuditEvent = {
	audit_event_id: string
	organization_id: string | null
	workspace_id: string | null
	actor_kind: ActorKind
	actor_user_id: string | null
	session_id: string | null
	client: string | null
	ip_address: string | null
	user_agent: string | null
	correlation_id: string | null
	/**
	 * The project's extra scope columns (`AuditTableOptions.scopeColumns`),
	 * each by name; `{}` when it declares none.
	 */
	scope: Record<string, string | null>
	action: string
	subject: Record<string, unknown>
	changes: Record<string, AuditChange>
	fact_reference: string
	occurred_at: Date
	created_at: Date
}

/**
 * The history's filters. Each one narrows; together they are all true of
 * every row returned. The surface — not the client — decides the scope: a
 * `console` passes the session's organization, a `backoffice` may pass none.
 */
export type AuditListQuery = {
	/**
	 * Whose rows: an organization's, or `null` for the account-level rows (a
	 * person's own account — a platform surface). Exactly one of this and
	 * `all_organizations` is stated, or the read throws `audit.scope_required`.
	 */
	organization_id?: string | null
	/**
	 * Every organization's rows and the account-level ones — the platform
	 * operator's scope, stated on purpose, never implied by a missing id.
	 */
	all_organizations?: true
	/**
	 * One workspace's rows. With `include_organization_wide`, also the
	 * organization's rows that are no workspace's (`workspace_id` null) — what
	 * a session on a workspace reads.
	 */
	workspace_id?: string
	include_organization_wide?: boolean
	/** The person who acted. */
	actor_user_id?: string
	/** One action or several, each one of the catalogue (`audit.action_invalid`). */
	action?: string | readonly string[]
	/** `occurred_at` on or after this instant. */
	from?: Date | string
	/** `occurred_at` on or before this instant; never before `from` (`audit.period_invalid`). */
	to?: Date | string
	/** The operation that published — a person's action and every write derived from it. */
	correlation_id?: string
	/**
	 * Rows of these values of the project's extra scope columns, each one a
	 * column `scopeColumns` declared (`{ partner_location_id: 'plc_…' }`).
	 */
	scope?: Record<string, string>
	/** The `next_cursor` of the previous page (`audit.cursor_invalid` otherwise). */
	cursor?: string
	/** Rows per page, 1 to 100; 50 when absent. */
	limit?: number
}

/** The scope of a read by id: one organization, or all of them. */
export type AuditGetScope =
	| {
			organization_id: string
	  }
	| {
			all_organizations: true
	  }

/** One page of the history, newest first (`occurred_at`, then `audit_event_id`). */
export type AuditPage = {
	items: AuditEvent[]
	/** The cursor of the next page; `null` on the last one. */
	next_cursor: string | null
}

/** What one fact did to the trail, by action name. */
export type AuditRecordResult = {
	/** The actions written by this delivery. */
	recorded: string[]
	/** The actions already written — a redelivered fact (`ON CONFLICT DO NOTHING`). */
	duplicates: string[]
	/** The actions whose `map` said this fact is none of theirs (`null`). */
	skipped: string[]
	/**
	 * The actions dropped because their row names something that no longer
	 * exists (a foreign key refused it) — only with
	 * `onMissingReference: 'discard'`, and logged with the reason.
	 */
	discarded: string[]
}

/** Options of `AuditTrailModule.register`. */
export type AuditTrailModuleOptions = AuditTableOptions & {
	/** The project's catalogue, from `defineAuditCatalogue`. */
	catalogue: AuditCatalogue
	/**
	 * What a write refused by a foreign key does — a row naming an
	 * organization, a person or a session that no longer exists, when the
	 * project's `audit_event` references them:
	 *
	 * - `throw` (the default) — the record goes back to its queue, and to the
	 *   DLQ once its retries run out;
	 * - `discard` — the fact's rows are dropped and a warning names the
	 *   action, the event and the constraint; the record is acknowledged. For
	 *   a project where nothing is ever deleted outside a test run's cleanup,
	 *   so a missing row only means a run already cleaned up.
	 */
	onMissingReference?: 'discard' | 'throw'
	/**
	 * With `discard`, the foreign keys whose refusal is discarded — the
	 * organization, the person, the session; any other foreign key (a
	 * location a `map` got wrong) still throws. Every foreign key when absent.
	 */
	discardConstraints?: readonly string[]
}

/** What the service reads off `AuditTrailModule.register`. */
export type AuditTrailOptions = AuditTableOptions & {
	onMissingReference?: 'discard' | 'throw'
	discardConstraints?: readonly string[]
}
