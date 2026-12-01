/* ==========================================================================
   build-home.mjs — prepare dist/ for the live site (home page + its images)
   node build-home.mjs          then:  node redesign-2026/build.mjs   (new case study)

   The home page (index.html) is one file, but the beach scene loads a few
   images from img/. This copies index.html and only the images it actually
   references, so the 100+ MB of source art in img/vinyl-examples stays out of
   the deploy. Never hand-edit dist/.
   ========================================================================== */
import { readFileSync, mkdirSync, copyFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(ROOT, 'dist');

mkdirSync(DIST, { recursive: true });

function copy(rel){
  const from = resolve(ROOT, rel), to = resolve(DIST, rel);
  if (!existsSync(from)) { console.warn('  missing: ' + rel); return false; }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  return true;
}

// the page itself, favicon and CV if they are in the project root
// pm.html is the PM showcase: self-contained, unlinked, served at jessyux.com/pm
// bps.html is the same showcase framed for Best Practice Software, served at jessyux.com/bps
['index.html', 'pm.html', 'bps.html', 'product-manager.html', 'sand.html', 'sand-admin.html', 'whisker-isles.html', 'favicon.svg', 'Jessy_Chappell_CV.pdf'].forEach(f => { if (existsSync(resolve(ROOT, f))) copy(f); });

// the playground's shared scripts and styles
if (existsSync(resolve(ROOT, 'a11y'))) readdirSync(resolve(ROOT, 'a11y')).forEach(f => copy('a11y/' + f));

// Loafboard lives at loafboard.jessyux.com (its own Worker, see wrangler.loafboard.jsonc). /loafboard/ is only a handoff to it.
mkdirSync(resolve(DIST, 'loafboard'), { recursive: true });
writeFileSync(resolve(DIST, 'loafboard/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Loafboard</title><meta name="robots" content="noindex"><link rel="canonical" href="https://loafboard.jessyux.com/"><meta http-equiv="refresh" content="0;url=https://loafboard.jessyux.com/"></head><body><p>Loafboard has moved to <a href="https://loafboard.jessyux.com/">loafboard.jessyux.com</a>.</p></body></html>`);

// images the page references by path
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const refs = new Set(html.match(/img\/[\w\-./]+\.(?:webp|png|jpe?g|svg)/g) || []);

// the swimming fish sprites are named in script (img/vinyl/fish-<name>.webp), so take the whole folder
const vinyl = resolve(ROOT, 'img/vinyl');
if (existsSync(vinyl)) readdirSync(vinyl).forEach(f => refs.add('img/vinyl/' + f));

// the Home floatie (a11y/home-float.css) that every page uses to go back home
refs.add('img/floaties/home.webp');

let n = 0;
[...refs].sort().forEach(rel => { if (copy(rel)) n++; });
console.log(`dist/index.html + ${n} images copied.`);
