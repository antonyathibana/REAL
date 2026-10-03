import { defineConfig } from 'tsup';

/** Same strategy as the API: bundle @app/* source, keep third-party deps external. */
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
