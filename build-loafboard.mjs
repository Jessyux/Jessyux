// Builds dist-loafboard/, the static site for the Loafboard Worker (loafboard.jessyux.com):
// loafboard/index.html plus its cats/ art. Run before a deploy:
//   node build-loafboard.mjs && npx --yes wrangler@4 deploy -c wrangler.loafboard.jsonc
import { mkdirSync, copyFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(ROOT, 'loafboard');
const OUT = resolve(ROOT, 'dist-loafboard');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(resolve(OUT, 'cats'), { recursive: true });
copyFileSync(resolve(SRC, 'index.html'), resolve(OUT, 'index.html'));
readdirSync(resolve(SRC, 'cats')).forEach((f) => copyFileSync(resolve(SRC, 'cats', f), resolve(OUT, 'cats', f)));

// the page is always revalidated so a republish shows at once; the art is cached for a week
writeFileSync(resolve(OUT, '_headers'), `/index.html
  Cache-Control: public, max-age=0, must-revalidate
/cats/*
  Cache-Control: public, max-age=604800
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`);
console.log('dist-loafboard ready');
