import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works at a sub-path (GitHub Pages: /pinmates/).
  base: './',
  server: { port: 5195, strictPort: false, host: true },
  build: { target: 'es2022' },
});
