/* Loafboard video Worker (DRAFT, not deployed or tested against Cloudflare yet).
   Fronts the container in video-service/. Only the Loafboard Worker calls it (service binding or the
   shared secret); the page never talks to it directly.
     POST /process { url }  ->  container /process   (Bearer SERVICE_TOKEN)
   Config: wrangler.video.jsonc. Secrets: SERVICE_TOKEN, optional ANTHROPIC_API_KEY, COOKIES (Instagram). */
import { Container, getContainer } from '@cloudflare/containers';

export class VideoService extends Container {
  defaultPort = 4000;
  sleepAfter = '5m';             // stops billing 5 minutes after the last request
  get envVars(){ return { SERVICE_TOKEN: this.env.SERVICE_TOKEN, ANTHROPIC_API_KEY: this.env.ANTHROPIC_API_KEY || '' }; }
}

export default {
  async fetch(request, env){
    if (request.headers.get('authorization') !== `Bearer ${env.SERVICE_TOKEN}`) return new Response('unauthorised', { status: 401 });
    // one instance handles one video at a time; a small pool spreads load
    const n = Math.floor(Math.random() * 3);
    return getContainer(env.VIDEO, `pool-${n}`).fetch(request);
  },
};
