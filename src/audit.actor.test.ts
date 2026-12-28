import { afterEach, describe, expect, it } from 'vitest'

import {
	type AuditContext,
	auditActor,
	declareProvider,
	registerAuditContext,
} from '@/audit.actor.js'

afterEach(() => {
	registerAuditContext(undefined)
})

function within(context: AuditContext | undefined) {
	registerAuditContext(() => context)
}

describe('auditActor', () => {
	it('is the signed-in person, read off the context the context package registered', () => {
		within({
			actor: {
				client: 'management_app',
				id: 'usr_1',
				sessionId: 'ses_1',
			},
			correlationId: 'req-1',
			ipAddress: '189.40.12.80',
			userAgent: 'Mozilla/5.0',
		})

		expect(auditActor()).toEqual({
			actor_kind: 'user',
			actor_user_id: 'usr_1',
			client: 'management_app',
			correlation_id: 'req-1',
			ip_address: '189.40.12.80',
			session_id: 'ses_1',
			user_agent: 'Mozilla/5.0',
		})
	})

	it('is the operator on an operator session', () => {
		within({
			actor: {
				id: 'usr_9',
				kind: 'operator',
			},
			correlationId: 'req-9',
		})

		expect(auditActor()).toMatchObject({
			actor_kind: 'operator',
			actor_user_id: 'usr_9',
		})
	})

	it('is the system with no session — a consumer or a job — keeping the correlation id of the original action', () => {
		within({
			correlationId: 'req-original',
			ipAddress: '1.1.1.1',
		})

		expect(auditActor()).toEqual({
			actor_kind: 'system',
			actor_user_id: null,
			client: null,
			correlation_id: 'req-original',
			ip_address: null,
			session_id: null,
			user_agent: null,
		})
	})

	it('is the system with no correlation when nothing registered a reader', () => {
		registerAuditContext(undefined)

		expect(auditActor()).toMatchObject({
			actor_kind: 'system',
			correlation_id: null,
		})
	})

	it('is the provider once a webhook declared it', () => {
		const context: AuditContext = {
			correlationId: 'req-hook',
		}
		within(context)

		expect(declareProvider(' stripe ')).toBe(true)
		expect(context.provider).toBe('stripe')
		expect(auditActor()).toMatchObject({
			actor_kind: 'provider',
			actor_user_id: null,
			correlation_id: 'req-hook',
		})
	})
})

describe('declareProvider', () => {
	it('answers false with no context to write', () => {
		within(undefined)

		expect(declareProvider('stripe')).toBe(false)
	})

	it('throws when no context package registered its reader — a webhook must not record as the system in silence', () => {
		registerAuditContext(undefined)

		expect(() => declareProvider('stripe')).toThrow(
			'declareProvider found no context',
		)
	})

	it('refuses a blank provider', () => {
		expect(() => declareProvider('  ')).toThrow('provider’s name')
	})
})
