import {
	createSchemaBuilder,
	materializeSchema,
} from '@turystack/nestjs-database/postgresql'
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { auditTables } from '@/audit.table.js'

const tables = materializeSchema(
	auditTables(createSchemaBuilder()) as never,
) as unknown as Record<string, PgTable>

const config = getTableConfig(tables.audit_event)
const dialect = new PgDialect()

describe('auditTables', () => {
	it('declares audit_event with the columns of the model, is_test added by the builder', () => {
		expect(config.name).toBe('audit_event')
		expect(
			Object.fromEntries(
				config.columns.map((column) => [
					column.name,
					`${column.getSQLType()}${column.notNull ? ' not null' : ''}`,
				]),
			),
		).toEqual({
			action: 'text not null',
			actor_kind: 'text not null',
			actor_user_id: 'text',
			audit_event_id: 'text COLLATE "C" not null',
			changes: 'jsonb not null',
			client: 'text',
			correlation_id: 'text',
			created_at: 'timestamp with time zone not null',
			fact_reference: 'text not null',
			ip_address: 'text',
			is_test: 'boolean not null',
			occurred_at: 'timestamp with time zone not null',
			organization_id: 'text',
			session_id: 'text',
			subject: 'jsonb not null',
			user_agent: 'text',
			workspace_id: 'text',
		})
	})

	it('keys a fact once, and indexes the history by organization, actor and correlation', () => {
		expect(
			config.indexes.map((index) => [
				index.config.name,
				index.config.unique,
				index.config.columns.map(
					(column) =>
						`${
							(
								column as {
									name: string
								}
							).name
						}${
							(
								column as {
									indexConfig?: {
										order?: string
									}
								}
							).indexConfig?.order === 'desc'
								? ' desc'
								: ''
						}`,
				),
			]),
		).toEqual([
			[
				'audit_event_fact_reference_key',
				true,
				[
					'fact_reference',
				],
			],
			[
				'audit_event_organization_id_occurred_at_index',
				false,
				[
					'organization_id',
					'occurred_at desc',
					'audit_event_id desc',
				],
			],
			[
				'audit_event_actor_user_id_occurred_at_index',
				false,
				[
					'actor_user_id',
					'occurred_at desc',
				],
			],
			[
				'audit_event_correlation_id_index',
				false,
				[
					'correlation_id',
				],
			],
		])
	})

	it('holds the actor block consistent with the checks of the model', () => {
		expect(
			Object.fromEntries(
				config.checks.map((check) => [
					check.name,
					dialect.sqlToQuery(check.value).sql.replaceAll('"audit_event".', ''),
				]),
			),
		).toEqual({
			audit_event_actor_check:
				'("actor_user_id" is not null) = ("actor_kind" in (\'user\', \'operator\'))',
			audit_event_actor_kind_check:
				"\"actor_kind\" in ('user', 'operator', 'system', 'provider')",
			audit_event_origin_check:
				'"actor_kind" in (\'user\', \'operator\') or num_nonnulls("ip_address", "user_agent") = 0',
			audit_event_session_check:
				'"session_id" is null or "actor_user_id" is not null',
			audit_event_workspace_check:
				'"workspace_id" is null or "organization_id" is not null',
		})
	})
})
