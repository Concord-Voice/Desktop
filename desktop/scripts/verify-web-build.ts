// Checks a produced web build: npm run verify:web, after npm run build:web.
//
// There is no "am I the main module?" guard, on purpose. A verifier that can skip itself exits 0
// having checked nothing. Tests import web-build-checks.ts instead.
import path from 'node:path';
import { INITIAL_GZIP_BUDGET_BYTES, initialGzipBytes, webBuildProblems } from './web-build-checks';
import { webBuildInfo } from './web-build-info';

const desktopDir = path.resolve(__dirname, '..');
const distDir = path.resolve(process.argv[2] ?? path.join(desktopDir, 'dist/web'));
const info = webBuildInfo(desktopDir);
const problems = webBuildProblems(distDir, info);

if (problems.length > 0) {
  for (const problem of problems) console.error(`web build: ${problem}`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `web build ${info.version} (${info.commit}): initial download ` +
      `${initialGzipBytes(distDir)} bytes gzipped, budget ${INITIAL_GZIP_BUDGET_BYTES}\n`
  );
}
