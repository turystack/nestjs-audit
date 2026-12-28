import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { DatabaseService } from '@turystack/nestjs-database'
import { Handler } from '@turystack/nestjs-events/workers'
import { describe, expect, it, vi } from 'vitest'

import { AUDIT_CATALOGUE } from '@/audit.constants.js'
import { catalogue, PERSON, roleChange } from '@/audit.fixture.js'
import {
	AUDIT_TRAIL_HANDLER_OPTIONS,
	AuditTrailHandler,
} from '@/audit.handler.js'
import { AuditTrailModule } from '@/audit.module.js'
import { AuditTrailService } from '@/audit.service.js'

function fakeDatabase(table = true) {
	const execute = vi.fn(async () => ({
		rows: [
			{
				audit_event_id: 'aud_1',
			},
		],
	}))
	@Global()
	@Module({
		exports: [
			DatabaseService,
		],
		providers: [
			{
				provide: DatabaseService,
				useValue: new DatabaseService(
					{
						execute,
					},
					table
						? {
								audit_event: {},
							}
						: {},
				),
			},
		],
	})
	class FakeDatabaseModule {}
	return {
		execute,
		FakeDatabaseModule,
	}
}

@Handler('eventbridge-sqs', AUDIT_TRAIL_HANDLER_OPTIONS, {
	queue: {
		maxReceive: 5,
	},
})
class RecordAuditEventHandler extends AuditTrailHandler {}

describe('AuditTrailModule', () => {
	it('boots the trail over the project’s database, and the handler writes through it', async () => {
		const { execute, FakeDatabaseModule } = fakeDatabase()
		const app = await Test.createTestingModule({
			imports: [
				FakeDatabaseModule,
				AuditTrailModule.register({
					catalogue,
				}),
			],
			providers: [
				RecordAuditEventHandler,
			],
		}).compile()
		await app.init()

		expect(app.get(AUDIT_CATALOGUE)).toBe(catalogue)
		await app.get(RecordAuditEventHandler).execute({
			actor: PERSON,
			data: roleChange(),
			name: 'iam.membership_updated',
		})

		expect(execute).toHaveBeenCalledTimes(1)
		expect(app.get(AuditTrailService).catalogue).toBe(catalogue)
		await app.close()
	})

	it('refuses to boot when the schema has no audit_event', async () => {
		const { FakeDatabaseModule } = fakeDatabase(false)
		const app = await Test.createTestingModule({
			imports: [
				FakeDatabaseModule,
				AuditTrailModule.register({
					catalogue,
				}),
			],
		}).compile()

		await expect(app.init()).rejects.toThrow('spread auditTables(schema)')
	})

	it('refuses to register without a catalogue', () => {
		expect(() => AuditTrailModule.register({} as never)).toThrow(
			'needs the catalogue',
		)
	})

	it('hands the worker every event, deduplication off with its reason', () => {
		expect(AUDIT_TRAIL_HANDLER_OPTIONS).toEqual({
			allEvents: true,
			deduplication: {
				disabled: expect.stringContaining('ON CONFLICT (fact_reference)'),
			},
		})
	})
})
