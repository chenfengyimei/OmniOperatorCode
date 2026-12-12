// Explicit synthetic compatibility check. Never include the credential or model text in output.
import { randomUUID } from 'node:crypto';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import { go } from '@omnioperator/rt-providers';
import { gateway } from '@omnioperator/rt-gateway';
import { codeOf, ensure } from '@omnioperator/rt-contracts';
if (process.env.CI || !process.env.OPENCODE_GO_API_KEY) {
  console.log('UNTESTED: requires a replacement OPENCODE_GO_API_KEY outside CI');
  process.exitCode = 2;
} else {
  const id = randomUUID();
  const usage = [];
  let requests = 0;
  const tool = {
    name: 'echo_check',
    description: 'Return the synthetic verification status.',
    parameters: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
  };
  async function send(stream, messages, tools = []) {
    ensure(++requests <= 4 && JSON.stringify(messages).length < 4096, 'BUDGET');
    const m = gateway(
      goSession(
        { project: 'synthetic', agent: 'runtime', session: tools.length ? id : randomUUID() },
        () => process.env.OPENCODE_GO_API_KEY,
        stream,
      ),
      { binding: 'go-test', allow: (r) => r.model === go.model },
    );
    const d = await m.decide(
      { model: go.model, messages, tools, maxTokens: 256 },
      AbortSignal.timeout(27000),
    );
    usage.push(d.usage ?? 'unknown');
    return d.message;
  }
  try {
    for (const stream of [false, true])
      ensure((await send(stream, [{ role: 'user', content: 'Answer with only OK.' }])).content.trim());
    const question = {
      role: 'user',
      content: 'Call echo_check exactly once with {}. Then report the returned status.',
    };
    const result = await send(true, [question], [tool]);
    const call = result.calls?.[0];
    ensure(call?.name === tool.name && result.calls.length === 1 && /^\s*\{\s*\}\s*$/.test(call.arguments));
    const end = await send(
      true,
      [question, result, { role: 'tool', callId: call.id, content: '{"status":"verified"}' }],
      [tool],
    );
    ensure(!end.calls && end.content.toLowerCase().includes('verified'));
    console.log(JSON.stringify({ model: go.model, requests, usage, ok: true }));
  } catch (e) {
    console.log(JSON.stringify({ model: go.model, requests, usage, ok: false, code: codeOf(e) }));
    process.exitCode = 1;
  }
}
