import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: ['index.html', 'terms.html', 'privacy.html'],
      output: {
        // React and Effect change far less often than the app, so keep them in a chunk whose file name
        // survives a deploy: a returning visitor then re-downloads only the app code.
        // The recipe data likewise: recipes.json (both crafting pages) and crafting.json + wowhead.json (the guild page
        // only) each keep a file name that survives a deploy of the app.
        codeSplitting: {
          groups: [
            { name: 'recipes', test: /src[\\/]core[\\/]crafting[\\/]recipes\.json/ },
            { name: 'reagents', test: /src[\\/]core[\\/]crafting[\\/](crafting|wowhead)\.json/ },
            { name: 'vendor', test: /node_modules[\\/](react|react-dom|scheduler|effect)[\\/]/ },
          ],
        },
      },
    },
  },
  // `npm run dev:ui` serves the page with hot reload; the API comes from `wrangler dev` alongside.
  server: { proxy: { '/api': 'http://localhost:8787' } },
  test: { include: ['src/**/*.test.ts', 'worker/**/*.test.ts'], environment: 'node' },
});
