import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rolldownOptions: {
      // Two pages: the MapLibre viewer, and the three.js one that will replace it.
      input: { index: 'index.html', next: 'next.html' },
    },
  },
});
