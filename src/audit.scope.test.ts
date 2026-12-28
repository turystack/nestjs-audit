import { Test } from '@nestjs/testing'
import { DatabaseService } from '@turystack/nestjs-database'
import {
	createSchemaBuilder,
	materializeSchema,
} from '@turystack/nestjs-database/postgresql'
import { defineEvent, SYSTEM_ACTOR } from '@turystack/nestjs-events'
import { LoggerService } from '@turystack/nestjs-logger'
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { defineAuditAction, defineAuditCatalogue } from '@/audit.action.js'
import { auditColumnsOf } from '@/audit.columns.js'
import { AUDIT_TRAIL_OPTIONS } from '@/audit.constants.js'
import { AuditFactInvalidError } from '@/audit.errors.js'
import { catalogue, PERSON } from '@/audit.fixture.js'
import { AuditTrailModule } from '@/audit.module.js'
import { AuditTrailService } from '@/audit.service.js'
import { type AuditRow, AuditStore } from '@/audit.store.js'
import { auditTables } from '@/audit.table.js'
import type { AuditTrailOptions } from '@/audit.types.js'

const LocationUpdated = defineEvent(
	'prt.location_updated',
	z.object({
		identifier: z.string(),
		organization_id: z.string().nullable(),
		partner_location_id: z.string().nullable(),
		user_id: z.string().nullable(),
	}),
)

/** The location's action, its scope whatever the test makes `scope` return. */
function locationCatalogue(
	scope: (fact: { partner_location_id: string | null }) => unknown = (
		fact,
	) => ({
		partner_location_id: fact.partner_location_id,
	}),
) {
	return defineAuditCatalogue([
		defineAuditAction({
			action: 'location_updated',
			from: LocationUpdated,
			map: (fact) => ({
				organization_id: fact.organization_id,
				scope: scope(fact) as never,
				subject: {
					partner_location_id: fact.partner_location_id,
				},
			}),
			subject: z.object({
				partner_location_id: z.string().nullable(),
			}),
		}),
	])
}

function database() {
	return {
		hasTable: (name: string) => name === 'audit_event',
		raw: {
			execute: vi.fn(),
		},
	}
}

function service(custom = locationCatalogue(), options?: AuditTrailOptions) {
	const trail = new AuditTrailService(
		custom,
		database() as never,
		options ?? {
			correlationColumn: 'correlation_code',
			scopeColumns: [
				'partner_location_id',
			],
		},
	)
	trail.onModuleInit()
	return trail
}

function locationFact(overrides: Record<string, unknown> = {}) {
	return {
		data: {
			identifier: 'plc_1#t1',
			organization_id: 'org_1',
			partner_location_id: 'plc_1',
			user_id: 'usr_9',
			...overrides,
		},
		name: LocationUpdated.name,
	}
}

let inserted: AuditRow[]

beforeEach(() => {
	inserted = []
	vi.spyOn(AuditStore.prototype, 'insertMany').mockImplementation(
		async (_executor, rows) => {
			inserted.push(...rows)
			return new Set(rows.map((row) => row.fact_reference))
		},
	)
})

afterEach(() => {
	vi.restoreAllMocks()
})

describe('auditColumnsOf', () => {
	it('defaults to the lib’s own layout', () => {
		expect(auditColumnsOf(undefined)).toEqual({
			correlation: 'correlation_id',
			scope: [],
		})
	})

	it.each([
		[
			{
				scopeColumns: 'partner_location_id',
			},
			'scopeColumns is a list of column names',
		],
		[
			{
				scopeColumns: [
					'Partner Location',
				],
			},
			'is no snake_case column name',
		],
		[
			{
				scopeColumns: [
					'workspace_id',
				],
			},
			'workspace_id is a column every audit_event already has',
		],
		[
			{
				correlationColumn: 'subject',
			},
			'subject is a column every audit_event already has',
		],
		[
			{
				correlationColumn: 'partner_location_id',
				scopeColumns: [
					'partner_location_id',
				],
			},
			'partner_location_id is named twice',
		],
		[
			{
				correlationColumn: 'correlation_code',
				scopeColumns: [
					'correlation_id',
				],
			},
			'correlation_id is a column every audit_event already has',
		],
	])('refuses %j', (options, reason) => {
		expect(() => auditColumnsOf(options as never)).toThrow(reason)
	})
})

describe('auditTables with the project’s layout', () => {
	const tables = materializeSchema(
		auditTables(createSchemaBuilder(), {
			correlationColumn: 'correlation_code',
			scopeColumns: [
				'partner_location_id',
			],
		}) as never,
	) as unknown as Record<string, PgTable>
	const config = getTableConfig(tables.audit_event)
	const dialect = new PgDialect()

	it('adds each scope column and renames the correlation one, with its index', () => {
		const names = config.columns.map((column) => column.name)

		expect(names).toContain('partner_location_id')
		expect(names).toContain('correlation_code')
		expect(names).not.toContain('correlation_id')
		expect(config.indexes.map((index) => index.config.name)).toContain(
			'audit_event_correlation_code_index',
		)
	})

	it('holds each scope column to an organization, as the workspace is', () => {
		const check = config.checks.find(
			(candidate) => candidate.name === 'audit_event_partner_location_id_check',
		)

		expect(
			check &&
				dialect.sqlToQuery(check.value).sql.replaceAll('"audit_event".', ''),
		).toBe('"partner_location_id" is null or "organization_id" is not null')
	})
})

describe('AuditTrailModule.register with the project’s layout', () => {
	it('hands the trail the resolved layout and what a missing reference does', async () => {
		const module = await Test.createTestingModule({
			imports: [
				AuditTrailModule.register({
					catalogue,
					correlationColumn: 'correlation_code',
					discardConstraints: [
						'audit_event_organization_fk',
					],
					onMissingReference: 'discard',
					scopeColumns: [
						'partner_location_id',
					],
				}),
			],
		})
			.overrideProvider(DatabaseService)
			.useValue(undefined)
			.compile()

		expect(module.get(AUDIT_TRAIL_OPTIONS)).toEqual({
			correlationColumn: 'correlation_code',
			discardConstraints: [
				'audit_event_organization_fk',
			],
			onMissingReference: 'discard',
			scopeColumns: [
				'partner_location_id',
			],
		})
	})

	it.each([
		[
			{
				onMissingReference: 'ignore',
			},
			"onMissingReference is 'throw' or 'discard'",
		],
		[
			{
				scopeColumns: [
					'organization_id',
				],
			},
			'organization_id is a column every audit_event already has',
		],
	])('refuses %j at registration', (options, reason) => {
		expect(() =>
			AuditTrailModule.register({
				catalogue,
				...(options as object),
			}),
		).toThrow(reason)
	})
})

describe('the scope a map returns', () => {
	it('writes each declared scope column, null when the map leaves it out', async () => {
		await service().record(locationFact())
		await service(locationCatalogue(() => undefined)).record(
			locationFact({
				identifier: 'plc_1#t2',
			}),
		)

		expect(inserted.map((row) => row.scope)).toEqual([
			{
				partner_location_id: 'plc_1',
			},
			{
				partner_location_id: null,
			},
		])
	})

	it.each([
		[
			'a column scopeColumns does not declare',
			() => ({
				spot_id: 'spt_1',
			}),
			{},
			'a column scopeColumns does not declare',
		],
		[
			'a scope that is no object',
			() => 'plc_1',
			{},
			'a scope that is not { column: id }',
		],
		[
			'a blank id',
			() => ({
				partner_location_id: '',
			}),
			{},
			'partner_location_id that is not an id',
		],
		[
			'a scope without an organization',
			(fact: { partner_location_id: string | null }) => ({
				partner_location_id: fact.partner_location_id,
			}),
			{
				organization_id: null,
			},
			'partner_location_id without an organization_id',
		],
	])(
		'refuses %s with audit.fact_invalid',
		async (_label, scope, data, reason) => {
			const recording = service(locationCatalogue(scope as never)).record(
				locationFact(data),
			)

			await expect(recording).rejects.toThrow(AuditFactInvalidError)
			await expect(recording).rejects.toThrow(reason)
			expect(inserted).toEqual([])
		},
	)
})

describe('an action that names its actor', () => {
	function namedCatalogue(
		actor: (
			fact: {
				user_id: string | null
			},
			meta: {
				actor: typeof PERSON | typeof SYSTEM_ACTOR
			},
		) => unknown,
		map = vi.fn(
			(
				fact: {
					organization_id: string | null
					partner_location_id: string | null
				},
				_meta: unknown,
			) => ({
				organization_id: fact.organization_id,
				subject: {
					partner_location_id: fact.partner_location_id,
				},
			}),
		),
	) {
		return {
			catalogue: defineAuditCatalogue([
				defineAuditAction({
					action: 'location_updated',
					actor: actor as never,
					from: LocationUpdated,
					map,
					subject: z.object({
						partner_location_id: z.string().nullable(),
					}),
				}),
			]),
			map,
		}
	}

	it('records the person the fact names when no session carried them, and hands map that actor', async () => {
		const actor = vi.fn((fact: { user_id: string | null }) => ({
			...SYSTEM_ACTOR,
			actor_kind: 'user',
			actor_user_id: fact.user_id,
		}))
		const named = namedCatalogue(actor)

		await service(named.catalogue).record(locationFact())

		expect(actor).toHaveBeenCalledWith(
			expect.objectContaining({
				user_id: 'usr_9',
			}),
			{
				actor: SYSTEM_ACTOR,
				name: LocationUpdated.name,
			},
		)
		expect(named.map.mock.calls[0]?.[1]).toEqual({
			actor: {
				...SYSTEM_ACTOR,
				actor_kind: 'user',
				actor_user_id: 'usr_9',
			},
			name: LocationUpdated.name,
		})
		expect(inserted[0]).toMatchObject({
			actor_kind: 'user',
			actor_user_id: 'usr_9',
			session_id: null,
		})
	})

	it('hands the envelope’s block to map when the action names no actor', async () => {
		const map = vi.fn((_fact: unknown, _meta: unknown) => ({
			organization_id: 'org_1',
			subject: {
				partner_location_id: 'plc_1',
			},
		}))

		await service(
			defineAuditCatalogue([
				defineAuditAction({
					action: 'location_updated',
					from: LocationUpdated,
					map,
					subject: z.object({
						partner_location_id: z.string(),
					}),
				}),
			]),
		).record({
			...locationFact(),
			actor: PERSON,
		})

		expect(map.mock.calls[0]?.[1]).toEqual({
			actor: PERSON,
			name: LocationUpdated.name,
		})
		expect(inserted[0]).toMatchObject(PERSON)
	})

	it('refuses an inconsistent block with audit.fact_invalid', async () => {
		const named = namedCatalogue(() => ({
			...SYSTEM_ACTOR,
			actor_kind: 'user',
		}))

		await expect(
			service(named.catalogue).record(locationFact()),
		).rejects.toThrow('actor returned no consistent actor block')
		expect(inserted).toEqual([])
	})

	it('refuses an actor that is not a function at definition', () => {
		expect(() =>
			defineAuditAction({
				action: 'location_updated',
				actor: 'system' as never,
				from: LocationUpdated,
				map: () => null,
				subject: z.object({
					partner_location_id: z.string(),
				}),
			}),
		).toThrow('actor is a function from the fact to its actor block')
	})
})

describe('a write a foreign key refuses', () => {
	function foreignKeyError() {
		return new Error('Failed query: insert into "audit_event" …', {
			cause: Object.assign(
				new Error(
					'insert or update on table "audit_event" violates foreign key constraint "audit_event_actor_user_fk"',
				),
				{
					code: '23503',
					constraint: 'audit_event_actor_user_fk',
					detail:
						'Key (actor_user_id)=(usr_9) is not present in table "iam_user".',
				},
			),
		})
	}

	it('is discarded, logged with its reason, and acknowledged, when the trail discards such facts', async () => {
		const warn = vi
			.spyOn(LoggerService.prototype, 'warn')
			.mockImplementation(() => undefined)
		vi.mocked(AuditStore.prototype.insertMany).mockRejectedValueOnce(
			foreignKeyError(),
		)

		const result = await service(locationCatalogue(), {
			onMissingReference: 'discard',
			scopeColumns: [
				'partner_location_id',
			],
		}).record({
			...locationFact(),
			correlation_id: 'req-9',
		})

		expect(result).toEqual({
			discarded: [
				'location_updated',
			],
			duplicates: [],
			recorded: [],
			skipped: [],
		})
		expect(warn).toHaveBeenCalledWith(
			'Audit event discarded — it names a row that no longer exists',
			{
				actions: 'location_updated',
				constraint: 'audit_event_actor_user_fk',
				correlation_id: 'req-9',
				detail:
					'Key (actor_user_id)=(usr_9) is not present in table "iam_user".',
				event: LocationUpdated.name,
				fact_references: 'location_updated:plc_1#t1',
			},
		)
	})

	it('reads the violation on the error itself too, without a constraint or a detail', async () => {
		vi.spyOn(LoggerService.prototype, 'warn').mockImplementation(
			() => undefined,
		)
		vi.mocked(AuditStore.prototype.insertMany).mockRejectedValueOnce(
			Object.assign(new Error('fk'), {
				code: '23503',
			}),
		)

		const result = await service(locationCatalogue(), {
			onMissingReference: 'discard',
			scopeColumns: [
				'partner_location_id',
			],
		}).record(locationFact())

		expect(result.discarded).toEqual([
			'location_updated',
		])
	})

	it('discards only the constraints it is told to, and throws any other foreign key', async () => {
		vi.spyOn(LoggerService.prototype, 'warn').mockImplementation(
			() => undefined,
		)
		const options = {
			discardConstraints: [
				'audit_event_actor_user_fk',
			],
			onMissingReference: 'discard' as const,
			scopeColumns: [
				'partner_location_id',
			],
		}
		vi.mocked(AuditStore.prototype.insertMany)
			.mockRejectedValueOnce(foreignKeyError())
			.mockRejectedValueOnce(
				Object.assign(new Error('location fk'), {
					code: '23503',
					constraint: 'audit_event_partner_location_fk',
				}),
			)

		expect(
			(await service(locationCatalogue(), options).record(locationFact()))
				.discarded,
		).toEqual([
			'location_updated',
		])
		await expect(
			service(locationCatalogue(), options).record(locationFact()),
		).rejects.toThrow('location fk')
	})

	it('throws, by default, so the record goes back to its queue', async () => {
		vi.mocked(AuditStore.prototype.insertMany).mockRejectedValueOnce(
			foreignKeyError(),
		)

		await expect(
			service(locationCatalogue(), {
				scopeColumns: [
					'partner_location_id',
				],
			}).record(locationFact()),
		).rejects.toThrow('Failed query')
	})

	it('throws any other failure even when the trail discards missing references', async () => {
		vi.mocked(AuditStore.prototype.insertMany).mockRejectedValueOnce(
			Object.assign(new Error('unique'), {
				code: '23505',
			}),
		)

		await expect(
			service(locationCatalogue(), {
				onMissingReference: 'discard',
				scopeColumns: [
					'partner_location_id',
				],
			}).record(locationFact()),
		).rejects.toThrow('unique')
	})
})

describe('the history by scope', () => {
	it('narrows the list to the scope columns’ values it is given', async () => {
		const list = vi.spyOn(AuditStore.prototype, 'list').mockResolvedValue([])

		await service().list({
			organization_id: 'org_1',
			scope: {
				partner_location_id: 'plc_1',
			},
		})

		expect(list.mock.calls[0]?.[1]).toEqual({
			organization: {
				value: 'org_1',
			},
			scope: {
				partner_location_id: 'plc_1',
			},
		})
	})
})

describe('the rows of a fact, unwritten', () => {
	it('builds what record writes, with no database, naming the skipped actions', () => {
		const trail = new AuditTrailService(catalogue, undefined, undefined)
		const built = trail.rowsOf({
			actor: PERSON,
			data: {
				identifier: 'mbr_1#t',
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
			},
			name: 'iam.membership_updated',
		})

		expect(built.skipped).toEqual([
			'member_suspended',
		])
		expect(built.rows).toEqual([
			expect.objectContaining({
				...PERSON,
				action: 'member_role_changed',
				fact_reference: 'member_role_changed:mbr_1#t',
				scope: {},
			}),
		])
		expect(inserted).toEqual([])
	})
})
