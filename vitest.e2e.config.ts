import path from 'node:path'

import { defineConfig } from 'vitest/config'

/**
 * End-to-end tests: no mocks, a real Postgres at `TEST_DATABASE_URL`
 * (default `postgres://turystack:turystack@localhost:5442/turystack_test`,
 * this package's `docker-compose.yml` — the same server and port
 * `@turystack/nestjs-database` uses). Kept in its own config so the unit run
 * neither needs it nor pays for it.
 */
export default defineConfig({
	cacheDir: path.resolve(__dirname, 'node_modules/.vite'),
	resolve: {
		alias: {
			'@': path.resolve(__dirname, 'src'),
			// `@turystack/nestjs-context`'s bridge imports this package lazily to
			// register its reader: in this repository that is the source itself.
			'@turystack/nestjs-audit': path.resolve(__dirname, 'src/index.ts'),
		},
		dedupe: [
			'@nestjs/common',
			'@nestjs/core',
			'drizzle-orm',
			'zod',
		],
	},
	test: {
		fileParallelism: false,
		include: ['**/*.e2e.test.ts'],
		root: './src',
		server: {
			deps: {
				inline: [/@turystack\/nestjs-(database|events|logger|context)/],
			},
		},
		setupFiles: ['../vitest.setup.ts'],
		testTimeout: 30_000,
	},
})
