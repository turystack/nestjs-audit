import { Inject, Injectable } from '@nestjs/common'
import type {
	AllEventsHandlerOptions,
	DeliveredEvent,
} from '@turystack/nestjs-events/workers'

import { AuditTrailService } from '@/audit.service.js'

/**
 * The `@Handler` options of the trail's worker: every event of the project
 * (`allEvents`), and no delivery deduplication — the write is idempotent by
 * itself (`ON CONFLICT (fact_reference) DO NOTHING`), so a redelivery is
 * already harmless and needs no idempotency store.
 */
export const AUDIT_TRAIL_HANDLER_OPTIONS: AllEventsHandlerOptions = {
	allEvents: true,
	deduplication: {
		disabled:
			'the trail writes once per <action>:<fact id> — ON CONFLICT (fact_reference) DO NOTHING',
	},
}

type AuditTrail = AuditTrailService

/**
 * The trail's worker body. The lib ships it undecorated: a `@Handler` here
 * would register a lambda in every process that imports the lib. The
 * workers app declares it in one line, in its audit domain's folder:
 *
 * ```ts
 * // apps/workers/src/domains/audit/record-audit-event.handler.ts
 * // <stage>-<project>-adt-record-audit-event-fn
 * @Handler('eventbridge-sqs', AUDIT_TRAIL_HANDLER_OPTIONS, { queue: { maxReceive: 5 } })
 * export class RecordAuditEventHandler extends AuditTrailHandler {}
 * ```
 *
 * One EventBridge rule takes every event the project publishes into the
 * handler's own queue. `execute` writes the catalogue's and skips the rest;
 * a write that fails throws, so SQS returns the record to the queue and,
 * after `maxReceive` deliveries, parks it in the DLQ. The action it records
 * was committed long before: nothing here can undo it.
 */
@Injectable()
export abstract class AuditTrailHandler {
	constructor(
		@Inject(AuditTrailService)
		protected readonly auditTrailService: AuditTrail,
	) {}

	async execute(event: DeliveredEvent): Promise<void> {
		await this.auditTrailService.record(event)
	}
}
