import {
	type ActorContext,
	actorOfContext,
	type EnvelopeActor,
} from '@turystack/nestjs-events'

/**
 * Who acted, as a row of the trail records it: the actor block every event
 * carries (`@turystack/nestjs-events`), plus the correlation id of the
 * operation.
 */
export type AuditActor = EnvelopeActor & {
	/** The operation's correlation id; `null` outside one. */
	correlation_id: string | null
}

/**
 * What the reader hands back: the operation's context as
 * `@turystack/nestjs-context` keeps it. Structural, so this package never
 * imports that one.
 */
export type AuditContext = ActorContext & {
	correlationId?: string
}

/** Reads the context of the operation in flight. */
export type AuditContextReader = () => AuditContext | undefined

const READER = Symbol.for('@turystack/nestjs-audit:context-reader')

/**
 * The reader lives on `globalThis` under a `Symbol.for` key, not in module
 * scope: two copies of this package in one process (a bundler, a linked
 * checkout) still share the one `@turystack/nestjs-context` registered.
 */
const scope = globalThis as Record<symbol, AuditContextReader | undefined>

/**
 * Registers the source of the operation's context.
 *
 * Inverted like `registerAuditActor` of `@turystack/nestjs-database`: this
 * package knows nothing about `@turystack/nestjs-context`, and the context
 * package pushes the reader in at boot (its `LogContextBridge`). A direct
 * dependency would be a cycle, and an optional peer would have to be
 * imported asynchronously — which {@link auditActor}, synchronous, cannot
 * await. Pass `undefined` to remove it.
 */
export function registerAuditContext(
	reader: AuditContextReader | undefined,
): void {
	scope[READER] = reader
}

/**
 * The actor block of the operation in flight, read off its authenticated
 * context — never from anything the request sent:
 *
 * - a signed-in person → `user` (or `operator`, on an operator audience)
 *   with `actor_user_id`, `session_id`, `client`, `ip_address`, `user_agent`;
 * - a webhook that declared its provider ({@link declareProvider}) →
 *   `provider`, every person's field `null`;
 * - anything else — a consumer, a scheduler, a script, no
 *   `@turystack/nestjs-context` → `system`, every person's field `null`.
 *
 * `correlation_id` is the operation's in every case: a write a consumer or a
 * job derived from a person's action has no actor of its own, and ties back
 * to that action by it. The mapping is `actorOfContext` of
 * `@turystack/nestjs-events` — the very one the publisher puts in every
 * event's envelope, so the two never disagree.
 */
export function auditActor(): AuditActor {
	const context = scope[READER]?.()
	const correlationId = context?.correlationId

	return {
		...actorOfContext(context),
		correlation_id:
			typeof correlationId === 'string' && correlationId !== ''
				? correlationId
				: null,
	}
}

/**
 * Declares that an outside provider drives the operation in flight — call it
 * first thing in a webhook (`declareProvider('stripe')`): every event the
 * operation publishes then carries `actor_kind: 'provider'`, and the trail
 * records the action as the provider's. Writes the context's `provider`
 * (`@turystack/nestjs-context`); `false` outside an operation (no scope in
 * flight). Throws when no context reader is registered — the context
 * package is not installed or its module is not registered — rather than
 * let a webhook's actions read as the system's.
 */
export function declareProvider(provider: string): boolean {
	const name = provider.trim()

	if (name === '') {
		throw new Error('[audit] declareProvider needs the provider’s name')
	}

	const reader = scope[READER]

	if (!reader) {
		// A webhook that believes it declared its provider, while the context
		// package never registered: its actions would be recorded as the
		// system's in silence.
		throw new Error(
			'[audit] declareProvider found no context: register ContextModule of @turystack/nestjs-context (it registers its reader into this package at boot)',
		)
	}

	const context = reader()

	if (!context) {
		return false
	}

	context.provider = name

	return true
}
