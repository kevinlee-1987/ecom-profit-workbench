/* global process, URL, console */
// 企业微信群机器人 mock（007 T052）：记录收到的消息。
//   POST /cgi-bin/webhook/send?key=…  → {errcode: 0}
//   GET  /_received                   → 收到的全部消息 [{key, body}]
//   GET  /_health                     → 200
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 3199);
const received = [];

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/_health') return json(200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/_received') return json(200, received);
  if (req.method === 'POST' && url.pathname === '/cgi-bin/webhook/send') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ key: url.searchParams.get('key'), body: JSON.parse(raw || '{}') });
      json(200, { errcode: 0, errmsg: 'ok' });
    });
    return;
  }
  json(404, { errcode: 404 });
}).listen(port, '127.0.0.1', () => console.log(`mock-wecom listening on ${port}`));
