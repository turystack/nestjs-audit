import { registerTestContextReader } from '@turystack/nestjs-database'
import { defineEvent } from '@turystack/nestjs-events'
import { LoggerService } from '@turystack/nestjs-logger'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineAuditAction, defineAuditCatalogue } from '@/audit.action.js'
import {
	AuditActionInvalidError,
	AuditEventNotFoundError,
	AuditFactInvalidError,
	AuditPeriodInvalidError,
	AuditScopeRequiredError,
} from '@/audit.errors.js'
import {
	catalogue,
	MembershipUpdated,
	PasswordChanged,
	PERSON,
	roleChange,
} from '@/audit.fixture.js'
import { AuditTrailService } from '@/audit.service.js'
import { type AuditRow, AuditStore } from '@/audit.store.js'
import type { AuditEvent } from '@/audit.types.js'

function database(options: { execute?: boolean; table?: boolean } = {}) {
	return {
		hasTable: (name: string) =>
			(options.table ?? true) && name === 'audit_event',
		raw:
			options.execute === false
				? {}
				: {
						execute: vi.fn(),
					},
	}
}

function service(custom = catalogue) {
	const trail = new AuditTrailService(custom, database() as never)
	trail.onModuleInit()
	return trail
}

let inserted: AuditRow[]
let existing: Set<string>

beforeEach(() => {
	inserted = []
	existing = new Set()
	vi.spyOn(AuditStore.prototype, 'insertMany').mockImplementation(
		async (_executor, rows) => {
			const written = new Set<string>()
			for (const row of rows) {
				if (existing.has(row.fact_reference)) {
					continue
				}
				existing.add(row.fact_reference)
				inserted.push(row)
				written.add(row.fact_reference)
			}
			return written
		},
	)
})

afterEach(() => {
	vi.restoreAllMocks()
})

describe('AuditTrailService.record', () => {
	it('writes the catalogue’s action with the envelope’s actor block and correlation id', async () => {
		const result = await service().record({
			actor: PERSON,
			correlation_id: 'req-1',
			data: roleChange(),
			name: 'iam.membership_updated',
			published_at: '2026-09-24T16:02:09.000Z',
		})

		expect(result).toEqual({
			discarded: [],
			duplicates: [],
			recorded: [
				'member_role_changed',
			],
			skipped: [
				'member_suspended',
			],
		})
		expect(inserted).toEqual([
			{
				...PERSON,
				action: 'member_role_changed',
				audit_event_id: expect.stringMatching(/^aud_/),
				changes: {
					role_id: {
						after: 'rol_owner',
						before: 'rol_member',
					},
				},
				correlation_id: 'req-1',
				fact_reference: 'member_role_changed:mbr_1#2026-09-24T16:02:08.000Z',
				is_test: false,
				// the fact's own instant wins over the publish instant
				occurred_at: new Date('2026-09-24T16:02:08.000Z'),
				organization_id: 'org_1',
				scope: {},
				subject: {
					membership_id: 'mbr_1',
					user_id: 'usr_2',
				},
				workspace_id: null,
			},
		])
	})

	it('writes a redelivered fact once', async () => {
		const trail = service()
		const event = {
			actor: PERSON,
			data: roleChange(),
			name: 'iam.membership_updated',
		}

		await trail.record(event)
		const again = await trail.record(event)

		expect(inserted).toHaveLength(1)
		expect(again.duplicates).toEqual([
			'member_role_changed',
		])
	})

	it('writes every action a fact feeds, each under its own key', async () => {
		await service().record({
			data: roleChange({
				status: 'suspended',
			}),
			name: 'iam.membership_updated',
		})

		expect(inserted.map((row) => row.fact_reference)).toEqual([
			'member_role_changed:mbr_1#2026-09-24T16:02:08.000Z',
			'member_suspended:mbr_1#2026-09-24T16:02:08.000Z',
		])
	})

	it('recognises a fact out of the catalogue and skips it without failing', async () => {
		const result = await service().record({
			data: {
				identifier: 'n1',
			},
			name: 'ntf.notification_read',
		})

		expect(result).toEqual({
			discarded: [],
			duplicates: [],
			recorded: [],
			skipped: [],
		})
		expect(inserted).toEqual([])
	})

	it('records a write with no actor block as the system’s, tied by the correlation id', async () => {
		await service().record({
			correlation_id: 'req-person',
			data: {
				identifier: 'pwd_1',
				user_id: 'usr_1',
			},
			name: 'iam.password_changed',
			published_at: '2026-09-24T16:02:09.000Z',
		})

		expect(inserted[0]).toMatchObject({
			actor_kind: 'system',
			actor_user_id: null,
			client: null,
			correlation_id: 'req-person',
			ip_address: null,
			occurred_at: new Date('2026-09-24T16:02:09.000Z'),
			organization_id: null,
			session_id: null,
			user_agent: null,
		})
	})

	it('falls back to the worker’s clock when nothing says when', async () => {
		const before = Date.now()
		await service().record({
			data: {
				identifier: 'pwd_2',
				user_id: 'usr_1',
			},
			name: 'iam.password_changed',
		})

		expect(inserted[0].occurred_at.getTime()).toBeGreaterThanOrEqual(before)
		expect(inserted[0].correlation_id).toBeNull()
	})

	it('marks the row a test row inside a test run', async () => {
		registerTestContextReader(() => true)

		try {
			await service().record({
				data: {
					identifier: 'pwd_3',
					user_id: 'usr_1',
				},
				name: 'iam.password_changed',
			})
		} finally {
			registerTestContextReader(undefined)
		}

		expect(inserted[0].is_test).toBe(true)
	})

	it('throws a failed write as it is: the record goes back to its queue', async () => {
		vi.mocked(AuditStore.prototype.insertMany).mockRejectedValueOnce(
			new Error('connection refused'),
		)

		await expect(
			service().record({
				data: {
					identifier: 'pwd_4',
					user_id: 'usr_1',
				},
				name: 'iam.password_changed',
			}),
		).rejects.toThrow('connection refused')
	})

	describe('a fact the catalogue declares but that cannot become its row', () => {
		function recording(
			map: (fact: never) => unknown,
			data: unknown = {
				identifier: 'x',
				user_id: 'usr_1',
			},
			changes: string[] = [
				'email',
			],
		) {
			const trail = service(
				defineAuditCatalogue([
					defineAuditAction({
						action: 'password_changed',
						changes,
						from: PasswordChanged,
						map: map as never,
						subject: z.object({
							user_id: z.string(),
						}),
					}),
				]),
			)
			return trail.record({
				data,
				name: 'iam.password_changed',
			})
		}

		it.each([
			[
				'a payload that breaks its schema',
				() => null,
				{
					identifier: 'x',
				},
				"breaks the event's schema at user_id",
			],
			[
				'a payload without identifier',
				() => null,
				{
					identifier: ' ',
					user_id: 'usr_1',
				},
				'carries no identifier',
			],
		])('refuses %s', async (_label, map, data, reason) => {
			await expect(recording(map, data)).rejects.toThrow(reason)
		})

		it.each([
			[
				'a map that returns neither row nor null',
				() => 'row',
				'neither a row nor null',
			],
			[
				'no organization_id',
				() => ({
					subject: {
						user_id: 'u',
					},
				}),
				'no organization_id',
			],
			[
				'a blank workspace_id',
				() => ({
					organization_id: 'org_1',
					subject: {
						user_id: 'u',
					},
					workspace_id: '',
				}),
				'workspace_id that is not an id',
			],
			[
				'a workspace without organization',
				() => ({
					organization_id: null,
					subject: {
						user_id: 'u',
					},
					workspace_id: 'wks_1',
				}),
				'without an organization_id',
			],
			[
				'a subject off the schema',
				() => ({
					organization_id: null,
					subject: {
						user: 'u',
					},
				}),
				"subject breaks the action's schema at user_id",
			],
			[
				'changes that are no record',
				() => ({
					changes: [],
					organization_id: null,
					subject: {
						user_id: 'u',
					},
				}),
				'not { field: { before, after } }',
			],
			[
				'a change of an undeclared field',
				() => ({
					changes: {
						password_hash: {
							after: 'b',
							before: 'a',
						},
					},
					organization_id: null,
					subject: {
						user_id: 'u',
					},
				}),
				'a field the action does not declare',
			],
			[
				'a change without before and after',
				() => ({
					changes: {
						email: 'b',
					},
					organization_id: null,
					subject: {
						user_id: 'u',
					},
				}),
				'is not { before, after }',
			],
			[
				'an occurred_at that is no instant',
				() => ({
					occurred_at: 'yesterday',
					organization_id: null,
					subject: {
						user_id: 'u',
					},
				}),
				'no instant',
			],
		])('refuses %s', async (_label, map, reason) => {
			const error = await recording(map).catch((caught: unknown) => caught)

			expect(error).toBeInstanceOf(AuditFactInvalidError)
			expect(error).toMatchObject({
				action: 'password_changed',
				code: 'audit.fact_invalid',
				event: 'iam.password_changed',
			})
			expect((error as Error).message).toContain(reason)
			expect(inserted).toEqual([])
		})

		it('writes none of a fact’s rows when one of its actions is broken', async () => {
			const broken = defineAuditCatalogue([
				defineAuditAction({
					action: 'member_role_changed',
					from: MembershipUpdated,
					map: (fact) => ({
						organization_id: fact.organization_id,
						subject: {
							membership_id: fact.membership_id,
						},
					}),
					subject: z.object({
						membership_id: z.string(),
					}),
				}),
				defineAuditAction({
					action: 'member_suspended',
					from: MembershipUpdated,
					map: () => ({}) as never,
					subject: z.object({
						membership_id: z.string(),
					}),
				}),
			])

			await expect(
				service(broken).record({
					data: roleChange(),
					name: 'iam.membership_updated',
				}),
			).rejects.toThrow(AuditFactInvalidError)
			expect(inserted).toEqual([])
		})

		it('keeps an undefined change out and an undefined side as null', async () => {
			await recording(() => ({
				changes: {
					email: {
						after: 'b@x',
						before: undefined,
					},
				},
				organization_id: null,
				subject: {
					user_id: 'u',
				},
			}))

			expect(inserted[0].changes).toEqual({
				email: {
					after: 'b@x',
					before: null,
				},
			})
		})
	})
})

describe('AuditTrailService.list and get', () => {
	const ROW: AuditEvent = {
		action: 'member_role_changed',
		actor_kind: 'user',
		actor_user_id: 'usr_1',
		audit_event_id: 'aud_2',
		changes: {},
		client: 'console',
		correlation_id: 'req-1',
		created_at: new Date('2026-09-24T16:02:09.000Z'),
		fact_reference: 'k2',
		ip_address: null,
		occurred_at: new Date('2026-09-24T16:02:08.000Z'),
		organization_id: 'org_1',
		scope: {},
		session_id: 'ses_1',
		subject: {},
		user_agent: null,
		workspace_id: null,
	}

	it('asks one row more than the page and hands a cursor only when there is a next page', async () => {
		const list = vi
			.spyOn(AuditStore.prototype, 'list')
			.mockResolvedValueOnce([
				ROW,
				{
					...ROW,
					audit_event_id: 'aud_1',
				},
			])
			.mockResolvedValueOnce([
				ROW,
			])
		const trail = service()

		const first = await trail.list({
			action: 'member_role_changed',
			limit: 1,
			organization_id: 'org_1',
		})
		const last = await trail.list({
			cursor: first.next_cursor as string,
			limit: 1,
			organization_id: 'org_1',
		})

		expect(first.items).toEqual([
			ROW,
		])
		expect(first.next_cursor).toEqual(expect.any(String))
		expect(last.next_cursor).toBeNull()
		expect(list.mock.calls[0][1]).toEqual({
			actions: [
				'member_role_changed',
			],
			organization: {
				value: 'org_1',
			},
		})
		expect(list.mock.calls[0][2]).toBe(2)
		expect(list.mock.calls[1][1]).toMatchObject({
			after: {
				audit_event_id: 'aud_2',
				occurred_at: ROW.occurred_at,
			},
		})
	})

	it('normalizes every filter and clamps the limit to 1–100', async () => {
		const list = vi.spyOn(AuditStore.prototype, 'list').mockResolvedValue([])
		const trail = service()

		await trail.list({
			action: [
				'member_suspended',
			],
			actor_user_id: 'usr_1',
			correlation_id: 'req-1',
			from: '2026-09-01T00:00:00.000Z',
			include_organization_wide: true,
			limit: 1000,
			organization_id: null,
			to: new Date('2026-09-30T00:00:00.000Z'),
			workspace_id: 'wks_1',
		})
		await trail.list({
			all_organizations: true,
			limit: 0,
		})
		await trail.list({
			all_organizations: true,
			limit: Number.NaN,
		})

		expect(list.mock.calls[0][1]).toEqual({
			actions: [
				'member_suspended',
			],
			actor_user_id: 'usr_1',
			correlation_id: 'req-1',
			from: new Date('2026-09-01T00:00:00.000Z'),
			organization: {
				value: null,
			},
			to: new Date('2026-09-30T00:00:00.000Z'),
			workspace: {
				id: 'wks_1',
				includeOrganizationWide: true,
			},
		})
		expect(list.mock.calls.map((call) => call[2])).toEqual([
			101,
			2,
			51,
		])
	})

	it.each([
		[
			{
				action: 'deal_won',
			},
			AuditActionInvalidError,
		],
		[
			{
				from: '2026-09-30',
				to: '2026-09-01',
			},
			AuditPeriodInvalidError,
		],
		[
			{
				from: 'not a date',
			},
			AuditPeriodInvalidError,
		],
	])('refuses %j', async (query, error) => {
		await expect(
			service().list({
				all_organizations: true,
				...query,
			}),
		).rejects.toThrow(error)
	})

	it('gets a row by id, refusing another organization’s as not found', async () => {
		vi.spyOn(AuditStore.prototype, 'get').mockImplementation(
			async (_executor, id) => (id === 'aud_2' ? ROW : undefined),
		)
		const trail = service()

		expect(
			await trail.get('aud_2', {
				all_organizations: true,
			}),
		).toBe(ROW)
		expect(
			await trail.get('aud_2', {
				organization_id: 'org_1',
			}),
		).toBe(ROW)
		await expect(
			trail.get('aud_2', {
				organization_id: 'org_2',
			}),
		).rejects.toThrow(AuditEventNotFoundError)
		await expect(
			trail.get('aud_9', {
				all_organizations: true,
			}),
		).rejects.toMatchObject({
			code: 'audit.audit_event_not_found',
			statusCode: 404,
		})
	})
})

describe('the scope of a read is stated, never implied', () => {
	it.each([
		[
			'no scope',
			{},
		],
		[
			'an undefined organization, as a session value can come back',
			{
				organization_id: undefined,
			},
		],
		[
			'a blank organization',
			{
				organization_id: ' ',
			},
		],
		[
			'both an organization and all of them',
			{
				all_organizations: true,
				organization_id: 'org_1',
			},
		],
	])(
		'refuses %s with audit.scope_required, reading nothing',
		async (_label, query) => {
			const list = vi.spyOn(AuditStore.prototype, 'list')
			const get = vi.spyOn(AuditStore.prototype, 'get')

			await expect(service().list(query as never)).rejects.toMatchObject({
				code: 'audit.scope_required',
			})
			await expect(service().get('aud_1', query as never)).rejects.toThrow(
				AuditScopeRequiredError,
			)
			expect(list).not.toHaveBeenCalled()
			expect(get).not.toHaveBeenCalled()
		},
	)

	it('reads every organization only when asked to', async () => {
		const list = vi.spyOn(AuditStore.prototype, 'list').mockResolvedValue([])

		await service().list({
			all_organizations: true,
		})

		expect(list.mock.calls[0][1]).toEqual({})
	})
})

describe('an action recorded from several events', () => {
	it('keys each event’s fact apart: identifiers are unique only per event', async () => {
		const StatusChanged = defineEvent(
			'iam.membership_status_changed',
			z.object({
				identifier: z.string(),
				membership_id: z.string(),
			}),
		)
		const Suspended = defineEvent(
			'iam.membership_suspended',
			z.object({
				identifier: z.string(),
				membership_id: z.string(),
			}),
		)
		const trail = service(
			defineAuditCatalogue([
				defineAuditAction({
					action: 'member_status_changed',
					from: [
						StatusChanged,
						Suspended,
					],
					map: (fact) => ({
						organization_id: 'org_1',
						subject: {
							membership_id: fact.membership_id,
						},
					}),
					subject: z.object({
						membership_id: z.string(),
					}),
				}),
			]),
		)
		const data = {
			identifier: 'mbr_1#2026-09-01T00:00:00.000Z',
			membership_id: 'mbr_1',
		}

		await trail.record({
			data,
			name: StatusChanged.name,
		})
		const second = await trail.record({
			data,
			name: Suspended.name,
		})

		expect(second.recorded).toEqual([
			'member_status_changed',
		])
		expect(inserted.map((row) => row.fact_reference)).toEqual([
			'member_status_changed:iam.membership_status_changed:mbr_1#2026-09-01T00:00:00.000Z',
			'member_status_changed:iam.membership_suspended:mbr_1#2026-09-01T00:00:00.000Z',
		])
	})
})

describe('a refused actor block', () => {
	it('is written as the system’s, and said in the log', async () => {
		const warn = vi
			.spyOn(LoggerService.prototype, 'warn')
			.mockImplementation(() => undefined)

		await service().record({
			actor_rejected: true,
			data: {
				identifier: 'pwd_r',
				user_id: 'usr_1',
			},
			name: 'iam.password_changed',
		})

		expect(inserted[0].actor_kind).toBe('system')
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('malformed actor block'),
			{
				action: 'password_changed',
				event: 'iam.password_changed',
			},
		)
	})
})

describe('AuditTrailService at boot', () => {
	it('refuses a database that cannot hold the trail', () => {
		expect(() => new AuditTrailService(catalogue).onModuleInit()).toThrow(
			'needs DatabaseModule',
		)
		expect(() =>
			new AuditTrailService(
				catalogue,
				database({
					execute: false,
				}) as never,
			).onModuleInit(),
		).toThrow('PostgreSQL table')
		expect(() =>
			new AuditTrailService(
				catalogue,
				database({
					table: false,
				}) as never,
			).onModuleInit(),
		).toThrow('spread auditTables(schema)')
	})

	it('resolves the database on first use when boot did not run', async () => {
		const trail = new AuditTrailService(catalogue, database() as never)

		await trail.record({
			data: {
				identifier: 'pwd_9',
				user_id: 'usr_1',
			},
			name: 'iam.password_changed',
		})

		expect(trail.catalogue).toBe(catalogue)
		expect(inserted).toHaveLength(1)
	})
})
