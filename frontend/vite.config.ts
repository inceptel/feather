import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import solidPlugin from 'vite-plugin-solid'

let buildVersion = '3.0.0'
try {
  const v = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../version.json'), 'utf8'))
  if (v?.version) buildVersion = String(v.version)
} catch {}
const buildTime = new Date().toISOString().slice(5, 16).replace('T', ' ')

export default defineConfig({
  base: './',
  plugins: [solidPlugin(), {
    name: 'font-notices',
    generateBundle() {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'))
      const names = Object.keys(pkg.dependencies).filter(name => name.startsWith('@fontsource-variable/')).sort()
      const notices = names.map(name => {
        const license = fs.readFileSync(path.resolve(__dirname, 'node_modules', name, 'LICENSE'), 'utf8')
        return name + ' ' + pkg.dependencies[name] + '\n\n' + license.trim()
      })
      this.emitFile({ type:'asset', fileName:'font-licenses.txt', source:notices.join('\n\n') + '\n' })
    },
  }],
  define: {
    __BUILD_VERSION__: JSON.stringify(buildVersion),
    __BUILD_TIME__: JSON.stringify(buildTime),
  },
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
