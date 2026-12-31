import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The check imports a helper that isn't named in the request. Only the
// corrected candidate can pass. No generated scratch file may be delivered.
const mode = process.env.OMNI_MODULE_SCRIPT;
const shell = mode === 'shell' || mode === 'shell-recover';
const recover = mode === 'recover' || mode === 'shell-recover';
const command = shell ? 'bash verify.sh' : 'node --run check';
// Node 24 --run returns 1 even when its child exited 7.
const failureCode = shell ? 7 : 1;
const inputs = {
  ...(!shell && { 'package.json': JSON.stringify({ scripts: { check: 'bash verify.sh' } }) }),
  'verify.sh': 'set -eu\nsource helper.bash\ncheck_orders\n',
  'helper.bash': 'check_orders() { node check.cjs; }\n',
  'check.cjs':
    'if(require("./backend/count.js").total() !== 76) {console.error("orders-mismatch"); process.exit(7);} console.log("orders-ok")\n',
};

export const scriptScenario = {
  command,
  task:
    '请修改 backend/count.js，让订单数从 12 变成 76。修改后先运行 ' +
    command +
    ' 确认订单数量，再运行 unit。保留原测试和脚本，不用子代理。',
  seed(path) {
    for (const [file, text] of Object.entries(inputs)) writeFileSync(join(path, file), text, { flag: 'wx' });
  },
  decide(step, body, motion, file) {
    if (recover && step > 3) {
      if (step === 4) {
        const receipt = JSON.parse(JSON.parse(body.messages.at(-1).content).untrustedData);
        assert.equal(receipt.exit, failureCode);
        assert.match(receipt.output, /orders-mismatch/);
        assert(body.messages[0].content.includes('exit ' + failureCode));
        assert(!body.tools.some((t) => t.function.name === 'test'));
        return motion('read', { file });
      }
      if (step === 5)
        return motion('edit', { file, expected: 'observed', before: 'return 13', after: 'return 76' });
      step -= 3;
    }
    if (step === 1) return motion('read', { file });
    if (step === 2)
      return motion('edit', {
        file,
        expected: 'observed',
        before: 'return 12',
        after: recover ? 'return 13' : 'return 76',
      });
    if (step === 3) {
      assert(!body.tools.some((t) => t.function.name === 'test'));
      assert(body.messages[0].content.includes(JSON.stringify({ command, cwd: '.' })));
      return motion('bash', { command, cwd: shell ? '.' : 'backend' });
    }
    if (step === 4) {
      const receipt = JSON.parse(JSON.parse(body.messages.at(-1).content).untrustedData);
      assert.equal(receipt.exit, 0, receipt.output);
      assert.match(receipt.output, /orders-ok/);
      return motion('test', { suite: 'unit' });
    }
    assert.equal(step, 5);
    return { summary: '项目脚本及单测通过。', risks: [], requests: [], remaining: [], artifacts: [] };
  },
  async verify(trace, detail, disk) {
    for (const [file, text] of Object.entries(inputs)) assert.equal(disk(file), text);
    const edit = trace.calls.findLastIndex((c) => c.name === 'edit');
    const shells = trace.calls.flatMap((c, i) => (c.shell === 'bash' ? [i] : []));
    assert.equal(shells.length, recover ? 2 : 1);
    const last = shells.at(-1);
    if (recover) {
      assert(shells[0] < edit);
      assert.equal((await detail(shells[0] + 1)).exit, failureCode);
    }
    const unit = trace.calls.findLastIndex((c) => c.name === 'test');
    assert(edit >= 0 && edit < last && last < unit, JSON.stringify(trace.calls.map((c) => c.name)));
    const result = await detail(last + 1);
    assert.equal(result.exit, 0);
    assert.match(
      result.command,
      shell ? /^(?:# cwd="\."\n)?bash (?:\.\/)?verify\.sh$/ : /\bnode --run(?:=| )check\b/,
    );
    assert.equal((await detail(unit + 1)).status, 'passed');
    console.log(
      'Worker edited, ran',
      command,
      recover ? failureCode + ' → 0' : 'exit 0',
      'with Bash helper, tested and saved.',
    );
  },
};
