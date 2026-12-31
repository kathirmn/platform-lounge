import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function precacheAssets(): Plugin {
  return {
    name: 'precache-assets',
    apply: 'build',
    closeBundle() {
      const dist = resolve(__dirname, 'dist');
      const assets = readdirSync(resolve(dist, 'assets'))
        .sort()
        .map((name) => `/assets/${name}`);
      // Unhashed shell files count too, so a change to either replaces the cache.
      const hash = createHash('sha256').update(assets.join());
      for (const name of ['theme.js', 'manifest.webmanifest']) {
        hash.update(readFileSync(resolve(dist, name)));
      }
      const build = hash.digest('hex').slice(0, 12);
      const sw = resolve(dist, 'sw.js');
      writeFileSync(
        sw,
        readFileSync(sw, 'utf8')
          .replace('__BUILD__', build)
          .replace('/* __ASSETS__ */', assets.map((a) => JSON.stringify(a)).join(', '))
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), precacheAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/pdf-lib/') || id.includes('node_modules/@pdf-lib/')) {
            return 'pdf-vendor';
          }
          if (id.includes('node_modules/qrcode/')) {
            return 'qr-vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
