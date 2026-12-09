/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    // The default `forks` pool times out waiting for workers on this machine;
    // threads start reliably and run the same suite.
    pool: 'threads',
    // Four cores, and a jsdom suite that is heavier since the screens started
    // loading over a query cache: more workers than this and they time out
    // waiting to start, which reads as a failing suite rather than a busy one.
    maxWorkers: 2,
    environment: 'jsdom',
    // Typing into a screen now re-renders it over a query cache, and jsdom plus
    // this laptop needs longer than the 5s default for a form test. Raised so a
    // slow machine reads as slow rather than as a failure.
    testTimeout: 20_000,
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.{test,spec}.{ts,tsx}', 'src/test/**', 'src/types/**', 'src/content/**'],
      // A ratchet, not a target. The global floor sits just under today's
      // numbers so coverage cannot regress; the logic layers are held much
      // higher because that is where behaviour lives. Presentational pages sit
      // below the global figure on purpose — Playwright walks those.
      thresholds: {
        statements: 30,
        branches: 40,
        functions: 22,
        lines: 30,
        'src/lib/**': { statements: 75, branches: 85, functions: 78, lines: 75 },
        'src/state/**': { statements: 65, branches: 55, functions: 40, lines: 65 },
        'src/data/**': { statements: 90, branches: 85, functions: 90, lines: 90 },
      },
    },
  },
});
