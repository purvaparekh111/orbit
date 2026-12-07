import {createHash, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile, realpath} from 'node:fs/promises';
import {basename, extname, join, resolve, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {createKnowledgeBase} from '../dist/ai/orbit-core.mjs';
import {corpus} from '../dist/ai/corpus.mjs';

const hash = value => createHash('sha256').update(value).digest();
const departmentNames = new Set(['All', 'Engineering', 'Finance', 'Security', 'Support']);
const fileTypes = {'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.pdf':'application/pdf','.zip':'application/zip'};
const siteDirectory = fileURLToPath(new URL('../dist/', import.meta.url));

function authenticate(raw, accounts) {
  if (!raw?.startsWith('Basic ') || raw.length > 600) return;
  const value = Buffer.from(raw.slice(6), 'base64').toString('utf8');
  const split = value.indexOf(':');
  if (split < 1) return;
  const account = accounts.get(value.slice(0, split));
  const matched = timingSafeEqual(hash(value.slice(split + 1)), account?.digest || hash(''));
  if (account && matched) return account.principal;
}

async function body(request) {
  if (request.headers['content-type'] !== 'application/json') throw Error('Expected application/json.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 32000) throw Error('Request exceeds the size limit.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || Array.isArray(data) || typeof data !== 'object') throw Error('Expected a JSON object.');
  return data;
}

export function buildOrbitServer({path, users}) {
  const accounts = new Map();
  for (const [id, account] of Object.entries(users)) {
    if (!/^[a-z0-9_-]{1,32}$/i.test(id) || !/^[a-z0-9_-]{1,32}$/i.test(account.tenant) ||
        !['staff', 'admin'].includes(account.role) || typeof account.password !== 'string' || account.password.length < 16) {
      throw Error('Set each account’s tenant, role and a password with 16 or more characters.');
    }
    accounts.set(id, {principal: {id, tenant: account.tenant, role: account.role}, digest: hash(account.password)});
  }
  if (!accounts.size) throw Error('Configure at least one local workspace account.');
  const database = new DatabaseSync(path);
  database.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  const list = database.prepare('SELECT payload FROM sources');
  const insert = database.prepare('INSERT INTO sources VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload');
  const rebuild = () => createKnowledgeBase([...corpus, ...list.all().map(({payload}) => JSON.parse(payload))]);
  let knowledge = rebuild();
  const app = createServer({requestTimeout: 10000, headersTimeout: 5000}, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const reply = (status, data) => {
      response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
      response.end(JSON.stringify(data));
    };
    try {
      const host = request.headers.host || '';
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
        return reply(403, {error:'Use a loopback workspace address.'});
      }
      const origin = 'http://' + host.toLowerCase();
      if (request.headers.origin && request.headers.origin !== origin) {
        return reply(403, {error:'Same-origin requests only.'});
      }
      const url = new URL(request.url, origin);
      if (!url.pathname.startsWith('/api/orbit/')) {
        if (request.method !== 'GET' || request.headers['sec-fetch-site'] === 'cross-site') return reply(404, {error:'Not found.'});
        const route = url.pathname === '/' ? '/orbit.html' : url.pathname;
        if (url.pathname === '/' || (route === '/orbit.html' && url.searchParams.get('mode') !== 'server')) {
          response.writeHead(302, {Location:'/orbit.html?mode=server'}).end(); return;
        }
        const file = resolve(siteDirectory, '.' + decodeURIComponent(route));
        const extension = extname(file);
        if (!file.startsWith(resolve(siteDirectory) + sep) || !fileTypes[extension] || basename(file).startsWith('.')) return reply(404, {error:'Not found.'});
        if (!(await realpath(file)).startsWith(resolve(siteDirectory) + sep)) return reply(404, {error:'Not found.'});
        const data = await readFile(file);
        response.writeHead(200, {'Content-Type':fileTypes[extension], 'Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
        response.end(data);
        return;
      }
      if (request.headers['sec-fetch-site'] === 'cross-site') return reply(403, {error:'Same-origin requests only.'});
      const principal = authenticate(request.headers.authorization, accounts);
      if (!principal) {
        response.setHeader('WWW-Authenticate', 'Basic realm="Orbit local workspace", charset="UTF-8"');
        return reply(401, {error:'Sign in to the workspace.'});
      }
      if (request.method === 'GET' && url.pathname === '/api/orbit/sources') {
        const department = url.searchParams.get('department') || 'All';
        if (!departmentNames.has(department)) return reply(400, {error:'Unknown department.'});
        return reply(200, {sources:knowledge.list(principal, department), revision:knowledge.revision()});
      }
      if (request.method === 'POST' && url.pathname === '/api/orbit/ask') {
        const query = await body(request);
        if (query.department && !departmentNames.has(query.department)) return reply(400, {error:'Unknown department.'});
        return reply(200, knowledge.ask(principal, query));
      }
      if (request.method === 'POST' && url.pathname === '/api/orbit/ingest') {
        const input = await body(request);
        const result = knowledge.ingest(principal, input);
        if (result.status !== 'unchanged') {
          const key = principal.tenant + '/' + input.id.trim();
          const stored = knowledge.export().find(record => record[0] === key)[1];
          try { insert.run(key, JSON.stringify(stored)); }
          catch {
            knowledge = rebuild();
            return reply(503, {error:'The document could not be saved. Retry the same upload.'});
          }
        }
        return reply(200, result);
      }
      return reply(404, {error:'Not found.'});
    } catch (error) {
      if (error.code === 'ENOENT') return reply(404, {error:'Not found.'});
      if (typeof error.code === 'string') return reply(500, {error:'The workspace could not complete this request.'});
      return reply(400, {error:error instanceof SyntaxError ? 'Invalid JSON.' : error.message});
    }
  });
  app.on('close', () => database.close());
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const users = JSON.parse(process.env.ORBIT_ACCOUNTS || '{}');
  const path = process.env.ORBIT_DB || join(process.cwd(), 'orbit.sqlite');
  buildOrbitServer({path, users}).listen(Number(process.env.ORBIT_PORT || 8080), '127.0.0.1', () => {
    console.log('Orbit is listening on loopback.');
  });
}
