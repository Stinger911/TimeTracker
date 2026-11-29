import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: (info) =>
          (info.names?.[0] ?? '').endsWith('.css') ? 'assets/app.css' : 'assets/[name][extname]',
      },
    },
  },
})
