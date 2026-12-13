import http from 'node:http';

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200).end('ok'); return; }
  if (req.method !== 'POST' || req.url !== '/v3/smtp/email') {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    const payload = JSON.parse(body);
    if (!Array.isArray(payload.to) || !payload.to[0]?.email) {
      res.writeHead(400, {'content-type':'application/json'}).end(JSON.stringify({message:'invalid recipient'}));
      return;
    }
    res.writeHead(201, {'content-type':'application/json'}).end(JSON.stringify({messageId:'mock-brevo-message-id'}));
  } catch {
    res.writeHead(400).end();
  }
});
server.listen(8025, '127.0.0.1');
