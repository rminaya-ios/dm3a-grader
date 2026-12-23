// An in-memory stand-in for Upstash Redis: `client` for unit tests, `startFakeUpstash`
// (the REST protocol over HTTP) for tests that run the real server.
import http from 'node:http';

export function fakeRedis() {
  const data = new Map();
  const run = {
    get: (k) => data.get(k) ?? null,
    set: (k, v, ...opts) => {
      if (opts.some((o) => String(o).toLowerCase() === 'nx') && data.has(k)) return null;
      data.set(k, String(v));
      return 'OK';
    },
    incr: (k) => { const n = Number(data.get(k) || 0) + 1; data.set(k, String(n)); return n; },
    decr: (k) => { const n = Number(data.get(k) || 0) - 1; data.set(k, String(n)); return n; },
    expire: () => 1,
    del: (k) => (data.delete(k) ? 1 : 0),
  };
  const client = Object.fromEntries(Object.entries(run).map(([name, fn]) => [name, async (...a) => fn(...a)]));
  return { data, run, client };
}

export async function startFakeUpstash() {
  const store = fakeRedis();
  const exec = ([cmd, ...args]) => {
    const fn = store.run[String(cmd).toLowerCase()];
    return fn ? { result: fn(...args) } : { error: `unsupported command ${cmd}` };
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const enc = (o) => (typeof o.result === 'string' && req.headers['upstash-encoding'] === 'base64' && o.result !== 'OK'
        ? { result: Buffer.from(o.result).toString('base64') } : o);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(Array.isArray(parsed[0]) ? parsed.map((c) => enc(exec(c))) : enc(exec(parsed))));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    data: store.data,
    env: { UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${server.address().port}`, UPSTASH_REDIS_REST_TOKEN: 'test' },
    stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
