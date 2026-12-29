import { registerTestContextReader } from '@turystack/nestjs-database'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { auditColumnsOf } from '@/audit.columns.js'
import { type AuditRow, AuditStore, auditEventOf } from '@/audit.store.js'

const dialect = new PgDialect()

/** An executor that renders each statement as Postgres would receive it. */
function executor(rows: Record<string, unknown>[] = []) {
	const statements: {
		params: unknown[]
		sql: string
	}[] = []
	return {
		execute: async (query: SQL) => {
			statements.push(dialect.sqlToQuery(query))
			return {
				rows,
			}
		},
		statements,
	}
}

const ROW: AuditRow = {
	action: 'member_role_changed',
	actor_kind: 'user',
	actor_user_id: 'usr_1',
	audit_event_id: 'aud_1',
	changes: {
		role_id: {
			after: 'b',
			before: 'a',
		},
	},
	client: 'console',
	correlation_id: 'req-1',
	fact_reference: 'member_role_changed:mbr_1#t1',
	ip_address: '1.1.1.1',
	is_test: false,
	occurred_at: new Date('2026-09-24T16:02:08.000Z'),
	organization_id: 'org_1',
	scope: {},
	session_id: 'ses_1',
	subject: {
		membership_id: 'mbr_1',
	},
	user_agent: 'UA',
	workspace_id: null,
}

describe('AuditStore', () => {
	it('inserts once per idempotency key and answers whether it wrote', async () => {
		const store = new AuditStore()
		const written = executor([
			{
				fact_reference: ROW.fact_reference,
			},
		])
		const duplicate = executor([])

		expect(await store.insert(written, ROW)).toBe(true)
		expect(await store.insert(duplicate, ROW)).toBe(false)

		const [statement] = written.statements
		expect(statement.sql).toBe(
			'insert into audit_event (audit_event_id, organization_id, workspace_id, actor_kind, actor_user_id, session_id, client, ip_address, user_agent, correlation_id, action, subject, changes, fact_reference, occurred_at, is_test) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::timestamptz, $16) on conflict do nothing returning fact_reference',
		)
		expect(statement.params).toContain(
			JSON.stringify({
				membership_id: 'mbr_1',
			}),
		)
		expect(statement.params).toContain('2026-09-24T16:02:08.000Z')
	})

	it('has no statement that changes or removes a row', () => {
		const methods = Object.getOwnPropertyNames(AuditStore.prototype)

		expect(methods.sort()).toEqual([
			'_scopeColumn',
			'constructor',
			'get',
			'insert',
			'insertMany',
			'list',
		])
	})

	it('writes every row of a fact in one statement, and answers the keys it wrote', async () => {
		const store = new AuditStore()
		const db = executor([
			{
				fact_reference: 'k2',
			},
		])
		const written = await store.insertMany(db, [
			{
				...ROW,
				fact_reference: 'k1',
			},
			{
				...ROW,
				fact_reference: 'k2',
			},
		])

		expect(written).toEqual(
			new Set([
				'k2',
			]),
		)
		expect(db.statements).toHaveLength(1)
		expect(db.statements[0].sql).toContain(
			'values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::timestamptz, $16), ($17,',
		)
		expect(await store.insertMany(db, [])).toEqual(new Set())
		expect(db.statements).toHaveLength(1)
	})

	it('writes, reads and filters the project’s scope columns and its correlation column', async () => {
		const store = new AuditStore(
			auditColumnsOf({
				correlationColumn: 'correlation_code',
				scopeColumns: [
					'partner_location_id',
				],
			}),
		)
		const db = executor([
			{
				...ROW,
				correlation_id: 'req-1',
				created_at: '2026-09-24T16:02:09.000Z',
				partner_location_id: 'plc_1',
			},
		])

		await store.insertMany(db, [
			{
				...ROW,
				scope: {
					partner_location_id: 'plc_1',
				},
			},
		])
		const [read] = await store.list(
			db,
			{
				correlation_id: 'req-1',
				scope: {
					partner_location_id: 'plc_1',
				},
			},
			2,
		)

		expect(db.statements[0].sql).toContain(
			'(audit_event_id, organization_id, workspace_id, partner_location_id, actor_kind, actor_user_id, session_id, client, ip_address, user_agent, correlation_code, action,',
		)
		expect(db.statements[0].params.slice(0, 4)).toEqual([
			'aud_1',
			'org_1',
			null,
			'plc_1',
		])
		expect(db.statements[1].sql).toBe(
			'select audit_event_id, organization_id, workspace_id, partner_location_id, actor_kind, actor_user_id, session_id, client, ip_address, user_agent, correlation_code as correlation_id, action, subject, changes, fact_reference, occurred_at, created_at from audit_event where correlation_code = $1 and partner_location_id = $2 and is_test = false order by occurred_at desc, audit_event_id desc limit $3',
		)
		expect(read.scope).toEqual({
			partner_location_id: 'plc_1',
		})
		expect(read.correlation_id).toBe('req-1')
		await expect(
			store.list(
				db,
				{
					scope: {
						'1=1; drop table x': 'v',
					},
				},
				2,
			),
		).rejects.toThrow('is no scope column of audit_event')
	})

	it('lists newest first, every filter a bound parameter, the cursor a row comparison', async () => {
		const store = new AuditStore()
		const db = executor()

		await store.list(
			db,
			{
				actions: [
					'member_role_changed',
					'member_suspended',
				],
				actor_user_id: 'usr_1',
				after: {
					audit_event_id: 'aud_9',
					occurred_at: new Date('2026-09-24T00:00:00.000Z'),
				},
				correlation_id: 'req-1',
				from: new Date('2026-09-01T00:00:00.000Z'),
				organization: {
					value: 'org_1',
				},
				to: new Date('2026-09-30T00:00:00.000Z'),
				workspace: {
					id: 'wks_1',
					includeOrganizationWide: true,
				},
			},
			11,
		)

		const [{ params, sql }] = db.statements
		expect(sql).toMatch(
			/where organization_id = \$1 and \(workspace_id = \$2 or workspace_id is null\) and actor_user_id = \$3 and action in \(\$4, \$5\) and occurred_at >= \$6::timestamptz and occurred_at <= \$7::timestamptz and correlation_id = \$8 and \(occurred_at, audit_event_id\) < \(\$9::timestamptz, \$10\) and is_test = false order by occurred_at desc, audit_event_id desc limit \$11$/,
		)
		expect(params).toEqual([
			'org_1',
			'wks_1',
			'usr_1',
			'member_role_changed',
			'member_suspended',
			'2026-09-01T00:00:00.000Z',
			'2026-09-30T00:00:00.000Z',
			'req-1',
			'2026-09-24T00:00:00.000Z',
			'aud_9',
			11,
		])
	})

	it('reads the account-level rows, one workspace alone, and no filter at all', async () => {
		const store = new AuditStore()
		const db = executor()

		await store.list(
			db,
			{
				organization: {
					value: null,
				},
				workspace: {
					id: 'wks_1',
					includeOrganizationWide: false,
				},
			},
			5,
		)
		await store.list(db, {}, 5)

		expect(db.statements[0].sql).toContain(
			'where organization_id is null and workspace_id = $1',
		)
		expect(db.statements[1].sql).toContain(
			'from audit_event where is_test = false order by',
		)
	})

	it('answers a test its own rows too, and nobody else one of them', async () => {
		const store = new AuditStore()
		const db = executor()

		await store.get(db, 'aud_1')
		registerTestContextReader(() => true)

		try {
			await store.list(db, {}, 5)
			await store.get(db, 'aud_1')
		} finally {
			registerTestContextReader(undefined)
		}

		expect(
			db.statements.map(({ sql }) => sql.includes('is_test = false')),
		).toEqual([
			true,
			false,
			false,
		])
	})

	it('gets one row by id, or nothing', async () => {
		const store = new AuditStore()

		expect(await store.get(executor(), 'aud_1')).toBeUndefined()
		expect(
			await store.get(
				executor([
					{
						...ROW,
						changes: '{"role_id":{"before":"a","after":"b"}}',
						created_at: '2026-09-24T16:02:09.000Z',
						occurred_at: '2026-09-24T16:02:08.000Z',
					},
				]),
				'aud_1',
			),
		).toMatchObject({
			audit_event_id: 'aud_1',
			changes: {
				role_id: {
					after: 'b',
					before: 'a',
				},
			},
			created_at: new Date('2026-09-24T16:02:09.000Z'),
			occurred_at: new Date('2026-09-24T16:02:08.000Z'),
		})
	})

	it('reads nulls as null and a missing json as empty', () => {
		expect(
			auditEventOf({
				action: 'a_created',
				actor_kind: 'system',
				audit_event_id: 'aud_2',
				created_at: new Date(0),
				fact_reference: 'k',
				occurred_at: new Date(0),
			}),
		).toEqual({
			action: 'a_created',
			actor_kind: 'system',
			actor_user_id: null,
			audit_event_id: 'aud_2',
			changes: {},
			client: null,
			correlation_id: null,
			created_at: new Date(0),
			fact_reference: 'k',
			ip_address: null,
			occurred_at: new Date(0),
			organization_id: null,
			scope: {},
			session_id: null,
			subject: {},
			user_agent: null,
			workspace_id: null,
		})
	})
})
