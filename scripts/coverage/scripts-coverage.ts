import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './scripts-coverage-run.js';

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  process.exitCode = await run();
}
