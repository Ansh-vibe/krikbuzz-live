import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/globalSetup.ts'],
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        process.env.DATABASE_URL ??
        'postgresql://postgres@127.0.0.1:54399/krikbuzz_test?schema=public',
      JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
      SIMULATOR_ENABLED: 'false',
      GEMINI_API_KEY: '',
      GROQ_API_KEY: '',
    },
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
  },
});
