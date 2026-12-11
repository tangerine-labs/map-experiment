import { defineConfig } from 'vite';

// Two pages are built: the map viewer and the street-level spike. Without the list, only
// index.html would be.
export default defineConfig({
  build: {
    rolldownOptions: {
      input: ['index.html', 'street.html'],
    },
  },
});
