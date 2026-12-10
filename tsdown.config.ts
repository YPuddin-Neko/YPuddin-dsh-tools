import { defineConfig } from 'tsdown'

const clientExternals = [
  'react',
  'react-dom',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-runtime/client',
]

export default defineConfig([
  {
    entry: ['src/index.ts'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: true,
    deps: { alwaysBundle: ['pngjs'] },
  },
  {
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    dts: false,
    minify: true,
    // Bundled react-dom guards its dev paths behind process.env.NODE_ENV, which
    // is undefined in the browser (the "process is not defined" load crash) and
    // pulls in ~1MB of dev code. Pin it to production: the guards fold, the dev
    // branches drop, and no process reference survives.
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    sourcemap: true,
    clean: false,
    external: clientExternals,
    noExternal: (id) => clientExternals.includes(id) ? undefined : true,
    outputOptions: {
      entryFileNames: 'client.js',
      banner: "window.__ModuleLoader__.load({ id: '@ypuddin-neko/ypuddin-dsh-tools', factory: (require) => {",
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
