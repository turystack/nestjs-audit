import path from 'node:path'

import { defineConfig } from 'vitest/config'

export default defineConfig({
	// Vitest's root is `src`, and Vite writes its cache to `<root>/node_modules`.
	// Left alone that puts a `node_modules` directory inside the source tree.
	cacheDir: path.resolve(__dirname, 'node_modules/.vite'),
	resolve: {
		alias: {
			'@': path.resolve(__dirname, 'src'),
		},
		// The sibling peers are linked from the checkout, each with its own
		// install: one app holds one Nest, one drizzle and one zod.
		dedupe: [
			'@nestjs/common',
			'@nestjs/core',
			'drizzle-orm',
			'zod',
		],
	},
	test: {
		// The e2e suite needs a Postgres and has its own config.
		exclude: ['**/*.e2e.test.ts', '**/node_modules/**'],
		coverage: {
			exclude: ['**/*.test.ts', '**/*.fixture.ts', '**/index.ts'],
			include: ['**/*.ts'],
			reportsDirectory: '../coverage',
			thresholds: {
				branches: 85,
				functions: 85,
				lines: 85,
				perFile: true,
				statements: 85,
			},
		},
		include: ['**/*.test.ts'],
		root: './src',
		server: {
			deps: {
				inline: [/@turystack\/nestjs-(database|events|logger|context)/],
			},
		},
		setupFiles: ['../vitest.setup.ts'],
	},
})
