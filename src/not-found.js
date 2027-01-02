// Static assets are served first. Older tabs still request the original cache keys.
export default {
  fetch(request) {
    const url = new URL(request.url);
    const file = /^\/compilers\/[\w.-]+\/([\w-][\w.-]*)$/.exec(url.pathname);
    const digest = url.searchParams.get('v');
    if ((request.method === 'GET' || request.method === 'HEAD') && file && /^[a-f0-9]{64}$/.test(digest)) {
      return new Response(null, {
        status: 302,
        headers: { Location: `/artifacts/sha256/${digest}/${file[1]}`, 'Cache-Control': 'no-store' },
      });
    }
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
};
