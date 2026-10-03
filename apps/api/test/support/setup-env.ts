import { applyTestEnv } from './env';

// Runs inside every test worker before any application module is imported.
applyTestEnv();
