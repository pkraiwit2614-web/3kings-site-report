// @ts-nocheck — Isolated Supabase Edge Function bridge for Hotel Maintenance Worker.
// Strict RPC allowlist: ONLY hotel_maintenance_* server RPCs. Zero LINE calls, zero Defect/Work Order access.
const legacyKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
let modernKeys: string[] = [];
try {
  const values = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}') as Record<string, string>;
  modernKeys = Object.values(values).filter((v) => typeof v === 'string' && v.length > 20);
} catch { /* fail closed */ }
const key = legacyKey || modernKeys[0] || '';
const acceptedKeys = [legacyKey, ...modernKeys].filter(Boolean);
const endpoint = (Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
const noStore = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { ...noStore, 'content-type': 'application/json' } });

const ALLOWED_RPCS = new Set([
  'hotel_maintenance_source_status',
  'hotel_maintenance_capture',
  'hotel_maintenance_list_pending_queue',
  'hotel_maintenance_record_proposal',
  'hotel_maintenance_record_queue_error'
]);

function equal(a: string, b: string): boolean {
  let v = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) v |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return v === 0;
}

async function rpc(name: string, body: unknown): Promise<unknown> {
  if (!key || !endpoint) throw Error('not_configured');
  const headers: Record<string, string> = { apikey: key, 'content-type': 'application/json' };
  if (!key.startsWith('sb_secret_')) headers['authorization'] = 'Bearer ' + key;
  const res = await fetch(`${endpoint}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw Error(`rpc_${name}_${res.status}`);
  return await res.json();
}

async function auth(req: Request): Promise<boolean> {
  const provided = req.headers.get('x-3kings-server-key') || '';
  if (provided.length < 25 || provided.length > 1800 || !/^[a-zA-Z0-9_.-]+$/.test(provided)) return false;
  if (acceptedKeys.some((k) => equal(provided, k))) return true;
  try {
    return (await rpc('daily_line_bridge_validate', { p_token: provided })) === true;
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request) => {
  try {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname.endsWith('/health')) {
      return json({ service: 'kings_hotel_maintenance_bridge', ready: Boolean(key && endpoint), outbound_line: false });
    }
    if (req.method === 'POST' && url.pathname.endsWith('/rpc')) {
      if (!(await auth(req))) return json({ error: 'unauthorized' }, 401);
      const raw = await req.text();
      if (raw.length > 32768) return json({ error: 'too_large' }, 413);
      let data: { rpc?: string; args?: Record<string, unknown> };
      try {
        data = JSON.parse(raw);
      } catch {
        return json({ error: 'invalid_json' }, 400);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data) || !ALLOWED_RPCS.has(data.rpc || '')) {
        return json({ error: 'rpc_forbidden' }, 403);
      }
      const args = data.args && typeof data.args === 'object' && !Array.isArray(data.args) ? data.args : {};
      const result = await rpc(data.rpc!, args);
      return json(result);
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    console.error('hotel_maintenance_bridge_failed', e instanceof Error ? e.message : 'unknown');
    return json({ error: 'internal_error' }, 503);
  }
});
