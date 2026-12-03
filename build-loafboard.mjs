// Builds dist-loafboard/, the static site for the Loafboard Worker (loaf.jessyux.com):
// loafboard/index.html plus its cats/ art, the app manifest (phone share sheet) and icons.
// /api/* is served by worker/loafboard.mjs (link import). Run before a deploy:
//   node build-loafboard.mjs && npx --yes wrangler@4 deploy -c wrangler.loafboard.jsonc
import { mkdirSync, copyFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(ROOT, 'loafboard');
const OUT = resolve(ROOT, 'dist-loafboard');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(resolve(OUT, 'cats'), { recursive: true });
mkdirSync(resolve(OUT, 'icons'), { recursive: true });
copyFileSync(resolve(SRC, 'index.html'), resolve(OUT, 'index.html'));
readdirSync(resolve(SRC, 'cats')).forEach((f) => copyFileSync(resolve(SRC, 'cats', f), resolve(OUT, 'cats', f)));
readdirSync(resolve(SRC, 'icons')).forEach((f) => copyFileSync(resolve(SRC, 'icons', f), resolve(OUT, 'icons', f)));
copyFileSync(resolve(SRC, 'manifest.webmanifest'), resolve(OUT, 'manifest.webmanifest'));

// the page is always revalidated so a republish shows at once; the art is cached for a week
writeFileSync(resolve(OUT, '_headers'), `/index.html
  Cache-Control: public, max-age=0, must-revalidate
/cats/*
  Cache-Control: public, max-age=604800
/manifest.webmanifest
  Content-Type: application/manifest+json
  Cache-Control: public, max-age=3600
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`);
console.log('dist-loafboard ready');
