import { scenario } from './owa-lab.mjs';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import { go } from '@omnioperator/rt-providers';
import { codeOf } from '@omnioperator/rt-contracts';
const ceiling = Number(process.env.OMNI_LAB_COST_MICROS);
const key = process.env.OPENCODE_GO_API_KEY;
if (process.env.CI || !key || !Number.isSafeInteger(ceiling) || ceiling < 8 || ceiling > 32000) {
  console.log('UNTESTED: explicit local credential and positive OMNI_LAB_COST_MICROS (max 32000) required');
  process.exitCode = 2;
} else {
  let count = 0,
    held = 0;
  const receipts = [];
  function model(project, session, agent) {
    const src = goSession({ project, agent, session }, () => key);
    return {
      model: src.model,
      async *stream(request, signal) {
        if (count >= 8 || held + 4000 > 32000 || request.maxTokens > 2048 || request.tools.length)
          throw Error('BUDGET');
        count++;
        held += 4000;
        const row = { agent, tokens: 'unknown' };
        receipts.push(row);
        try {
          for await (const f of src.stream(request, signal)) {
            if (f.kind === 'usage') {
              row.tokens = f.usage.input + f.usage.output;
              if (row.tokens > 4000) held = 32000;
            }
            yield f;
          }
        } catch (e) {
          row.error = codeOf(e);
          throw e;
        }
      },
    };
  }
  try {
    const result = await scenario(model, go.model, ceiling);
    console.log(JSON.stringify({ model: go.model, count, receipts, result, ok: true }));
  } catch (e) {
    console.log(JSON.stringify({ model: go.model, count, receipts, ok: false, code: codeOf(e) }));
    process.exitCode = 1;
  }
}
