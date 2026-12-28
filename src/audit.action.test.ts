import { defineEvent } from '@turystack/nestjs-events'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

import { defineAuditAction, defineAuditCatalogue } from '@/audit.action.js'
import {
	catalogue,
	MembershipUpdated,
	memberRoleChanged,
	NotificationRead,
	PasswordChanged,
	passwordChanged,
} from '@/audit.fixture.js'

const subject = z.object({
	user_id: z.string(),
})

function action(overrides: Record<string, unknown> = {}) {
	return () =>
		defineAuditAction({
			action: 'password_changed',
			from: PasswordChanged,
			map: () => null,
			subject,
			...overrides,
		} as never)
}

describe('defineAuditAction', () => {
	it('returns the frozen action: name, subject, declared changes, its facts and map', () => {
		expect(memberRoleChanged.action).toBe('member_role_changed')
		expect(memberRoleChanged.changes).toEqual([
			'role_id',
		])
		expect(memberRoleChanged.from).toEqual([
			MembershipUpdated,
		])
		expect(Object.isFrozen(memberRoleChanged)).toBe(true)
		expect(passwordChanged.changes).toEqual([])
	})

	it.each([
		'member_changed',
		'invoice_voided',
		'payment_paid',
		'invitation_sent',
		'role_reset',
		'price_withdrawn',
		'order_picked_up',
		'sea_session_checked_in',
		'sea_session_checked_out',
		'inspection_redone',
		'notification_unread',
		'sea_session_ready',
	])('accepts %s — <subject>_<past participle>', (name) => {
		expect(
			action({
				action: name,
			}),
		).not.toThrow()
	})

	it.each([
		[
			'changed',
			'snake_case',
		],
		[
			'MemberChanged',
			'snake_case',
		],
		[
			'member-changed',
			'snake_case',
		],
		[
			'member_change',
			'"change" is no past participle',
		],
		[
			'member_update',
			'"update" is no past participle',
		],
		[
			'',
			'snake_case',
		],
		[
			'seed_need',
			'"need" is no past participle',
		],
		[
			'notification_unrest',
			'"unrest" is no past participle',
		],
		[
			'session_check_in',
			'"check" is no past participle',
		],
		[
			'checked_in',
			'"in" is no past participle',
		],
	])('refuses the action name %j', (name, message) => {
		expect(
			action({
				action: name,
			}),
		).toThrow(message)
	})

	it('refuses a subject that is no object, or names nothing', () => {
		expect(
			action({
				subject: z.string(),
			}),
		).toThrow('subject is a zod object')
		expect(
			action({
				subject: z.object({}),
			}),
		).toThrow('subject is a zod object')
	})

	it('refuses changes that are not distinct snake_case fields', () => {
		expect(
			action({
				changes: [
					'roleId',
				],
			}),
		).toThrow('a snake_case field')
		expect(
			action({
				changes: [
					'role_id',
					'role_id',
				],
			}),
		).toThrow('twice')
		expect(
			action({
				changes: 'role_id',
			}),
		).toThrow('changes is a list')
	})

	it('refuses from that is empty, not an event, repeated, or without an identifier', () => {
		expect(
			action({
				from: [],
			}),
		).toThrow('at least one event')
		expect(
			action({
				from: [
					{
						name: 'x',
					},
				],
			}),
		).toThrow('not an event from defineEvent')
		expect(
			action({
				from: [
					PasswordChanged,
					PasswordChanged,
				],
			}),
		).toThrow('twice')
		expect(
			action({
				from: defineEvent(
					'iam.no_identifier',
					z.object({
						user_id: z.string(),
					}),
				),
			}),
		).toThrow('declares no identifier')
	})

	it('accepts an event whose schema is not an object: its identifier is checked on write', () => {
		expect(
			action({
				from: defineEvent(
					'iam.piped',
					z
						.object({
							identifier: z.string(),
						})
						.transform((value) => value),
				),
			}),
		).not.toThrow()
	})

	it('refuses a map that is not a function', () => {
		expect(
			action({
				map: 'nope',
			}),
		).toThrow('map is a function')
	})

	it('types map with the fact of every event of from, and its name', () => {
		defineAuditAction({
			action: 'thing_changed',
			from: [
				PasswordChanged,
				NotificationRead,
			],
			map: (fact, meta) => {
				expectTypeOf(meta.name).toEqualTypeOf<
					'iam.password_changed' | 'ntf.notification_read'
				>()
				expectTypeOf(fact.identifier).toEqualTypeOf<string>()
				return null
			},
			subject,
		})
	})
})

describe('defineAuditCatalogue', () => {
	it('is the closed set: names, the events they are recorded from, a lookup per event', () => {
		expect(catalogue.names).toEqual([
			'member_role_changed',
			'member_suspended',
			'password_changed',
		])
		expect(catalogue.events).toEqual([
			'iam.membership_updated',
			'iam.password_changed',
		])
		expect(
			catalogue.actionsOf('iam.membership_updated').map((item) => item.action),
		).toEqual([
			'member_role_changed',
			'member_suspended',
		])
		expect(catalogue.actionsOf('ntf.notification_read')).toEqual([])
		expect(catalogue.has('password_changed')).toBe(true)
		expect(catalogue.has('notification_read')).toBe(false)
	})

	it('gives a zod enum of the names, for the history filter', () => {
		expect(catalogue.schema.parse('member_suspended')).toBe('member_suspended')
		expect(catalogue.schema.safeParse('deal_won').success).toBe(false)
	})

	it('refuses an empty catalogue, an action twice, or something else', () => {
		expect(() => defineAuditCatalogue([])).toThrow('at least one action')
		expect(() =>
			defineAuditCatalogue([
				passwordChanged,
				passwordChanged,
			]),
		).toThrow('declared twice')
		expect(() =>
			defineAuditCatalogue([
				{} as never,
			]),
		).toThrow('not an action')
	})
})
