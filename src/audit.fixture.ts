import { defineEvent } from '@turystack/nestjs-events'
import { z } from 'zod'

import { defineAuditAction, defineAuditCatalogue } from '@/audit.action.js'

/** A membership whose role changed: the fact IAM publishes after the commit. */
export const MembershipUpdated = defineEvent(
	'iam.membership_updated',
	z.object({
		identifier: z.string(),
		membership_id: z.string(),
		organization_id: z.string(),
		previous: z.object({
			role_id: z.string(),
			status: z.string(),
		}),
		role_id: z.string(),
		status: z.string(),
		updated_at: z.coerce.date(),
		user_id: z.string(),
		workspace_id: z.string().nullable(),
	}),
)

/** A password change: a person's own account, no organization. */
export const PasswordChanged = defineEvent(
	'iam.password_changed',
	z.object({
		identifier: z.string(),
		user_id: z.string(),
	}),
)

/** A notification read: a fact the catalogue does not declare. */
export const NotificationRead = defineEvent(
	'ntf.notification_read',
	z.object({
		identifier: z.string(),
	}),
)

export const memberRoleChanged = defineAuditAction({
	action: 'member_role_changed',
	changes: [
		'role_id',
	],
	from: MembershipUpdated,
	map: (fact) =>
		fact.role_id === fact.previous.role_id
			? null
			: {
					changes: {
						role_id: {
							after: fact.role_id,
							before: fact.previous.role_id,
						},
					},
					occurred_at: fact.updated_at,
					organization_id: fact.organization_id,
					subject: {
						membership_id: fact.membership_id,
						user_id: fact.user_id,
					},
					workspace_id: fact.workspace_id,
				},
	subject: z.object({
		membership_id: z.string(),
		user_id: z.string(),
	}),
})

export const memberSuspended = defineAuditAction({
	action: 'member_suspended',
	from: MembershipUpdated,
	map: (fact) =>
		fact.status === 'suspended' && fact.previous.status !== 'suspended'
			? {
					organization_id: fact.organization_id,
					subject: {
						membership_id: fact.membership_id,
					},
				}
			: null,
	subject: z.object({
		membership_id: z.string(),
	}),
})

export const passwordChanged = defineAuditAction({
	action: 'password_changed',
	from: [
		PasswordChanged,
	],
	map: (fact) => ({
		organization_id: null,
		subject: {
			user_id: fact.user_id,
		},
	}),
	subject: z.object({
		user_id: z.string(),
	}),
})

export const catalogue = defineAuditCatalogue([
	memberRoleChanged,
	memberSuspended,
	passwordChanged,
])

/** A membership fact as published: the role moved from member to owner. */
export function roleChange(overrides: Record<string, unknown> = {}) {
	return {
		identifier: 'mbr_1#2026-09-24T16:02:08.000Z',
		membership_id: 'mbr_1',
		organization_id: 'org_1',
		previous: {
			role_id: 'rol_member',
			status: 'active',
		},
		role_id: 'rol_owner',
		status: 'active',
		updated_at: new Date('2026-09-24T16:02:08.000Z'),
		user_id: 'usr_2',
		workspace_id: null,
		...overrides,
	}
}

export const PERSON = {
	actor_kind: 'user',
	actor_user_id: 'usr_1',
	client: 'console',
	ip_address: '189.40.12.80',
	session_id: 'ses_1',
	user_agent: 'Mozilla/5.0',
} as const
