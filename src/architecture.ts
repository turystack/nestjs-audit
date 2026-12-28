/**
 * What `defineAuditAction` and `defineAuditCatalogue` declare, as plain
 * data — the `audit` section of the project's architecture document. Every
 * action a module of the app imports at boot is recorded on `globalThis` (a
 * second copy of this package records into the same registry); an action
 * nothing imports is not there. Names only: never a fact, a row or a value.
 */

/** What the collector hands each library: the app it imported and the root. */
export type ArchitectureContext = {
	appDir?: string
	root?: string
}

/** One entry of a section: plain data, identified by `id`. */
export type ArchitectureItem = {
	id: string
} & Record<string, unknown>

/** One section of the architecture document, as a library describes it. */
export type ArchitectureSection = {
	items: ArchitectureItem[]
	meta?: Record<string, unknown>
	section: string
	source: string
	version: 1
}

/** An action of the `audit` section. */
export type AuditArchitectureItem = {
	/** Whether a `defineAuditCatalogue` of this process holds it. */
	catalogued: boolean
	/** The fields whose before/after the action records. */
	changes: string[]
	/** The events it is recorded from, by name. */
	from: string[]
	/** The action's name: `member_role_changed`. */
	id: string
	/** The ids it is about — the keys of its `subject` schema. */
	subject: string[]
}

/** The `audit` section's `meta`. */
export type AuditArchitectureMeta = {
	/** The actions the catalogue holds, in declaration order. */
	catalogue: string[]
}

const REGISTRY = Symbol.for('@turystack/nestjs-audit:architecture')

type AuditArchitectureRegistry = {
	actions: Map<string, Omit<AuditArchitectureItem, 'catalogued'>>
	catalogue: string[]
}

function registry(): AuditArchitectureRegistry {
	const scope = globalThis as Record<
		symbol,
		AuditArchitectureRegistry | undefined
	>
	scope[REGISTRY] ??= {
		actions: new Map(),
		catalogue: [],
	}
	return scope[REGISTRY]
}

/** Records an action; the same name again overwrites. Never throws. */
export function recordAuditAction(action: {
	action: string
	changes: readonly string[]
	from: readonly {
		name: string
	}[]
	subject: readonly string[]
}): void {
	try {
		registry().actions.set(action.action, {
			changes: [
				...action.changes,
			],
			from: action.from.map((event) => event.name),
			id: action.action,
			subject: [
				...action.subject,
			],
		})
	} catch {
		// A description only.
	}
}

/** Records a catalogue's action names, each once. Never throws. */
export function recordAuditCatalogue(names: readonly string[]): void {
	try {
		const { catalogue } = registry()
		for (const name of names) {
			if (!catalogue.includes(name)) {
				catalogue.push(name)
			}
		}
	} catch {
		// A description only.
	}
}

/**
 * The `audit` section: every action declared in this process, by name, and
 * whether the catalogue holds it. No action, no section.
 */
export function describeAuditArchitecture(
	_context: ArchitectureContext = {},
): ArchitectureSection[] {
	const { actions, catalogue } = registry()
	const items: AuditArchitectureItem[] = [
		...actions.values(),
	]
		.map((action) => ({
			catalogued: catalogue.includes(action.id),
			changes: [
				...action.changes,
			],
			from: [
				...action.from,
			],
			id: action.id,
			subject: [
				...action.subject,
			],
		}))
		.sort((a, b) => a.id.localeCompare(b.id))
	if (items.length === 0) {
		return []
	}
	const meta: AuditArchitectureMeta = {
		catalogue: [
			...catalogue,
		],
	}
	return [
		{
			items,
			meta,
			section: 'audit',
			source: '@turystack/nestjs-audit',
			version: 1,
		},
	]
}

/** This package's sections of the architecture document. */
export function describeArchitecture(
	context: ArchitectureContext = {},
): ArchitectureSection[] {
	return describeAuditArchitecture(context)
}

/** Empties the registry — for tests. */
export function clearAuditArchitecture(): void {
	const scope = registry()
	scope.actions.clear()
	scope.catalogue.length = 0
}
