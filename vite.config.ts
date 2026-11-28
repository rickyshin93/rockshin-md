import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5193, strictPort: true, watch: { ignored: ['**/.tools/**', '**/.artifacts/**', '**/.mygo/**', '**/build/**'] } },
  build: { target: 'safari16', chunkSizeWarningLimit: 2000 },
});
