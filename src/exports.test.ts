import { describe, expect, it } from 'vitest'

describe('the package barrel', () => {
	it('exposes the catalogue, the actor, the table, the trail and its errors — no store', async () => {
		const barrel = (await import('@/index.js')) as Record<string, unknown>

		expect(Object.keys(barrel).sort()).toEqual([
			'AUDIT_CATALOGUE',
			'AUDIT_CORRELATION_COLUMN',
			'AUDIT_EVENT_ID_PREFIX',
			'AUDIT_EVENT_TABLE',
			'AUDIT_LIST_DEFAULT_LIMIT',
			'AUDIT_LIST_MAX_LIMIT',
			'AUDIT_TRAIL_HANDLER_OPTIONS',
			'AUDIT_TRAIL_OPTIONS',
			'AuditActionInvalidError',
			'AuditCursorInvalidError',
			'AuditEventNotFoundError',
			'AuditFactInvalidError',
			'AuditPeriodInvalidError',
			'AuditScopeRequiredError',
			'AuditTrailHandler',
			'AuditTrailModule',
			'AuditTrailService',
			'IRREGULAR_PAST_PARTICIPLES',
			'PHRASAL_PARTICLES',
			'REACHED_STATES',
			'auditActor',
			'auditColumnsOf',
			'auditTables',
			'declareProvider',
			'defineAuditAction',
			'defineAuditCatalogue',
			'registerAuditContext',
		])
	})
})
