import { type DynamicModule, Module } from '@nestjs/common'

import { auditColumnsOf } from '@/audit.columns.js'
import { AUDIT_CATALOGUE, AUDIT_TRAIL_OPTIONS } from '@/audit.constants.js'
import { AuditTrailService } from '@/audit.service.js'
import type {
	AuditTrailModuleOptions,
	AuditTrailOptions,
} from '@/audit.types.js'

/**
 * The audit trail of an app: `AuditTrailService` over the project's
 * `audit_event`, recording `catalogue`. Global, like the database it reads.
 *
 * The workers app registers it for the trail's handler
 * (`AuditTrailHandler`); the API registers it for the history
 * (`list`, `get`). It needs `DatabaseModule` on PostgreSQL with
 * `auditTables(schema)` in the schema, and refuses to boot without them.
 *
 * A project whose `audit_event` has more scope columns, or names its
 * correlation column otherwise, passes the same `scopeColumns` and
 * `correlationColumn` it gave `auditTables`; `onMissingReference` says what a
 * write refused by a foreign key does.
 *
 * @example
 * ```ts
 * @Module({
 *   imports: [
 *     DatabaseModule.register({ … }),
 *     AuditTrailModule.register({ catalogue: auditCatalogue }),
 *   ],
 * })
 * export class AppModule {}
 * ```
 */
@Module({})
export class AuditTrailModule {
	static register(options: AuditTrailModuleOptions): DynamicModule {
		if (!options?.catalogue) {
			throw new Error(
				'[AuditTrailModule] register({ catalogue }) needs the catalogue from defineAuditCatalogue',
			)
		}

		const columns = auditColumnsOf(options)
		const trail: AuditTrailOptions = {
			correlationColumn: columns.correlation,
			onMissingReference: options.onMissingReference ?? 'throw',
			scopeColumns: columns.scope,
			...(options.discardConstraints !== undefined && {
				discardConstraints: [
					...options.discardConstraints,
				],
			}),
		}

		if (
			![
				'discard',
				'throw',
			].includes(trail.onMissingReference as string)
		) {
			throw new Error(
				"[AuditTrailModule] onMissingReference is 'throw' or 'discard'",
			)
		}

		return {
			exports: [
				AuditTrailService,
				AUDIT_CATALOGUE,
			],
			global: true,
			module: AuditTrailModule,
			providers: [
				{
					provide: AUDIT_CATALOGUE,
					useValue: options.catalogue,
				},
				{
					provide: AUDIT_TRAIL_OPTIONS,
					useValue: trail,
				},
				AuditTrailService,
			],
		}
	}
}
