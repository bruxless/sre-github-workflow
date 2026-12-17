import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    root: fileURLToPath(new URL('../', import.meta.url)),
    resolve: { alias: { '@vitest/coverage-v8': fileURLToPath(new URL(import.meta.resolve('@vitest/coverage-v8'))) } },
    test: {
        include: ['test/unit/**/*.test.js'],
        coverage: {
            provider: 'v8',
            include: ['ci/src/**/*.js'],
            reporter: ['text', 'lcov', 'json-summary'],
            reportsDirectory: 'target/quality/coverage/js'
        }
    }
});
