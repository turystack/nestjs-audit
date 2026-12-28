import 'reflect-metadata'

import { Module } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import { ContextModule, runWithContext } from '@turystack/nestjs-context'
import { DatabaseModule, DatabaseService } from '@turystack/nestjs-database'
import {
	createSchemaBuilder,
	materializeSchema,
} from '@turystack/nestjs-database/postgresql'
import { type EnvelopeActor, encodePayload } from '@turystack/nestjs-events'
import { eventOutboxTables } from '@turystack/nestjs-events/outbox'
import { PublisherService } from '@turystack/nestjs-events/publisher'
import {
	PublisherTestingModule,
	publishedEvents,
} from '@turystack/nestjs-events/testing'
import {
	Handler,
	Serverless,
	WorkersModule,
} from '@turystack/nestjs-events/workers'
import { sql } from 'drizzle-orm'
import {
	getTableConfig,
	type PgColumn,
	PgDialect,
	type PgTable,
} from 'drizzle-orm/pg-core'
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { auditActor } from '@/audit.actor.js'
import { AuditActionInvalidError } from '@/audit.errors.js'
import {
	catalogue,
	MembershipUpdated,
	PasswordChanged,
	roleChange,
} from '@/audit.fixture.js'
import {
	AUDIT_TRAIL_HANDLER_OPTIONS,
	AuditTrailHandler,
} from '@/audit.handler.js'
import { AuditTrailModule } from '@/audit.module.js'
import { AuditTrailService } from '@/audit.service.js'
import { AuditStore } from '@/audit.store.js'
import { auditTables } from '@/audit.table.js'

/**
 * No mocks: a real Postgres at `TEST_DATABASE_URL`, the table built from
 * `auditTables` itself, the real publisher reading the real context, the real
 * worker runtime (`Serverless.create`) fed the SQS batch the bus rule would
 * deliver, and the trail writing through `DatabaseModule`.
 */
const DATABASE_URL =
	process.env.TEST_DATABASE_URL ??
	'postgres://turystack:turystack@localhost:5442/turystack_test'

/** The project's schema: the trail, and the outbox every bus app carries. */
const schemaResolver = (schema: ReturnType<typeof createSchemaBuilder>) => ({
	...auditTables(schema),
	...eventOutboxTables(schema),
})

/** The migration drizzle would write, rendered from the declaration itself. */
function createTableSql(name: 'audit_event' | 'outbox_event'): string {
	const dialect = new PgDialect()
	const table = (
		materializeSchema(
			schemaResolver(createSchemaBuilder()) as never,
		) as unknown as Record<string, PgTable>
	)[name]
	const config = getTableConfig(table)
	const render = (value: unknown) =>
		dialect.sqlToQuery(value as never).sql.replaceAll(`"${config.name}".`, '')
	const columns = (config.columns as PgColumn[]).map((column) => {
		let definition = `"${column.name}" ${column.getSQLType()}`
		if (column.primary) {
			definition += ' primary key'
		}
		if (column.notNull) {
			definition += ' not null'
		}
		if (column.hasDefault && column.default !== undefined) {
			const value = column.default
			const isSql =
				typeof value === 'object' &&
				value !== null &&
				'queryChunks' in (value as object)
			definition += ` default ${
				isSql
					? render(value)
					: column.getSQLType() === 'jsonb'
						? `'${JSON.stringify(value)}'::jsonb`
						: String(value)
			}`
		}
		return definition
	})
	const checks = config.checks.map(
		(check) => `constraint "${check.name}" check (${render(check.value)})`,
	)
	const indexes = config.indexes.map((index) => {
		const columnList = index.config.columns
			.map((column) => {
				const indexed = column as {
					indexConfig?: {
						order?: string
					}
					name: string
				}
				return `"${indexed.name}"${indexed.indexConfig?.order === 'desc' ? ' desc' : ''}`
			})
			.join(', ')
		return `create ${index.config.unique ? 'unique ' : ''}index "${index.config.name}" on "${config.name}" (${columnList});`
	})
	return `create table "${config.name}" (${[
		...columns,
		...checks,
	].join(', ')}); ${indexes.join(' ')}`
}

const PERSON: EnvelopeActor = {
	actor_kind: 'user',
	actor_user_id: 'usr_1',
	client: 'management_app',
	ip_address: '189.40.12.80',
	session_id: 'ses_1',
	user_agent: 'Mozilla/5.0',
}

@Handler('eventbridge-sqs', AUDIT_TRAIL_HANDLER_OPTIONS, {
	queue: {
		maxReceive: 5,
	},
})
class RecordAuditEventHandler extends AuditTrailHandler {}

@Module({
	imports: [
		WorkersModule.register({
			project: 'acme',
		}),
		DatabaseModule.register({
			adapter: 'postgresql',
			postgresql: {
				url: DATABASE_URL,
			},
			schemaResolver,
		}),
		AuditTrailModule.register({
			catalogue,
		}),
	],
	providers: [
		RecordAuditEventHandler,
	],
})
class WorkersAppModule {}

/** The SQS batch the trail's queue receives: each record the bus event of one publish. */
function batch(
	records: {
		data: unknown
		messageId: string
		meta?: Parameters<typeof encodePayload>[1]
		name: string
	}[],
) {
	return {
		Records: records.map((record) => ({
			attributes: {
				ApproximateReceiveCount: '1',
			},
			body: JSON.stringify({
				detail: JSON.parse(encodePayload(record.data, record.meta)),
				'detail-type': record.name,
				id: `eb-${record.messageId}`,
				source: 'acme',
				time: '2026-09-24T16:02:09Z',
			}),
			eventSource: 'aws:sqs',
			messageId: record.messageId,
		})),
	}
}

type RawClient = {
	execute(query: unknown): Promise<{
		rows: Record<string, unknown>[]
	}>
}

let api: TestingModule
let reader: TestingModule
let database: RawClient
let worker: ReturnType<typeof Serverless.create>
let busName: string | undefined

beforeAll(async () => {
	busName = process.env.EVENT_BUS_NAME
	process.env.EVENT_BUS_NAME = 'dev-acme-bus'

	reader = await Test.createTestingModule({
		imports: [
			DatabaseModule.register({
				adapter: 'postgresql',
				postgresql: {
					url: DATABASE_URL,
				},
				schemaResolver,
			}),
			AuditTrailModule.register({
				catalogue,
			}),
		],
	}).compile()
	database = reader.get(DatabaseService).raw as unknown as RawClient
	await database.execute(
		sql.raw(
			'drop table if exists audit_event; drop table if exists outbox_event',
		),
	)
	await database.execute(sql.raw(createTableSql('audit_event')))
	await database.execute(sql.raw(createTableSql('outbox_event')))
	await reader.init()

	api = await Test.createTestingModule({
		imports: [
			ContextModule.register(),
			PublisherTestingModule.register({
				project: 'acme',
			}),
		],
	}).compile()
	await api.init()

	worker = Serverless.create(WorkersAppModule)
})

afterAll(async () => {
	await database?.execute(
		sql.raw(
			'drop table if exists audit_event; drop table if exists outbox_event',
		),
	)
	await api?.close()
	await reader?.close()
	if (busName === undefined) {
		delete process.env.EVENT_BUS_NAME
	} else {
		process.env.EVENT_BUS_NAME = busName
	}
})

beforeEach(async () => {
	await database.execute(sql.raw('delete from audit_event'))
	publishedEvents(api).clear()
})

/** Every row as Postgres holds it; drizzle hands timestamps back as text. */
const rows = async () =>
	(
		await database.execute(
			sql.raw(
				'select action, actor_kind, actor_user_id, session_id, client, ip_address, user_agent, correlation_id, organization_id, workspace_id, subject, changes, fact_reference, occurred_at, created_at, is_test from audit_event order by action',
			),
		)
	).rows.map((row) => ({
		...row,
		created_at: new Date(String(row.created_at)),
		occurred_at: new Date(String(row.occurred_at)),
	}))

describe('the audit trail, end to end on Postgres', () => {
	it('a person’s action: context → publisher → envelope → worker → one row with who, from where, what changed', async () => {
		const publisher = api.get(PublisherService)

		// the API: a signed-in person changes a role, inside the request's context
		runWithContext(
			{
				actor: {
					client: 'management_app',
					id: 'usr_1',
					sessionId: 'ses_1',
				},
				correlationId: 'req-role',
				ipAddress: '189.40.12.80',
				userAgent: 'Mozilla/5.0',
			} as never,
			() => {
				expect(auditActor()).toMatchObject({
					actor_kind: 'user',
					client: 'management_app',
					correlation_id: 'req-role',
				})
				publisher.publish(MembershipUpdated, roleChange())
			},
		)
		await publisher.flush()
		const [published] = publishedEvents(api).all()
		expect(published.actor).toEqual(PERSON)

		// the worker: the rule delivers it to the trail's queue
		const result = await worker(
			batch([
				{
					data: published.data,
					messageId: 'm-1',
					meta: {
						actor: published.actor,
						correlationId: published.correlationId,
					},
					name: published.name,
				},
			]),
			{},
		)

		// no failed record: nothing goes back to the queue
		expect(result).toBeUndefined()
		const [row] = await rows()
		expect(row).toMatchObject({
			action: 'member_role_changed',
			actor_kind: 'user',
			actor_user_id: 'usr_1',
			changes: {
				role_id: {
					after: 'rol_owner',
					before: 'rol_member',
				},
			},
			client: 'management_app',
			correlation_id: 'req-role',
			fact_reference: 'member_role_changed:mbr_1#2026-09-24T16:02:08.000Z',
			ip_address: '189.40.12.80',
			is_test: false,
			occurred_at: new Date('2026-09-24T16:02:08.000Z'),
			organization_id: 'org_1',
			session_id: 'ses_1',
			subject: {
				membership_id: 'mbr_1',
				user_id: 'usr_2',
			},
			user_agent: 'Mozilla/5.0',
			workspace_id: null,
		})
		expect((row.created_at as Date) >= (row.occurred_at as Date)).toBe(true)
	})

	it('a redelivered fact is one row; a fact out of the catalogue is no row and no failure', async () => {
		const record = {
			data: roleChange(),
			messageId: 'm-1',
			meta: {
				actor: PERSON,
			},
			name: 'iam.membership_updated',
		}

		const first = await worker(
			batch([
				record,
				{
					data: {
						identifier: 'ntf_1',
					},
					messageId: 'm-2',
					name: 'ntf.notification_read',
				},
			]),
			{},
		)
		const again = await worker(
			batch([
				record,
			]),
			{},
		)

		expect(first).toBeUndefined()
		expect(again).toBeUndefined()
		expect(await rows()).toHaveLength(1)
	})

	it('a derived write — no actor — is the system’s, tied to the action by the correlation id', async () => {
		await worker(
			batch([
				{
					data: {
						identifier: 'pwd_1',
						user_id: 'usr_1',
					},
					messageId: 'm-1',
					meta: {
						actor: {
							actor_kind: 'system',
							actor_user_id: null,
							client: null,
							ip_address: null,
							session_id: null,
							user_agent: null,
						},
						correlationId: 'req-original',
						publishedAt: '2026-09-24T16:05:00.000Z',
					},
					name: PasswordChanged.name,
				},
			]),
			{},
		)

		expect(await rows()).toEqual([
			expect.objectContaining({
				action: 'password_changed',
				actor_kind: 'system',
				actor_user_id: null,
				client: null,
				correlation_id: 'req-original',
				ip_address: null,
				occurred_at: new Date('2026-09-24T16:05:00.000Z'),
				organization_id: null,
				session_id: null,
				user_agent: null,
			}),
		])
	})

	it('a write that fails goes back to the queue, and its retry writes it', async () => {
		const insert = vi
			.spyOn(AuditStore.prototype, 'insertMany')
			.mockRejectedValueOnce(new Error('connection reset'))
		const record = {
			data: roleChange(),
			messageId: 'm-retry',
			name: 'iam.membership_updated',
		}

		const failed = await worker(
			batch([
				record,
			]),
			{},
		)
		expect(failed).toEqual({
			batchItemFailures: [
				{
					itemIdentifier: 'm-retry',
				},
			],
		})
		// The failure really happened: a spy on a method the worker does not call
		// would leave the row written and prove nothing.
		expect(insert).toHaveBeenCalledTimes(1)
		expect(await rows()).toHaveLength(0)

		const retried = await worker(
			batch([
				record,
			]),
			{},
		)
		expect(retried).toBeUndefined()
		expect(await rows()).toHaveLength(1)
		insert.mockRestore()
	})

	it('the database refuses an actor block that is not consistent', async () => {
		const insert = (actor: string, user: string, session: string, ip: string) =>
			database.execute(
				sql.raw(
					`insert into audit_event (audit_event_id, actor_kind, actor_user_id, session_id, ip_address, action, subject, fact_reference, occurred_at) values ('aud_x${Math.random().toString(36).slice(2)}', '${actor}', ${user}, ${session}, ${ip}, 'a_created', '{}', 'k${Math.random()}', now())`,
				),
			)

		await expect(insert('system', "'usr_1'", 'null', 'null')).rejects.toThrow()
		await expect(insert('user', 'null', 'null', 'null')).rejects.toThrow()
		await expect(insert('system', 'null', "'ses_1'", 'null')).rejects.toThrow()
		await expect(
			insert('provider', 'null', 'null', "'1.1.1.1'"),
		).rejects.toThrow()
		await expect(insert('robot', 'null', 'null', 'null')).rejects.toThrow()
		await expect(
			insert('system', 'null', 'null', 'null'),
		).resolves.toBeDefined()
	})
})

describe('the history, on Postgres', () => {
	async function seed() {
		const events = [
			{
				at: '2026-09-01T10:00:00.000Z',
				correlation: 'req-a',
				organization: 'org_1',
				role: 'rol_a',
				workspace: null,
			},
			{
				at: '2026-09-02T10:00:00.000Z',
				correlation: 'req-b',
				organization: 'org_1',
				role: 'rol_b',
				workspace: 'wks_1',
			},
			{
				at: '2026-09-03T10:00:00.000Z',
				correlation: 'req-c',
				organization: 'org_1',
				role: 'rol_c',
				workspace: 'wks_2',
			},
			{
				at: '2026-09-03T10:00:00.000Z',
				correlation: 'req-d',
				organization: 'org_2',
				role: 'rol_d',
				workspace: null,
			},
		]
		await worker(
			batch(
				events.map((event, index) => ({
					data: roleChange({
						identifier: `mbr_${index}#${event.at}`,
						membership_id: `mbr_${index}`,
						organization_id: event.organization,
						role_id: event.role,
						updated_at: new Date(event.at),
						workspace_id: event.workspace,
					}),
					messageId: `m-${index}`,
					meta: {
						actor: PERSON,
						correlationId: event.correlation,
					},
					name: 'iam.membership_updated',
				})),
			),
			{},
		)
		await worker(
			batch([
				{
					data: {
						identifier: 'pwd_1',
						user_id: 'usr_1',
					},
					messageId: 'm-account',
					meta: {
						publishedAt: '2026-09-04T10:00:00.000Z',
					},
					name: PasswordChanged.name,
				},
			]),
			{},
		)
	}

	it('pages one organization newest first by (occurred_at, audit_event_id), to the end', async () => {
		await seed()
		const trail = reader.get(AuditTrailService)

		const first = await trail.list({
			limit: 2,
			organization_id: 'org_1',
		})
		const second = await trail.list({
			cursor: first.next_cursor as string,
			limit: 2,
			organization_id: 'org_1',
		})

		expect(first.items.map((item) => item.correlation_id)).toEqual([
			'req-c',
			'req-b',
		])
		expect(second.items.map((item) => item.correlation_id)).toEqual([
			'req-a',
		])
		expect(second.next_cursor).toBeNull()
	})

	it('filters by workspace with the organization-wide rows, actor, action, period, correlation, and the account level', async () => {
		await seed()
		const trail = reader.get(AuditTrailService)
		const correlations = async (
			query: Parameters<AuditTrailService['list']>[0],
		) => (await trail.list(query)).items.map((item) => item.correlation_id)

		expect(
			await correlations({
				include_organization_wide: true,
				organization_id: 'org_1',
				workspace_id: 'wks_1',
			}),
		).toEqual([
			'req-b',
			'req-a',
		])
		expect(
			await correlations({
				organization_id: 'org_1',
				workspace_id: 'wks_1',
			}),
		).toEqual([
			'req-b',
		])
		expect(
			await correlations({
				actor_user_id: 'usr_1',
				all_organizations: true,
				from: '2026-09-02T00:00:00.000Z',
				to: '2026-09-03T10:00:00.000Z',
			}),
		).toHaveLength(3)
		expect(
			await correlations({
				all_organizations: true,
				correlation_id: 'req-d',
			}),
		).toEqual([
			'req-d',
		])
		expect(
			(
				await trail.list({
					action: 'password_changed',
					all_organizations: true,
				})
			).items,
		).toEqual([
			expect.objectContaining({
				actor_kind: 'system',
				organization_id: null,
			}),
		])
		expect(
			(
				await trail.list({
					organization_id: null,
				})
			).items.map((item) => item.action),
		).toEqual([
			'password_changed',
		])
		await expect(
			trail.list({
				action: 'deal_won',
				all_organizations: true,
			}),
		).rejects.toThrow(AuditActionInvalidError)
	})

	it('breaks a tie on occurred_at by audit_event_id, one row per page, none twice', async () => {
		const at = '2026-09-10T10:00:00.000Z'
		await worker(
			batch(
				[
					'x',
					'y',
					'z',
				].map((suffix, index) => ({
					data: roleChange({
						identifier: `mbr_${suffix}#${at}`,
						membership_id: `mbr_${suffix}`,
						updated_at: new Date(at),
					}),
					messageId: `tie-${index}`,
					meta: {
						correlationId: `req-${suffix}`,
					},
					name: 'iam.membership_updated',
				})),
			),
			{},
		)
		const trail = reader.get(AuditTrailService)
		const seen: string[] = []
		let cursor: string | undefined

		do {
			const page = await trail.list({
				limit: 1,
				organization_id: 'org_1',
				...(cursor && {
					cursor,
				}),
			})
			seen.push(...page.items.map((item) => item.audit_event_id))
			cursor = page.next_cursor ?? undefined
		} while (cursor)

		expect(seen).toHaveLength(3)
		expect(new Set(seen).size).toBe(3)
		expect(seen).toEqual(
			[
				...seen,
			].sort((a, b) => (a < b ? 1 : -1)),
		)
	})

	it('reads one row, refusing it to another organization', async () => {
		await seed()
		const trail = reader.get(AuditTrailService)
		const [item] = (
			await trail.list({
				organization_id: 'org_2',
			})
		).items

		expect(
			await trail.get(item.audit_event_id, {
				organization_id: 'org_2',
			}),
		).toEqual(item)
		expect(
			await trail.get(item.audit_event_id, {
				all_organizations: true,
			}),
		).toEqual(item)
		await expect(
			trail.get(item.audit_event_id, {
				organization_id: 'org_1',
			}),
		).rejects.toMatchObject({
			code: 'audit.audit_event_not_found',
		})
	})
})
