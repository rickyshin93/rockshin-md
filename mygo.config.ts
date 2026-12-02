import { defineConfig } from 'mygo-cli';
import pkg from './package.json';

export default defineConfig({
  name: 'Rockshin MD',
  slug: pkg.name,
  identifier: 'dev.rockshinmd.desktop',
  version: pkg.version,
  publisher: 'Rockshin',
  license: pkg.license,
  resources: ['LICENSE'],
  resourcesExclude: ['icon.png', 'icon.icns'],
  updates: {
    github: 'rickyshin93/rockshin-md',
    publicKey: 'QgB0fKE5DA5jEv1Z/jC1UTpgh/SIJ0P2hiqmCchosss=',
    deltas: 0,
  },
  devUrl: 'http://localhost:5193',
  devCommand: 'bun run dev:web',
  buildCommand: 'bun run build:web',
  frontendDist: 'dist',
  bindings: 'src/mygo.ts',
  i18n: { dir: 'locales', source: 'en' },
  out: 'build',
  fileAssociations: [{ ext: ['md', 'markdown'], name: 'Markdown Document', mimeType: 'text/markdown' }],
  macos: { minimumSystemVersion: '13.0', icon: 'resources/icon.icns' },
});
