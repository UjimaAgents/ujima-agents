#!/usr/bin/env node
import { formatCliError, nodeVersionError } from './cli-guard.js';

const versionError = nodeVersionError();
if (versionError) {
  process.stderr.write(`${versionError}\n`);
  process.exit(1);
}

// Loaded lazily so the version check runs before the rest of the CLI is evaluated.
void import('./main.js')
  .then(({ main }) => main())
  .catch((err: unknown) => {
    process.stderr.write(`${formatCliError(err)}\n`);
    process.exit(1);
  });
