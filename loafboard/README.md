# Loafboard

A cat-loaf inspiration board prototype: Trays (boards), Toasts (groups), Pins and Toppings, with a free Board view and a masonry Grid view.

- Live prototype: https://claude.ai/artifact/Dy966H3pBmscp2WuH6kbhW
- Live site: https://loaf.jessyux.com (own Worker, `wrangler.loafboard.jsonc`; deploy with `node build-loafboard.mjs && npx --yes wrangler@4 deploy -c wrangler.loafboard.jsonc`)
- Run locally: open `index.html` (keep the `cats/` folder beside it).
- Link import: paste a link in New pin (or Ctrl/Cmd+V on the Board, or share to Loafboard from a phone with the app installed) and the Worker reads it at `/api/unfurl` (`worker/loafboard.mjs`, parsing in `worker/loaf-unfurl.mjs`, tests in `tests/loaf-unfurl.test.mjs`). YouTube and TikTok via oEmbed, Pinterest via oEmbed or page tags, websites via OpenGraph plus schema.org Recipe/HowTo steps, Instagram via page tags (set the `META_TOKEN` secret for Meta's oEmbed). Pins: Link (plays in the viewer), Instructional (video chapters or recipe steps), Visual (pick pictures).
- Still mock: frame-by-frame video scenes and transcripts, login and live sync.
