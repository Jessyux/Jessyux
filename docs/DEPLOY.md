# How the sites deploy

Merging a PR to `main` deploys, through Cloudflare Workers Builds (one connection per Worker):

| Site | Worker | Build command | Deploy command |
|---|---|---|---|
| jessyux.com | `jessyux` | `node build-home.mjs && node redesign-2026/build.mjs` | `npx wrangler deploy` |
| whisker.jessyux.com | `whisker-isles` | `node build-game.mjs` | `npx wrangler deploy -c wrangler.game.jsonc` |
| loaf.jessyux.com | `loafboard` | `node build-loafboard.mjs` | `npx wrangler deploy -c wrangler.loafboard.jsonc` |

- Check a build: Cloudflare dashboard > Workers & Pages > the Worker > Deployments (Git builds are labelled Git).
- The accessibility playground ships hidden (`?playground=1` turns it on in one browser). Refine it on the `accessibility` branch.
- Roll back: Deployments tab > pick an older version > Rollback.
