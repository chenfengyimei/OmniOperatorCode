import { randomUUID } from 'node:crypto';
import { createModelHost, bindProvider, assemble } from '@omnioperator/md-providers';
import { go } from '@omnioperator/rt-providers';
import { codeOf } from '@omnioperator/rt-contracts';
import { openTree, must } from '@omnioperator/cp-core';

const maxCost = Number(process.env.OMNI_LAB_COST_MICROS);
const rate = Number(process.env.OMNI_LAB_MAX_RATE_MICROS);
const repairs = process.env.OMNI_LAB_REPAIRS === '1' ? 1 : 2;
const key = process.env.OPENCODE_GO_API_KEY;
if (process.env.CI || !key || ![maxCost, rate].every((n) => Number.isSafeInteger(n) && n > 0)) {
  console.log('UNTESTED · local credential, approved cost and conservative per-million rate required');
  process.exitCode = 2;
} else {
  const project = 'synthetic',
    provider = 'go',
    session = randomUUID();
  const model = go.model;
  const host = createModelHost(
    {
      project,
      providers: [provider],
      state: 'active',
      maxCost,
      maxTokens: 48000,
      maxRequests: 12,
      expires: Date.now() + 120000,
    },
    Date.now,
  );
  let ok = false,
    code,
    stage = 'binding',
    attempts = 0;
  try {
    host.registerProvider({
      provider: {
        id: provider,
        protocol: 'chat',
        endpoint: go.base,
        revision: 1,
        credentialRef: 'go',
        enabled: true,
        local: false,
      },
      model: {
        provider,
        model,
        priceVersion: '1.0.0',
        features: ['tools'],
        context: 48000,
        maxOutput: 2048,
        status: 'verified',
        privacy: 'approved',
      },
      price: {
        provider,
        model,
        currency: 'usd',
        version: '1.0.0',
        input: rate,
        cached: rate,
        output: rate,
        cacheWrite: rate,
      },
    });
    const binding = host.createBinding(
      {
        id: 'repair',
        project,
        role: 'developer',
        required: ['tools'],
        external: true,
        maxOutput: 2048,
        providers: [provider],
        models: [model],
      },
      2048,
    );
    const source = bindProvider(binding, {
      project,
      agent: 'developer',
      session,
      credential: () => key,
      allow: (r) => r.model === model && r.tools.every((t) => t.name === 'replace_operator'),
    });
    const path = 'math.ts',
      original = 'export const sum=(a:number,b:number)=>a-b;';
    const tree = openTree('synthetic', 'worker', [[path, original]], () => true);
    const tools = [
      {
        name: 'replace_operator',
        description: 'Replace the binary operator in sum, then report the result.',
        parameters: JSON.stringify({
          type: 'object',
          additionalProperties: false,
          properties: { operator: { type: 'string', enum: ['+', '*', '/'] } },
          required: ['operator'],
        }),
      },
    ];
    const messages = [
      {
        role: 'user',
        content:
          'Fix this synthetic addition function by calling replace_operator once. When the tool returns verified, your entire final answer must be exactly VERIFIED (no punctuation, formatting, or explanation). Code: ' +
          original,
      },
    ];
    const signal = AbortSignal.timeout(110000);
    const send = async (available = tools) =>
      (await assemble(source, { model, messages, tools: available, maxTokens: 2048 }, signal)).message;
    for (; attempts < repairs; ) {
      attempts++;
      stage = 'planning';
      const response = await send(),
        call = response.calls?.[0];
      stage = 'arguments';
      must(
        call?.name === 'replace_operator' &&
          response.calls.length === 1 &&
          /^\s*\{\s*"operator"\s*:\s*"[+*/]"\s*\}\s*$/u.test(call.arguments),
      );
      const op = JSON.parse(call.arguments).operator,
        expected = tree.observe(path).digest;
      const edits = [{ kind: 'edit', value: { path, expected, before: 'a-b', after: 'a' + op + 'b' } }];
      stage = 'patch';
      const proposal = tree.preview('attempt' + attempts, edits);
      const verified = proposal.files[0][1] === original.replace('a-b', 'a+b');
      messages.push(response, {
        role: 'tool',
        callId: call.id,
        content: verified ? 'verified' : 'failed; retry addition',
      });
      if (!verified) continue;
      tree.commit('attempt' + attempts, edits, 1, proposal.digest);
      must(tree.observe(path).digest !== expected);
      stage = 'feedback';
      const final = await send([]);
      stage = 'final-answer';
      must(!final.calls?.length && final.content?.trim().toUpperCase() === 'VERIFIED');
      stage = 'verified';
      ok = true;
      break;
    }
    must(ok);
  } catch (e) {
    code = codeOf(e);
    process.exitCode = 1;
  } finally {
    const usage = host.getUsage();
    console.log(JSON.stringify({ model, requests: usage.length, attempts, stage, ok, code, usage }));
    host.close();
  }
}
