import { expect, it } from 'vitest';
import { fixtures } from '@omnioperator/testing';
import { openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { disk, proposal, spec } from './common.js';
import { options } from './system.js';

function project(messages = 2) {
  const home = disk();
  let now = 1000;
  const start = () =>
    openProject(options({ ...home, now: () => now, autonomous: false, capacity: { messages } }));
  const p = start();
  const arc = p.arcs(home.owner);
  for (const id of ['a', 'b'])
    arc.registerSubject(id, { id, kind: 'workstream', projectId: home.projectId, owner: id });
  const proposed = arc.proposeRelationship('propose', {
    source: 'a',
    target: 'b',
    types: ['collaboration'],
    direction: 'forward',
    scope: 'project',
    topics: [],
    obligations: [],
    contracts: [],
    from: 1,
    until: spec.deadline,
    policy: 'default',
  });
  const rel = arc.activateRelationship('activate', proposed.id, 1);
  const c = p.connect();
  const g = c.createGoal('goal', spec);
  p.commitPlan('plan', g.id, 1, 0, [proposal('b')]);
  const t = c.listTasks()[0];
  if (!t) throw Error('no task');
  const send = (key: string, until = spec.deadline) =>
    p.messages.send('a', key, {
      to: 'b',
      taskId: t.id,
      relationship: rel.id,
      body: 'private',
      mode: 'queue-only',
      references: [],
      until,
    });
  return {
    p,
    start,
    send,
    suspend: () => arc.suspendRelationship('suspend', rel.id, rel.revision),
    replan: () => p.commitPlan('replace', g.id, 1, 1, [proposal('b')]),
    advance: () => {
      now += 1000;
    },
  };
}
function transport(id: string, send = async (_id: string, _ttl: number) => 'kernel') {
  let acknowledgements = 0;
  const delivery = fixtures().Delivery;
  delivery.message = { ...delivery.message, id: 'kernel', key: id, body: { reference: id } };
  return {
    port: {
      send,
      async receive() {
        return {
          delivery,
          ack: async () => {
            acknowledgements++;
          },
        };
      },
    },
    acks: () => acknowledgements,
    delivery,
  };
}

it('concurrent delivery, later lookups and reopening use one receipt and respect the P09 lifetime', async () => {
  const { p, start, send } = project();
  let host = p;
  const seen: number[] = [];
  try {
    const id = send('post');
    const { port } = transport(id, async (_, ttl) => {
      seen.push(ttl);
      return 'kernel';
    });
    expect(await Promise.all([p.messages.deliver(id, port), p.messages.deliver(id, port)])).toEqual([
      'kernel',
      'kernel',
    ]);
    expect(await p.messages.deliver(id, port)).toBe('kernel');
    await p.close();
    host = start();
    expect(await host.messages.deliver(id, port)).toBe('kernel');
    expect((await host.messages.receive('b', port))?.body).toBe('private');
    expect(await host.messages.receive('b', port)).toBeUndefined();
    expect(seen).toEqual([86400000]);
  } finally {
    await host.close();
  }
});

it('a lost non-P09 reply cannot be resent via an arbitrary transport after restart', async () => {
  const { p, start, send } = project();
  let host = p;
  let attempts = 0;
  try {
    const id = send('post');
    const { port } = transport(id, async () => {
      attempts++;
      throw Error('lost');
    });
    await expect(p.messages.deliver(id, port)).rejects.toThrow('lost');
    await p.close();
    host = start();
    await expect(host.messages.deliver(id, port)).rejects.toThrow('REVIEW');
    expect(attempts).toBe(1);
  } finally {
    await host.close();
  }
});

it('a lost transport ack does not lose the only application delivery or repeat it after restart', async () => {
  const { p, start, send } = project();
  let host = p;
  try {
    const id = send('post');
    const { port, acks } = transport(id);
    await p.messages.deliver(id, port);
    const received = await p.messages.receive('b', {
      ...port,
      async receive() {
        const packet = await port.receive();
        return {
          ...packet,
          async ack() {
            throw Error('ack lost');
          },
        };
      },
    });
    expect(received?.body).toBe('private');
    await p.close();
    host = start();
    expect(await host.messages.receive('b', port)).toBeUndefined();
    expect(acks()).toBe(1);
    expect(control(host).health().pendingMessages).toEqual([]);
  } finally {
    await host.close();
  }
});

it.each(['relationship', 'plan', 'notice', 'expiry'] as const)(
  'an invalidated %s while sending never exposes the body and the matched packet can be acknowledged',
  async (why) => {
    const { p, send, suspend, replan, advance } = project(1);
    try {
      const id = send('post', 2000);
      const { port, acks } = transport(id, async () => {
        if (why === 'relationship') suspend();
        else if (why === 'plan') replan();
        else if (why === 'expiry') advance();
        else p.messages.revoke('a', 'cancel', id);
        return 'kernel';
      });
      const reason = why === 'plan' ? 'STALE' : 'REVOKED';
      await expect(p.messages.deliver(id, port)).rejects.toThrow(reason);
      await expect(p.messages.receive('b', port)).rejects.toThrow('REVOKED');
      expect(acks()).toBe(1);
      expect(control(p).health().pendingMessages).toEqual([]);
      expect(() => p.messages.consume('b', id, 'kernel')).toThrow();
    } finally {
      await p.close();
    }
  },
);

it('revoking the relationship after dispatch discards only a correctly addressed P09 packet', async () => {
  const { p, send, suspend } = project();
  try {
    const id = send('post');
    const { port, delivery, acks } = transport(id);
    await p.messages.deliver(id, port);
    suspend();
    expect(control(p).health().pendingMessages).toEqual([]);
    delivery.message.id = 'foreign';
    await expect(p.messages.receive('b', port)).rejects.toThrow('DENIED');
    delivery.message.id = 'kernel';
    await expect(p.messages.receive('a', port)).rejects.toThrow('DENIED');
    expect(acks()).toBe(0);
    await expect(p.messages.receive('b', port)).rejects.toThrow('REVOKED');
    expect(acks()).toBe(1);
  } finally {
    await p.close();
  }
});
it('consumed, revoked and expired notices release slots without clearing receipt history', async () => {
  const { p, send, advance } = project(1);
  try {
    const first = send('one');
    const { port } = transport(first);
    expect(() => send('two')).toThrow('LIMIT');
    await p.messages.deliver(first, port);
    expect(p.messages.consume('b', first, 'kernel')?.body).toBe('private');
    const second = send('two');
    p.messages.revoke('a', 'stop', second);
    send('three', 1500);
    advance();
    const id = send('four');
    expect(control(p).health().pendingMessages).toEqual([id]);
    expect(p.messages.consume('b', first, 'kernel')).toBeUndefined();
  } finally {
    await p.close();
  }
});
it('a queued notice cannot be consumed by supplying an absent receipt or extra fields', async () => {
  const { p, send } = project();
  try {
    const id = send('post');
    expect(() => p.messages.consume('b', id, undefined as unknown as string)).toThrow('DENIED');
    const { port, delivery, acks } = transport(id);
    await p.messages.deliver(id, port);
    delivery.message.body = { reference: id, extra: true };
    await expect(p.messages.receive('b', port)).rejects.toThrow('DENIED');
    expect(acks()).toBe(0);
    expect(p.messages.consume('b', id, 'kernel')?.body).toBe('private');
  } finally {
    await p.close();
  }
});
