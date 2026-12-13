import { defineConfig } from 'vitest/config';
import path from 'path';

// Kit standards scans run in node and share one module graph; component tests run in jsdom.
const STANDARDS_SCANS = 'src/__tests__/standards/**/*.test.ts';
// tools/ holds node:test suites for the sync tool; run them with `node --test tools/`.
const TOOL_SUITES = 'tools/**';
const NODE_SUITES = ['src/__tests__/core/**/*.test.ts', 'functions/__tests__/**/*.test.ts'];

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    fileParallelism: false,
    teardownTimeout: 1000,
    testTimeout: 20000,
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.spec.ts'],
    setupFiles: [path.resolve(import.meta.dirname, 'vitest.setup.ts')],
    projects: [
      {
        extends: true,
        test: { name: 'unit', exclude: ['**/node_modules/**', '**/dist/**', '**/*.spec.ts', TOOL_SUITES, STANDARDS_SCANS, ...NODE_SUITES] },
      },
      {
        extends: true,
        test: { name: 'node', include: NODE_SUITES, environment: 'node' },
      },
      {
        extends: true,
        test: { name: 'standards', include: [STANDARDS_SCANS], environment: 'node', isolate: false },
      },
    ],
  },
});
