// The game's large files go out as their Brotli copies (<name>.br): Cloudflare compresses .json by itself, but neither .glb nor .BIN.
// Only the paths in ctlow.toml come here. Whoever does not take Brotli, or wants a part, gets the file as it is.
const types = { glb: 'model/gltf-binary', BIN: 'application/octet-stream' };

export default {
  async fetch(request, env) {
    const url = new URL(request.url), type = types[url.pathname.split('.').pop()];
    const accepts = request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding') ?? '';
    const isPacked = type && !request.headers.has('Range') && /\bbr\b/.test(accepts);
    let answer;
    if (isPacked) {
      url.pathname += '.br';
      answer = await env.ASSETS.fetch(new Request(url, request));
    }
    const isBrotli = isPacked && (answer.status === 200 || answer.status === 304);
    if (!isBrotli) answer = await env.ASSETS.fetch(request);
    const headers = new Headers(answer.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Vary', 'Accept-Encoding');
    if (answer.ok || answer.status === 304) headers.set('Cache-Control', 'public, max-age=86400');
    if (!isBrotli) return new Response(answer.body, { status: answer.status, headers });
    headers.set('Content-Type', type);
    headers.set('Content-Encoding', 'br');
    return new Response(answer.body, { status: answer.status, headers, encodeBody: 'manual' });
  },
};
