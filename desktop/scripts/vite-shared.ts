// Vite pieces that the desktop build (vite.config.ts) and the web build (vite.web.config.ts) share.
import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin, PluginOption } from 'vite';

const repoRoot = path.resolve(__dirname, '../..');

const legalDocumentModules = new Map([
  ['virtual:concord-legal/license', path.join(repoRoot, 'LICENSE')],
  ['virtual:concord-legal/notice', path.join(repoRoot, 'NOTICE.md')],
  ['virtual:concord-legal/privacy-policy', path.join(repoRoot, 'docs/privacy-policy.md')],
  ['virtual:concord-legal/terms-of-service', path.join(repoRoot, 'docs/legal/terms-of-service.md')],
  [
    'virtual:concord-legal/contributor-agreement',
    path.join(repoRoot, 'docs/legal/contributor-license-agreement.md'),
  ],
  ['virtual:concord-legal/add-on-permission', path.join(repoRoot, 'ADD-ON-PERMISSION.md')],
  // Not a legal document — reuses the same transform-time inlining plugin so the
  // post-update changelog modal (#1857) can bundle the repo-root CHANGELOG.md
  // (works in dev, prod build, packaged bundled-fallback, and Vitest without
  // widening server.fs.allow).
  ['virtual:concord-changelog', path.join(repoRoot, 'CHANGELOG.md')],
]);

function legalDocumentPlugin(): Plugin {
  return {
    name: 'concord-legal-documents',
    resolveId(id) {
      return legalDocumentModules.has(id) ? id : null;
    },
    load(id) {
      const filePath = legalDocumentModules.get(id);
      if (!filePath) return null;
      return `export default ${JSON.stringify(fs.readFileSync(filePath, 'utf8'))};`;
    },
  };
}

export const CONCORD_MEDIA_WASM_VIRTUAL_ID = 'virtual:concord-media-wasm';
const concordMediaWasmPath = path.join(
  repoRoot,
  'native',
  'target',
  'wasm32-unknown-unknown',
  'release',
  'concord_media_wasm.wasm'
);

export function concordMediaWasmPlugin(): Plugin {
  return {
    name: 'concord-media-wasm',
    resolveId(id) {
      return id === CONCORD_MEDIA_WASM_VIRTUAL_ID ? id : null;
    },
    load(id) {
      if (id !== CONCORD_MEDIA_WASM_VIRTUAL_ID) return null;
      if (!fs.existsSync(concordMediaWasmPath)) {
        throw new Error(
          `concord_media_wasm.wasm not found at ${concordMediaWasmPath} — run "npm run build:wasm" in desktop/`
        );
      }
      return `export default ${JSON.stringify(fs.readFileSync(concordMediaWasmPath).toString('base64'))};`;
    },
  };
}

export const resolveAlias: Record<string, string> = {
  '@': path.resolve(__dirname, '../src'),
  '@shared': path.join(repoRoot, 'shared'),
};

export function sharedPlugins(): PluginOption[] {
  return [react(), legalDocumentPlugin(), concordMediaWasmPlugin()];
}

export function manualChunks(id: string): string | undefined {
  if (
    id.includes('node_modules/react-dom/') ||
    id.includes('node_modules/react/') ||
    id.includes('node_modules/react-router/')
  ) {
    return 'vendor-react';
  }
  if (id.includes('node_modules/zustand/')) {
    return 'vendor-zustand';
  }
  if (id.includes('node_modules/lucide-react/')) {
    return 'vendor-icons';
  }
  return undefined;
}
