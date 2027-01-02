// Checks on a produced dist/web. verify-web-build.ts runs them.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { WebBuildInfo } from './web-build-info';
import { renderHostedHeaders } from './web-headers';

/**
 * The most gzipped JS and CSS that a first visit may download, in steps of 10,000 bytes.
 * Lower it when the build shrinks past a step. To raise it, add a dated reason here.
 *
 * 2026-12-23: first web build, measured 920,733 bytes.
 * 2026-12-26: renderer resource-limit hardening crossed 930,000 bytes (measured 930,080 bytes).
 * 2026-12-28: post-SSO age assurance flow crossed 940,000 bytes on Linux CI (measured 940,692 bytes).
 * 2026-12-28: self-hosted service identity and compatibility negotiation (Self-Hosted#112) crossed 940,000 bytes (measured 944,987 bytes).
 * 2026-12-30: split sign-in credential crossed 950,000 bytes on Linux CI (measured 950,089 bytes).
 *   Loading the provider sign-up and link screens on demand made the download larger, not smaller.
 * 2027-01-01: unified service-owned DMs and communities (Desktop#89) crossed 960,000 bytes on
 *   Linux CI (measured 960,401 bytes).
 * 2027-01-02: client-side content reporting UX and context-menu capability gating (Desktop#605)
 *   crossed 970,000 bytes on Linux CI (measured 970,868 bytes, with ContentReportModal,
 *   reportSnapshot, and canonicalReport lazy-loaded).
 * 2027-01-02: opt-in E2EE CVNet connection descriptor vault (Desktop#91) combined with
 *   account recovery mode UI (#658) crossed 970,000 bytes on Linux CI (measured 970,899 bytes).
 */
export const INITIAL_GZIP_BUDGET_BYTES = 980_000;

const SOURCE_MAP_COMMENT = /\/[/*][#@]\s*sourceMappingURL=/;

/** Gzipped size of the JS and CSS that index.html references. Lazy chunks do not count. */
export function initialGzipBytes(distDir: string): number {
  const html = readFileSync(path.join(distDir, 'index.html'), 'utf8');
  let total = 0;
  for (const [, file] of html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g)) {
    total += gzipSync(readFileSync(path.join(distDir, file)), { level: 9 }).length;
  }
  return total;
}

/** Every problem found in the build. An empty list means it passed. */
export function webBuildProblems(
  distDir: string,
  info: WebBuildInfo,
  budget = INITIAL_GZIP_BUDGET_BYTES
): string[] {
  const read = (name: string) => {
    const file = path.join(distDir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  if (read('index.html') === '') {
    return [`index.html is missing from ${distDir}: run \`npm run build:web\``];
  }

  const problems: string[] = [];
  for (const file of readdirSync(distDir, { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('.map')) {
      problems.push(`source map: ${file}`);
    } else if (/\.(?:js|css)$/.test(file) && SOURCE_MAP_COMMENT.test(read(file))) {
      problems.push(`source map comment: ${file}`);
    }
  }
  if (read('_headers') !== renderHostedHeaders()) {
    problems.push('_headers differs from scripts/web-headers.ts');
  }
  if (read('version.json') !== JSON.stringify(info)) {
    problems.push(`version.json is "${read('version.json')}", expected ${JSON.stringify(info)}`);
  }
  if (!/^[0-9a-f]{40}$/.test(info.commit)) {
    problems.push(
      `the tree has uncommitted changes, or an ignored file in public/, src/ or web/ (${info.commit}): ` +
        'commit or remove them and build again'
    );
  }
  const size = initialGzipBytes(distDir);
  if (size > budget) {
    problems.push(`the initial download is ${size} bytes gzipped, budget ${budget}`);
  } else if (size < budget / 2) {
    // An entry that loads the app with import() leaves almost nothing to measure.
    problems.push(
      `index.html references only ${size} bytes gzipped, under half the budget of ${budget}: ` +
        'count what the page really loads, or lower the budget'
    );
  }
  return problems;
}
