import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Pool} from 'pg';
import {handler} from './board.js';

const pool = new Pool({connectionTimeoutMillis: 2500, query_timeout: 3500});
pool.on('error', error => console.error(error.code));
await pool.query(`CREATE TABLE IF NOT EXISTS excuses (
  id SERIAL PRIMARY KEY,
  reason VARCHAR(140) NOT NULL
)`);
const port = Number(process.env.PORT || 8000);
const api = handler(pool, process.env.INSTANCE || 'api');
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']]
]);

const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  const file = files.get(path);
  if (!process.env.STATIC_DIR || !file || !['GET','HEAD'].includes(req.method)) {
    return api(req, res);
  }
  try {
    const data = await readFile(join(process.env.STATIC_DIR, file[0]));
    res.writeHead(200, {'Content-Type': file[1] + '; charset=utf-8', 'Cache-Control':'no-cache'});
    res.end(data);
    if (path === '/') console.log('GET / 200');
  } catch (error) {
    console.error(error.code);
    res.writeHead(500).end();
  }
});
server.listen(port, '0.0.0.0', () => console.log('PostgreSQL connected. Listening on port', port));
process.on('SIGTERM', () => server.close(() => pool.end()));
