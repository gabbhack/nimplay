// Static assets are served first. A missing digest must not inherit the year-long _headers rule.
export default {
  fetch() {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
};
