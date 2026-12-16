// Opt-in N198 test fixture only. The service files run under the normal
// registered developer tools inside the dedicated, offline execution guest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { source } from '../tests/engineering/stdio-fixture.ts';

export async function extensionLab(pkg, dir, https, cancel = false) {
  const { skillDigest } = await pkg('ex-core');
  const { hash } = await pkg('cp-core');
  const instructions = 'Discuss the selected interface.';
  const skill = [
    [
      'skills/sample/SKILL.json',
      JSON.stringify({
        name: 'sample',
        description: 'notes',
        version: '1.0.0',
        content: skillDigest(instructions),
        capabilities: ['read'],
        resources: [],
      }),
    ],
    ['skills/sample/SKILL.md', instructions],
  ];
  const service = [['services/echo.mjs', source]];
  const entry = 'packages/check/serve.sh';
  const files = Object.fromEntries([
    ...skill,
    ...service,
    [
      entry,
      [
        'set -eu',
        'test -t 0 && test -t 1 || exit 1',
        // WF47. The raw PTY stream must stay behind the observation port.
        "printf '\\033[32mWF47-PTY-ONLY\\033[0m\\r\\n'",
        '/usr/bin/node packages/check/check.cjs',
        'printf verified > index.html',
        'exec /usr/bin/python3 -I -m http.server 17892 --bind 127.0.0.1',
        '',
      ].join('\n'),
    ],
  ]);
  const tls = https
    ? await (await import('../tests/product/https-fixture.ts')).httpsFixture(dir, cancel ? 'wait' : 'normal')
    : undefined;
  const kind = tls ? 'https' : 'stdio';
  const received = new Set();
  return {
    files,
    kind,
    cancelledQuery: cancel ? tls : undefined,
    environment(project) {
      return {
        ...(tls ? { https: tls.route } : {}),
        extensions: [
          { id: 'sample', project, kind: 'skill', revision: 1, enabled: true, digest: hash(skill) },
          {
            id: 'echo',
            project,
            kind,
            revision: 1,
            enabled: true,
            digest: hash(tls ? [service, tls.route] : service),
          },
        ],
        terminal: { entry, port: 17892, body: createHash('sha256').update('verified').digest('hex') },
      };
    },
    // Track real structured tool feedback at the loopback model. Never
    // treat the declarations or an assistant's final text as proof.
    observe(index, last) {
      if ((index !== 2 && index !== 3) || last?.role !== 'tool') return;
      const result = JSON.parse(last.content);
      if (index === 2 && JSON.stringify(result.untrustedData ?? '').includes(instructions))
        received.add('skill');
      if (index === 3 && result.untrustedData === (tls ? 'verified-hello' : 'hello')) received.add('echo');
    },
    verify() {
      assert.deepEqual([...received], ['skill', 'echo']);
      if (tls)
        assert.deepEqual(tls.seen, [
          'initialize',
          'notifications/initialized',
          'tools/list',
          'tools/call',
          'delete',
        ]);
      return { modelFeedback: [...received], ...(tls ? { mcpMethods: tls.seen } : {}) };
    },
    close() {
      tls?.close();
    },
  };
}
