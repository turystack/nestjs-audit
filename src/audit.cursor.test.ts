import { describe, expect, it } from 'vitest'

import { decodeAuditCursor, encodeAuditCursor } from '@/audit.cursor.js'
import { AuditCursorInvalidError } from '@/audit.errors.js'

const CURSOR = {
	audit_event_id: 'aud_00VUAouEihBIimwHdBq1evD6',
	occurred_at: new Date('2026-09-24T16:02:08.123Z'),
}

describe('the history cursor', () => {
	it('round-trips the last row’s instant and id', () => {
		expect(decodeAuditCursor(encodeAuditCursor(CURSOR))).toEqual(CURSOR)
	})

	it.each([
		[
			'not base64 json',
			'%%%',
		],
		[
			'not a pair',
			Buffer.from('{"a":1}').toString('base64url'),
		],
		[
			'an unreadable instant',
			Buffer.from('["yesterday","aud_1"]').toString('base64url'),
		],
		[
			'an instant not as handed out',
			Buffer.from('["2026-09-24","aud_1"]').toString('base64url'),
		],
		[
			'another table’s id',
			Buffer.from('["2026-09-24T16:02:08.123Z","usr_1"]').toString('base64url'),
		],
	])('refuses %s with audit.cursor_invalid', (_label, value) => {
		expect(() => decodeAuditCursor(value)).toThrow(AuditCursorInvalidError)
	})
})
