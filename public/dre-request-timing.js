/** Match the Vercel function dedicated to full DRE verification and generation. */
export const DRE_FUNCTION_SECONDS = 300;
const serverDeadlineMs = DRE_FUNCTION_SECONDS * 1000;
export const DRE_LEASE_MS = serverDeadlineMs + 15_000;
export const DRE_REQUEST_MS = serverDeadlineMs + 10_000;

export function requestTimeoutMs(path, method = 'GET') {
  const [pathname, query] = path.split('?');
  // A full financial snapshot may span up to one million rows.
  if (pathname==='/api/reports' ||
      /^\/api\/v4\/(sales|purchases)\/[a-f0-9-]{36}\/(summary|finalize|csv|results|lines|difal-period|revenue-csv)$/i.test(pathname) ||
      /^\/api\/v4\/lookups\/[a-f0-9-]{36}\/recheck$/i.test(pathname) ||
      /^\/api\/v4\/generations\/[a-f0-9-]{36}\/simulator$/i.test(pathname)) return DRE_REQUEST_MS;
  const analysis = /^\/api\/v4\/analyses\/[a-f0-9-]{36}(?:\/(generate|prepare-dre))?$/.exec(pathname);
  if (analysis) {
    const fullRead = !analysis[1] && method === 'GET' && new URLSearchParams(query).get('summary') !== '1';
    if (fullRead || (analysis[1] && method === 'POST')) return DRE_REQUEST_MS;
  }
  if(method==='PATCH'&&/^\/api\/v4\/analyses\/[a-f0-9-]{36}\/fiscal$/.test(pathname))return DRE_REQUEST_MS;
  if (method === 'POST' && (pathname === '/api/v4/simulations/reprocess' ||
      pathname==='/api/v4/analyses/cleanup-versions'||pathname==='/api/v4/simulations'||
      /^\/api\/v4\/analyses\/[a-f0-9-]{36}\/fiscal\/import$/.test(pathname)||
      /^\/api\/v4\/simulations\/[a-f0-9-]{36}\/refresh$/.test(pathname))) return DRE_REQUEST_MS;
  return 55_000;
}
