import type {
	EnvelopeActor,
	EventContract,
	EventPayload,
} from '@turystack/nestjs-events'
import { z } from 'zod'

import { recordAuditAction, recordAuditCatalogue } from '@/architecture.js'

/** One field that changed: its value before and after the action. */
export type AuditChange = {
	before: unknown
	after: unknown
}

/**
 * What an action's `map` returns for one fact: the row's scope, what it is
 * about and what changed. `null` when this fact is no occurrence of the
 * action (an update that changed none of the action's fields).
 */
export type AuditEntry<
	S extends z.ZodType = z.ZodType,
	C extends string = string,
> = {
	/**
	 * The organization whose data changed, whoever acted; `null` only for a
	 * person's own account. Required, never left out: a row's scope is
	 * stated, not defaulted.
	 */
	organization_id: string | null
	/** Narrows the organization to one workspace; set only with an organization. */
	workspace_id?: string | null
	/**
	 * The project's extra scope columns (`scopeColumns`), each by name; set
	 * only with an organization. A column left out is `null`.
	 */
	scope?: Record<string, string | null>
	/** The ids the action is about, by the action's `subject` schema. */
	subject: z.input<S>
	/** `{ field: { before, after } }` of the declared fields that changed. */
	changes?: Partial<Record<C, AuditChange>>
	/**
	 * When the action happened, by the producer's clock — the fact's own
	 * instant (`updated_at`) when it has one. Defaults to when the producer
	 * published.
	 */
	occurred_at?: Date | string
}

/** What `map` is handed beside the fact. */
export type AuditFactMeta<N extends string = string> = {
	/** The event's name — which of `from` this fact is. */
	name: N
	/**
	 * Who the row records as acting: the envelope's block (`system` when
	 * it carried none), or the action's `actor` when it declares one.
	 */
	actor: EnvelopeActor
}

/** The declaration {@link defineAuditAction} takes. */
export type AuditActionDefinition<
	A extends string,
	S extends z.ZodType,
	C extends string,
	E extends EventContract,
> = {
	/** `<subject>_<past participle>`, snake_case: `member_role_changed`. */
	action: A
	/** The schema of `subject`: the ids (and naming values) the action is about. */
	subject: S
	/** The fields whose before/after the action records; none when absent. */
	changes?: readonly C[]
	/** The fact(s) — `defineEvent` contracts — the action is recorded from. */
	from: E | readonly E[]
	/**
	 * Who acted, when the fact names them better than the envelope: a
	 * sign-up or a sign-in publishes before any session carried the person.
	 * Handed the envelope's block as `meta.actor`; returns the row's block,
	 * which must be consistent as the envelope's is (a person exactly on
	 * `user` and `operator`, a person's fields only with one). Pure, like
	 * `map`. The envelope's block when absent.
	 */
	actor?: (
		fact: EventPayload<E>,
		meta: AuditFactMeta<E['name']>,
	) => EnvelopeActor
	/**
	 * Builds the row from one fact, already parsed by its event's schema.
	 * Pure: no lookup, no clock — the fact holds what the row needs.
	 */
	map: (
		fact: EventPayload<E>,
		meta: AuditFactMeta<E['name']>,
	) => AuditEntry<S, C> | null
}

/** One action of the catalogue, as {@link defineAuditAction} returns it. */
export type AuditAction<
	A extends string = string,
	S extends z.ZodType = z.ZodType,
	C extends string = string,
	E extends EventContract = EventContract,
> = Readonly<{
	action: A
	subject: S
	changes: readonly C[]
	from: readonly E[]
	actor?(fact: EventPayload<E>, meta: AuditFactMeta<E['name']>): EnvelopeActor
	/*
	 * Method syntax on purpose: a method's parameters are bivariant, so an
	 * action typed by its own facts is still an `AuditAction` of the
	 * catalogue, whose facts are any event's.
	 */
	map(
		fact: EventPayload<E>,
		meta: AuditFactMeta<E['name']>,
	): AuditEntry<S, C> | null
}>

/**
 * An action name: snake_case, at least `<subject>_<verb>`, the verb a past
 * participle.
 */
const ACTION_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/

/** A field name of `changes`: snake_case. */
const FIELD_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/

/**
 * Past participles that do not end in `-ed`, as an action's last word may
 * spell them. A regular verb ends in `-ed` (`changed`, `created`).
 */
export const IRREGULAR_PAST_PARTICIPLES: ReadonlySet<string> = new Set([
	'begun',
	'bought',
	'broken',
	'brought',
	'built',
	'chosen',
	'cut',
	'done',
	'drawn',
	'forgotten',
	'given',
	'held',
	'hidden',
	'kept',
	'known',
	'left',
	'lost',
	'made',
	'met',
	'paid',
	'put',
	'read',
	'reset',
	'run',
	'sent',
	'set',
	'shown',
	'sold',
	'spent',
	'split',
	'taken',
	'told',
	'undone',
	'unset',
	'withdrawn',
	'won',
	'written',
])

/** Words that end in `-ed` and are no past participle. */
const NOT_PAST_PARTICIPLES: ReadonlySet<string> = new Set([
	'bed',
	'bleed',
	'breed',
	'embed',
	'feed',
	'need',
	'proceed',
	'red',
	'seed',
	'shed',
	'speed',
	'succeed',
	'weed',
])

/**
 * The particles of a phrasal verb, which follow the participle at the end of
 * an action name: `order_picked_up`, `session_checked_in`.
 */
export const PHRASAL_PARTICLES: ReadonlySet<string> = new Set([
	'away',
	'back',
	'down',
	'in',
	'off',
	'out',
	'over',
	'up',
])

// The verb of an action name: its last word, or the one before a phrasal particle.
function verbOf(action: string): string {
	const words = action.split('_')
	const last = words[words.length - 1] ?? ''
	const isPhrasal = words.length > 2 && PHRASAL_PARTICLES.has(last)

	return isPhrasal ? (words[words.length - 2] ?? '') : last
}

/**
 * Adjectives that name a state the subject reached, read as what happened:
 * `sea_session_ready`.
 */
export const REACHED_STATES: ReadonlySet<string> = new Set([
	'ready',
])

// The prefixes an irregular participle keeps its form under: redone, unread.
const PARTICIPLE_PREFIXES = [
	're',
	'un',
] as const

function isIrregularPastParticiple(word: string): boolean {
	return (
		IRREGULAR_PAST_PARTICIPLES.has(word) ||
		PARTICIPLE_PREFIXES.some(
			(prefix) =>
				word.startsWith(prefix) &&
				IRREGULAR_PAST_PARTICIPLES.has(word.slice(prefix.length)),
		)
	)
}

function isPastParticiple(word: string): boolean {
	if (NOT_PAST_PARTICIPLES.has(word)) {
		return false
	}

	return (
		(word.length > 2 && word.endsWith('ed')) ||
		isIrregularPastParticiple(word) ||
		REACHED_STATES.has(word)
	)
}

function refuse(action: string, why: string): never {
	throw new Error(`[defineAuditAction] ${action || '(no action)'}: ${why}`)
}

/** The keys of a zod object schema; `undefined` for any other schema. */
function shapeKeys(schema: unknown): string[] | undefined {
	const shape = (
		schema as
			| {
					shape?: unknown
			  }
			| undefined
	)?.shape

	if (!shape || typeof shape !== 'object') {
		return undefined
	}

	return Object.keys(shape)
}

function isContract(value: unknown): value is EventContract {
	const candidate = value as Partial<EventContract> | undefined

	return (
		typeof candidate?.name === 'string' &&
		candidate.name.length > 0 &&
		typeof (
			candidate.schema as
				| {
						safeParse?: unknown
				  }
				| undefined
		)?.safeParse === 'function'
	)
}

/**
 * Declares one action of the audit catalogue: its name, what it is about,
 * which fields it records the change of, the fact(s) it is recorded from,
 * and how a fact becomes its row. The catalogue is a closed set in code
 * ({@link defineAuditCatalogue}); the worker validates every row against its
 * action before writing it.
 *
 * Checked here, so a wrong declaration fails the boot instead of a write:
 * the name is `<subject>_<past participle>` in snake_case, a phrasal verb
 * ending in its particle (`order_picked_up`), `subject` is a
 * zod object, `changes` are snake_case and distinct, `from` holds at least
 * one `defineEvent` contract, each name once, and an object-shaped event
 * declares `identifier` (`EVT-7`) — the row's idempotency key is
 * `<action>:<identifier>`.
 *
 * @example
 * ```ts
 * export const memberRoleChanged = defineAuditAction({
 *   action: 'member_role_changed',
 *   subject: z.object({ membership_id: z.string(), user_id: z.string() }),
 *   changes: ['role_id', 'role_name'],
 *   from: MembershipRoleChanged,
 *   map: (fact) => ({
 *     organization_id: fact.organization_id,
 *     subject: { membership_id: fact.membership_id, user_id: fact.user_id },
 *     changes: {
 *       role_id: { before: fact.previous.role_id, after: fact.role_id },
 *       role_name: { before: fact.previous.role_name, after: fact.role_name },
 *     },
 *     occurred_at: fact.updated_at,
 *   }),
 * })
 * ```
 */
export function defineAuditAction<
	const A extends string,
	S extends z.ZodType,
	const C extends string = never,
	const E extends EventContract = EventContract,
>(definition: AuditActionDefinition<A, S, C, E>): AuditAction<A, S, C, E> {
	const { action } = definition

	if (typeof action !== 'string' || !ACTION_NAME.test(action)) {
		refuse(
			String(action ?? ''),
			'the action is <subject>_<past participle> in snake_case — member_role_changed',
		)
	}

	const verb = verbOf(action)

	if (!isPastParticiple(verb)) {
		refuse(
			action,
			`"${verb}" is no past participle — an action names what happened: <subject>_<past participle> (member_role_changed, invoice_voided, payment_refunded)`,
		)
	}

	const subjectKeys = shapeKeys(definition.subject)

	if (!subjectKeys || subjectKeys.length === 0) {
		refuse(
			action,
			'subject is a zod object naming at least one id — what the action is about',
		)
	}

	const changes = definition.changes ?? []
	const isList = Array.isArray(changes)

	if (!isList) {
		refuse(action, 'changes is a list of field names')
	}

	const seenFields = new Set<string>()

	for (const field of changes) {
		if (typeof field !== 'string' || !FIELD_NAME.test(field)) {
			refuse(action, `changes holds "${String(field)}" — a snake_case field`)
		}

		if (seenFields.has(field)) {
			refuse(action, `changes lists "${field}" twice`)
		}

		seenFields.add(field)
	}

	const from = (
		Array.isArray(definition.from)
			? definition.from
			: [
					definition.from,
				]
	) as readonly E[]

	if (from.length === 0) {
		refuse(action, 'from needs at least one event from defineEvent')
	}

	const seenEvents = new Set<string>()

	for (const event of from) {
		if (!isContract(event)) {
			refuse(
				action,
				'from holds something that is not an event from defineEvent',
			)
		}

		if (seenEvents.has(event.name)) {
			refuse(action, `from lists ${event.name} twice`)
		}

		seenEvents.add(event.name)

		const keys = shapeKeys(event.schema)

		if (keys && !keys.includes('identifier')) {
			refuse(
				action,
				`${event.name} declares no identifier — the row is written once per <action>:<identifier> (EVT-7)`,
			)
		}
	}

	if (typeof definition.map !== 'function') {
		refuse(action, 'map is a function from the fact to its row')
	}

	const isActor =
		definition.actor === undefined || typeof definition.actor === 'function'

	if (!isActor) {
		refuse(action, 'actor is a function from the fact to its actor block')
	}

	// The architecture document's `audit` section: names only.
	recordAuditAction({
		action,
		changes,
		from,
		subject: subjectKeys,
	})

	return Object.freeze({
		action,
		...(definition.actor && {
			actor: definition.actor,
		}),
		changes: Object.freeze([
			...changes,
		]),
		from: Object.freeze([
			...from,
		]),
		map: definition.map,
		subject: definition.subject,
	})
}

/** The closed set of actions the trail records. */
export type AuditCatalogue = Readonly<{
	/** Every action, in declaration order. */
	actions: readonly AuditAction[]
	/** Every action's name, in declaration order. */
	names: readonly string[]
	/** Every event some action is recorded from, each once, sorted. */
	events: readonly string[]
	/** The actions recorded from the event `name`; empty when none is. */
	actionsOf(name: string): readonly AuditAction[]
	/** Whether `action` is one of the catalogue. */
	has(action: string): boolean
	/**
	 * A zod enum of the action names — the history's `action` filter and
	 * the OpenAPI union over `action`.
	 */
	schema: z.ZodEnum<{
		[name: string]: string
	}>
}>

/**
 * The catalogue: every action the trail records, each name once. A fact no
 * action declares is recognised and skipped by the worker; an action a fact
 * feeds is written. Several actions may share a fact (a member update that
 * is `member_role_changed` or `member_suspended`) — each `map` returns
 * `null` for the facts that are not its own.
 *
 * Retired actions stay while rows name them: the history reads them by
 * name, and the filter refuses a name the catalogue no longer holds.
 */
export function defineAuditCatalogue(
	actions: readonly AuditAction[],
): AuditCatalogue {
	if (!Array.isArray(actions) || actions.length === 0) {
		throw new Error(
			'[defineAuditCatalogue] the catalogue needs at least one action from defineAuditAction',
		)
	}

	const byName = new Map<string, AuditAction>()
	const byEvent = new Map<string, AuditAction[]>()

	for (const action of actions) {
		if (!action || typeof action.action !== 'string' || !action.map) {
			throw new Error(
				'[defineAuditCatalogue] the catalogue holds something that is not an action from defineAuditAction',
			)
		}

		if (byName.has(action.action)) {
			throw new Error(
				`[defineAuditCatalogue] ${action.action} is declared twice — an action is one entry of a closed set`,
			)
		}

		byName.set(action.action, action)

		for (const event of action.from) {
			byEvent.set(event.name, [
				...(byEvent.get(event.name) ?? []),
				action,
			])
		}
	}

	const names = [
		...byName.keys(),
	]

	recordAuditCatalogue(names)

	return Object.freeze({
		actions: Object.freeze([
			...actions,
		]),
		actionsOf: (name: string) => byEvent.get(name) ?? [],
		events: Object.freeze(
			[
				...byEvent.keys(),
			].sort(),
		),
		has: (action: string) => byName.has(action),
		names: Object.freeze(names),
		schema: z.enum(
			names as [
				string,
				...string[],
			],
		) as unknown as AuditCatalogue['schema'],
	})
}
