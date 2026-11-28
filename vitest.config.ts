/// <reference types="vitest/config" />
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // node for pure logic, happy-dom is opted in per file via
    // `// @vitest-environment happy-dom`
    environment: 'node',
    include: ['packages/**/*.test.ts', 'packages/**/*.test.tsx'],
    globals: false,
    testTimeout: 15000,
  },
});
