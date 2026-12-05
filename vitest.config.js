import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.js', 'tests/db/**/*.test.js'],
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
