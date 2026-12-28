import { it, expect } from 'vitest';
import { createKernel } from '@omnioperator/composition';
import { ManualClock, TestBackend, fixtures, testOptions, testClient, unwrap } from '@omnioperator/testing';
import { openProject } from '@omnioperator/owa-composition';
import { channel } from '@omnioperator/owa-adapters';
import { options } from './system.js';
import { spec, proposal } from './common.js';
it('F10 F13 P09 delivers only references, lost send and ack replies retain one consumer effect', async () => {
  const clock = new ManualClock(),
    kernel = createKernel({ ...testOptions(new TestBackend(), clock), instance: { ackMs: 20 } });
  unwrap(await kernel.start());
  const p = openProject(options({ now: () => clock.sample().wallMs, autonomous: false }));
  try {
    const client = p.connect(),
      goal = client.createGoal('goal', spec);
    p.commitPlan('plan', goal.id, 1, 0, [proposal('b')]);
    const t = client.listTasks()[0];
    if (!t) throw Error();
    const arc = p.arcs('alice');
    for (const id of ['a', 'b'])
      arc.registerSubject(id, { id, kind: 'workstream', owner: id, projectId: 'project' });
    const r = arc.proposeRelationship('link', {
      source: 'a',
      target: 'b',
      types: ['collaboration'],
      scope: 'project',
      direction: 'forward',
      contracts: [],
      topics: [],
      obligations: [],
      from: 1,
      until: 4000,
      policy: 'default',
    });
    arc.activateRelationship('enable', r.id, 1);
    const api = unwrap(kernel.management()),
      admin = unwrap(api.admin('grants', 'lab'));
    const { sender, recipient, channel: name } = fixtures().Message;
    const left = await testClient(api),
      right = await testClient(api, recipient);
    const send = unwrap(
      await api.grant(admin, {
        action: 'send',
        subject: sender,
        peer: recipient,
        targetId: name,
        approval: false,
        until: 5000,
      }),
    );
    const receive = unwrap(
      await api.grant(admin, {
        action: 'receive',
        subject: recipient,
        peer: sender,
        targetId: name,
        approval: false,
        until: 5000,
      }),
    );
    const port = channel(left, right, send.id, receive.id, recipient, name);
    const id = p.messages.send('a', 'post', {
      to: 'b',
      relationship: r.id,
      taskId: t.id,
      body: 'confidential sample',
      references: [],
      mode: 'queue-only',
      until: 2000,
    });
    const other = channel(left, right, send.id, receive.id, recipient, 'other');
    await expect(p.messages.deliver(id, { ...port, receive: other.receive })).rejects.toThrow('DENIED');
    expect(await port.receive()).toBeUndefined();
    await expect(
      p.messages.deliver(id, {
        ...port,
        async send(key, ttl) {
          await port.send(key, ttl);
          throw Error('lost');
        },
      }),
    ).rejects.toThrow('lost');
    clock.advance(10);
    await expect(p.messages.deliver(id, other)).rejects.toThrow('REVIEW');
    await expect(p.messages.deliver(id, { ...port, send: async () => 'forged' })).rejects.toThrow('REVIEW');
    const message = await p.messages.deliver(id, port);
    const first = await port.receive();
    expect(first?.delivery.message.body).toEqual({ reference: id });
    expect(p.messages.consume('b', id, message)?.body).toBe('confidential sample');
    clock.advance(21);
    expect(await p.messages.receive('b', port)).toBeUndefined();
    expect(unwrap(await left.messageStatus(message))).toMatchObject({ state: 'acked', number: 2 });
  } finally {
    await p.close();
    unwrap(await kernel.close());
  }
});
