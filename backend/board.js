export function normalize(value) {
  if (typeof value !== 'string' || value.includes('\0')) return null;
  const text = value.trim().replace(/\s+/gu, ' ');
  return text && [...text].length <= 140 ? text : null;
}

async function parseBody(req) {
  req.setEncoding('utf8');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2048) return {error: 413};
  }
  try {
    const reason = normalize(JSON.parse(raw)?.reason);
    return reason ? {reason} : {error: 400};
  } catch {
    return {error: 400};
  }
}

export function handler(pool, instance) {
  return async (req, res) => {
    const path = req.url.split('?')[0];
    const send = (code, body, detail='') => {
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Instance-ID': instance
      });
      res.end(JSON.stringify(body));
      if (path === '/api') console.log(req.method, path, code, detail);
    };
    try {
      if (path === '/api/health') {
        await pool.query('SELECT 1');
        return send(200, {ok:true, instance, version:process.env.VERSION || 'local'});
      }
      if (path !== '/api') return send(404, {error:'missing'});
      if (req.method === 'GET') {
        const {rows} = await pool.query('SELECT id, reason FROM excuses ORDER BY id DESC LIMIT 50');
        return send(200, rows, 'latest_id=' + (rows[0]?.id ?? 'empty'));
      }
      if (req.method !== 'POST') return send(405, {error:'method'});
      const {reason, error} = await parseBody(req);
      if (error) return send(error, {error:'invalid reason'});
      const {rows} = await pool.query(
        'INSERT INTO excuses(reason) VALUES ($1) RETURNING id, reason', [reason]
      );
      return send(201, rows[0], 'id=' + rows[0].id);
    } catch (error) {
      console.error('API error:', error.code || error.name);
      send(503, {error:'database unavailable'});
    }
  };
}
