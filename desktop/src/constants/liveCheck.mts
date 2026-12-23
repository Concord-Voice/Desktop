// Temporary file for one CI run.
import { execFileSync } from 'node:child_process';

export const version = (): Buffer => execFileSync('node', ['--version']);
