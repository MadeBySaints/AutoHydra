/**
 * The loopback APIs have no login, and binding 127.0.0.1 does not keep a web
 * page out: a browser will send requests to loopback for any site (CSRF), and a
 * hostile DNS name can be pointed at 127.0.0.1 (DNS rebinding). Both servers
 * call this before any routing.
 *
 * Returns the reason to refuse the request, or '' to let it through. Clients
 * that are not browsers (the CLI, the MCP server, the desktop shell's probes)
 * send no Origin or Sec-Fetch-Site and only need a loopback Host.
 */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;

export function foreignRequest(req) {
  const host = String(req.headers.host || '');
  if (!LOOPBACK_HOST.test(host)) return 'This address is only served as 127.0.0.1 or localhost.';

  const origin = req.headers.origin;
  if (origin !== undefined && String(origin).toLowerCase() !== `http://${host.toLowerCase()}`) {
    return 'Requests from another origin are refused.';
  }

  const site = req.headers['sec-fetch-site'];
  const safe = req.method === 'GET' || req.method === 'HEAD';
  if (site === 'cross-site' || (site === 'same-site' && !safe)) {
    return 'Requests from another site are refused.';
  }
  return '';
}

/** Answer a refused request. Returns true when it did. */
export function refuseForeign(req, res) {
  const reason = foreignRequest(req);
  if (!reason) return false;
  res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ ok: false, error: reason }));
  return true;
}
