import { join } from 'node:path';
import { errorMessage } from '@kyrbis/shared/errors/error-message';
import { initializeUserData } from '../../../../../cli/src/installation/user-data.js';
import { KyrbisError } from '../../../../../cli/src/shared/errors.js';
import { resolveUserData } from '../../../../../cli/src/shared/user-data-paths.js';

const home = process.env.TEST_ADAPTER_HOME || '';

try {
  initializeUserData(resolveUserData(process.env), process.env, {
    global: true,
    runtimeEntry: join(home, 'krx.mjs'),
  });
} catch (error) {
  const failure =
    error instanceof KyrbisError
      ? `${error.code}:${error.message}`
      : `INTERNAL_ERROR:${errorMessage(error)}`;
  process.stderr.write(`${failure}\n`);
  process.exitCode = error instanceof KyrbisError ? error.exitCode : 1;
}
