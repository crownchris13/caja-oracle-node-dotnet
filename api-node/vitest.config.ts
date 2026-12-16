import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Carga .env (si existe) para las pruebas de integración.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default defineConfig({
  test: {
    testTimeout: 20_000,
  },
});
