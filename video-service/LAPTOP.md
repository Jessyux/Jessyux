# Run the video service on your laptop (free)

The service runs in Docker on your laptop. A Cloudflare Tunnel gives it a public address, `frames.jessyux.com`, with no open ports on your home network. Your home internet address is also the least likely to be blocked by YouTube or Instagram.

Free: Docker Desktop (personal use) and Cloudflare Tunnel. Limits: the laptop must be on and awake while someone pins a video.

## One-time setup (about 15 minutes)

1. Install Docker Desktop: https://www.docker.com/products/docker-desktop/ then open it once.
2. In a terminal: `cd video-service`, then `cp .env.example .env`.
3. Make a secret and put it in `.env` as `SERVICE_TOKEN=`:
   `openssl rand -hex 32`
   Keep it private. It is the password between the Loafboard Worker and your laptop.
4. Make the tunnel: Cloudflare dashboard > Zero Trust > Networks > Tunnels > Create a tunnel > Cloudflared > name it `loaf-frames`.
   - Pick Docker as the install method and copy only the long token after `--token`. Put it in `.env` as `TUNNEL_TOKEN=`.
   - Add a public hostname: `frames.jessyux.com`, service type HTTP, URL `video:4000`.
5. Instagram only: log in to Instagram in Chrome, export cookies with a "Get cookies.txt" extension, save as `video-service/cookies.txt`. Without it use `touch cookies.txt`.
6. Start it: `docker compose up -d --build`
7. Check it: open https://frames.jessyux.com/health, it should show `{"ok":true}`.

## Day to day
- Start: `docker compose up -d`. Stop: `docker compose down`. Logs: `docker compose logs -f video`.
- Docker Desktop > Settings > "Start when you sign in" keeps it running after a reboot.
- Instagram cookies expire after a few weeks. Re-export when Instagram videos start failing.

## Then
Tell Claude the hostname is live and give the `SERVICE_TOKEN` as a Cloudflare Worker secret (`npx wrangler secret put VIDEO_TOKEN -c wrangler.loafboard.jsonc`). Do not paste the token in chat. Claude then wires Pick a frame to `https://frames.jessyux.com/process`, Instagram first.

## Always-on option
Hugging Face Docker Spaces now need a paid plan for new accounts, so they are not free. Free always-on hosts also run from datacenter addresses that YouTube and Instagram tend to block. The laptop is the best free option.
