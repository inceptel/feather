import { defineConfig } from 'vite'
import solidPlugin from 'vite-plugin-solid'

export default defineConfig({
  base: './',
  plugins: [solidPlugin()],
  build: {
    outDir: '../static',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:4875', ws: true },
      '/uploads': { target: 'http://127.0.0.1:4875' },
    },
  },
})
