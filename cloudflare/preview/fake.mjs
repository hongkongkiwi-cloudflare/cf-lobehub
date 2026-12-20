import { createServer } from 'node:http';

createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (
    req.url !== '/v1/chat/completions' ||
    !body.stream ||
    body.model !== '@cf/openai/gpt-oss-20b' ||
    !body.messages.at(-1).content.includes('ORANGE')
  ) {
    res.writeHead(400).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const delta of [{ role: 'assistant' }, { content: 'OR' }, { content: 'ANGE' }, {}]) {
    const chunk = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: delta.content || delta.role ? null : 'stop' }],
    };
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}).listen(4411, '127.0.0.1');
