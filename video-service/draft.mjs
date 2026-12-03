// Optional: Claude turns transcript segments into short how-to steps. Off unless ANTHROPIC_API_KEY is set.
// One call per video; input is the caption text only (a few thousand tokens for a 10 minute video).
export function makeDraft(apiKey, model = process.env.DRAFT_MODEL || 'claude-sonnet-5-5'){
  return async (segments, info) => {
    const lines = segments.map((s, i) => `[${i}] ${s.t}s: ${s.text}`).join('\n').slice(0, 24000);
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content:
        `Turn this video transcript into 4 to 12 clear how-to steps. Each step is one short sentence in plain words, tied to the transcript line where it starts. Return only JSON: [{"i": <line number>, "text": "<step>"}].\nTitle: ${info?.title || ''}\n\n${lines}` }] }),
      signal: AbortSignal.timeout(60000) });
    if (!r.ok) return null;
    const txt = (await r.json()).content?.[0]?.text || '';
    const arr = JSON.parse(txt.slice(txt.indexOf('['), txt.lastIndexOf(']') + 1));
    const out = arr.filter(x => segments[x.i] && x.text).map(x => ({ t: segments[x.i].t, text: String(x.text).slice(0, 200) }));
    return out.length >= 2 ? out : null;
  };
}
