import { AuditCursorInvalidError } from '@/audit.errors.js'

/** Where the next page starts: the last row of this one. */
export type AuditCursor = {
	occurred_at: Date
	audit_event_id: string
}

const AUDIT_EVENT_ID = /^aud_[A-Za-z0-9]+$/

/** An opaque cursor: the last row's instant and id, base64url. */
export function encodeAuditCursor(cursor: AuditCursor): string {
	return Buffer.from(
		JSON.stringify([
			cursor.occurred_at.toISOString(),
			cursor.audit_event_id,
		]),
	).toString('base64url')
}

/**
 * The cursor back, or `audit.cursor_invalid` for anything this history did
 * not hand out — an edited, truncated or foreign value.
 */
export function decodeAuditCursor(value: string): AuditCursor {
	try {
		const parsed = JSON.parse(
			Buffer.from(value, 'base64url').toString('utf8'),
		) as unknown

		const isPair =
			Array.isArray(parsed) &&
			parsed.length === 2 &&
			typeof parsed[0] === 'string' &&
			typeof parsed[1] === 'string'

		if (!isPair) {
			throw new AuditCursorInvalidError()
		}

		const [instant, id] = parsed as [
			string,
			string,
		]
		const occurredAt = new Date(instant)

		if (
			Number.isNaN(occurredAt.getTime()) ||
			occurredAt.toISOString() !== instant ||
			!AUDIT_EVENT_ID.test(id)
		) {
			throw new AuditCursorInvalidError()
		}

		return {
			audit_event_id: id,
			occurred_at: occurredAt,
		}
	} catch {
		throw new AuditCursorInvalidError()
	}
}
