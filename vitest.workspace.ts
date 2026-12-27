import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  'packages/*',
  'apps/web',
  'apps/api',
  'scripts/release',
  // api-schema ships alongside transport; its tests run under
  // apps/api/test since it requires the daemon surface to be meaningful.
]);
