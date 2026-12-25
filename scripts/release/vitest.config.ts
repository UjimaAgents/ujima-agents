import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The release scripts run under Bun; vitest runs them under Node, which
  // spells this property `dirname`.
  define: { 'import.meta.dir': 'import.meta.dirname' },
});
