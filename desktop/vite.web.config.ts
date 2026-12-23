// The web client: the same renderer, built for a browser into dist/web.
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { manualChunks, resolveAlias, sharedPlugins } from './scripts/vite-shared';
import { webBuildInfo } from './scripts/web-build-info';
import { renderHostedHeaders } from './scripts/web-headers';

const webStaticFilesPlugin: Plugin = {
  name: 'concord-web-static-files',
  generateBundle() {
    // Vite copies public/ first, so this replaces the desktop renderer's _headers.
    this.emitFile({ type: 'asset', fileName: '_headers', source: renderHostedHeaders() });
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify(webBuildInfo(__dirname)),
    });
  },
};

// Vite builds a development bundle when the shell exports NODE_ENV=development, and that bundle
// opens the app instead of the desktop-app notice. Vite reads this after it loads the config.
process.env.NODE_ENV = 'production';

export default defineConfig({
  root: path.resolve(__dirname, 'web'),
  publicDir: path.resolve(__dirname, 'public'),
  envDir: false, // read no .env file
  envPrefix: 'CONCORD_WEB_', // no VITE_* value from the build machine reaches the public bundle
  base: './',
  plugins: [...sharedPlugins(), webStaticFilesPlugin],
  resolve: { alias: resolveAlias },
  build: {
    outDir: path.resolve(__dirname, 'dist/web'),
    emptyOutDir: true, // Vite does not empty a folder outside the root unless told to
    sourcemap: false,
    // Oldest engines where text chat can run. Voice needs newer ones.
    target: ['chrome116', 'edge116', 'firefox125', 'safari17.4'],
    rollupOptions: { output: { manualChunks } },
  },
});
