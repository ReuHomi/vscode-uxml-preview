// Builds the promo scene as a static page. `record.mjs` serves and captures it.
// A plain config object, so the build needs no Vite in this repository's dependencies:
// run Vite from any install, for example the core repository's.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export default {
  root: here,
  base: './',
  build: { outDir: resolve(here, 'out/site'), emptyOutDir: true },
};
