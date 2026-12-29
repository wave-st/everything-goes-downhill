import { defineConfig } from 'vite';

export default defineConfig({
  // Relative URLs, so the build works from any static host or sub-folder.
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { game: 'index.html', 'net-test': 'net-test.html', map: 'map.html', camera: 'camera.html' },
    },
  },
});
