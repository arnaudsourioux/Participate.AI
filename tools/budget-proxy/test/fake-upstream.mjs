// Minimal fake of the Anthropic Messages API for tests.
// state.mode: ok | error | no-usage | garbage (200 with a non-JSON body) | cut (stream cut) | no-stop (stream ends
// without message_stop) | hang (stream stops sending after the first events). state.answerModel overrides the model.
import http from 'node:http';

export async function startFakeUpstream() {
  const state = { requests: [], mode: 'ok', usage: { input_tokens: 10, output_tokens: 5 }, delayMs: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    state.requests.push({ url: req.url, headers: req.headers, body });
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (req.url === '/v1/messages/count_tokens') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: 3 }));
    }
    if (state.mode === 'error') {
      res.writeHead(529, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }));
    }
    const msg = { id: 'msg_1', type: 'message', role: 'assistant', model: state.answerModel || body.model, content: [{ type: 'text', text: 'hi' }] };
    if (state.mode === 'garbage') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"truncated');
    }
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(state.mode === 'no-usage' ? msg : { ...msg, usage: state.usage }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { ...msg, content: [], usage: { ...state.usage, output_tokens: 1 } } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hi' } });
    if (state.mode === 'cut') { await new Promise((r) => setTimeout(r, 20)); return res.socket.destroy(); }
    if (state.mode === 'hang') { res.on('close', () => { state.upstreamClosed = true; }); return; }
    ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: state.usage.output_tokens } });
    if (state.mode !== 'no-stop') ev('message_stop', {});
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
