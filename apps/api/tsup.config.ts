import { defineConfig } from 'tsup';

/**
 * Production build: one ESM bundle containing our own source and the
 * workspace packages (@app/*), with every third-party dependency left
 * external and resolved from node_modules at runtime.
 */
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  skipNodeModulesBundle: true,
  noExternal: [/^@app\//],
});
