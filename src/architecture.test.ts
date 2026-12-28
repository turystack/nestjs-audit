import { defineEvent } from '@turystack/nestjs-events'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
	clearAuditArchitecture,
	describeArchitecture,
	describeAuditArchitecture,
} from '@/architecture.js'
import { defineAuditAction, defineAuditCatalogue } from '@/audit.action.js'

const RoleChanged = defineEvent(
	'iam.membership_role_changed',
	z.object({
		identifier: z.string(),
		membership_id: z.string(),
		role_id: z.string(),
	}),
)
const PasswordChanged = defineEvent(
	'iam.user_password_changed',
	z.object({
		identifier: z.string(),
		user_id: z.string(),
	}),
)

function declare() {
	const roleChanged = defineAuditAction({
		action: 'member_role_changed',
		changes: [
			'role_id',
		],
		from: RoleChanged,
		map: () => null,
		subject: z.object({
			membership_id: z.string(),
		}),
	})
	const passwordChanged = defineAuditAction({
		action: 'password_changed',
		from: PasswordChanged,
		map: () => null,
		subject: z.object({
			user_id: z.string(),
		}),
	})
	return {
		passwordChanged,
		roleChanged,
	}
}

describe('describeAuditArchitecture', () => {
	afterEach(() => clearAuditArchitecture())

	it('is no section when no action was declared', () => {
		expect(describeArchitecture()).toEqual([])
	})

	it('records every action on globalThis and the catalogue in meta, as plain data', () => {
		process.env.AUDIT_PROBE_SECRET = 'segredo-xyz'
		const { roleChanged } = declare()
		const catalogue = defineAuditCatalogue([
			roleChanged,
		])

		// What the definers return is unchanged.
		expect(catalogue.names).toEqual([
			'member_role_changed',
		])
		expect(Object.isFrozen(roleChanged)).toBe(true)

		const registry = (globalThis as Record<symbol, unknown>)[
			Symbol.for('@turystack/nestjs-audit:architecture')
		] as {
			actions: Map<string, unknown>
		}
		expect(registry.actions.size).toBe(2)

		const sections = describeAuditArchitecture()
		expect(sections).toEqual([
			{
				items: [
					{
						catalogued: true,
						changes: [
							'role_id',
						],
						from: [
							'iam.membership_role_changed',
						],
						id: 'member_role_changed',
						subject: [
							'membership_id',
						],
					},
					{
						catalogued: false,
						changes: [],
						from: [
							'iam.user_password_changed',
						],
						id: 'password_changed',
						subject: [
							'user_id',
						],
					},
				],
				meta: {
					catalogue: [
						'member_role_changed',
					],
				},
				section: 'audit',
				source: '@turystack/nestjs-audit',
				version: 1,
			},
		])
		const json = JSON.stringify(sections)
		expect(JSON.parse(json)).toEqual(sections)
		expect(json).not.toContain('segredo-xyz')
		delete process.env.AUDIT_PROBE_SECRET
	})

	it('one action declared twice is one entry, and a refused one records nothing', () => {
		declare()
		declare()
		expect(describeAuditArchitecture()[0].items).toHaveLength(2)
		clearAuditArchitecture()
		expect(() =>
			defineAuditAction({
				action: 'password_change',
				from: PasswordChanged,
				map: () => null,
				subject: z.object({
					user_id: z.string(),
				}),
			}),
		).toThrow()
		expect(describeAuditArchitecture()).toEqual([])
	})
})
