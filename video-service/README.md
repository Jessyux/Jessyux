# Loafboard video service

Real frames for video links: a frame at every scene change, and each transcript step gets the frame that is on screen as it is said.

- `pipeline.mjs` pure logic (URL allow-list, scene times, captions, step segmentation, frame matching)
- `extract.mjs` runs yt-dlp and ffmpeg (arguments as arrays, no shell)
- `draft.mjs` optional Claude step drafting (only if `ANTHROPIC_API_KEY` is set)
- `server.mjs` `POST /process {url}` with `Authorization: Bearer $SERVICE_TOKEN`
- `LAPTOP.md` + `docker-compose.yml`: free hosting on a laptop behind a Cloudflare Tunnel
- `Dockerfile`; Cloudflare wrapper: `../worker/loafboard-video.mjs` + `../wrangler.video.jsonc` (draft)

Limits: 10 minute videos, one video per instance at a time. Instagram usually needs `COOKIES_FILE` (Netscape cookies from a logged-in account).
Tested with a synthetic 3 scene clip and a fake downloader. Not yet tested against real Instagram, TikTok or YouTube, or deployed.
Tests: `node --test tests/loaf-video.test.mjs`
