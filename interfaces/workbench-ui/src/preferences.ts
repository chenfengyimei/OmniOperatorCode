import type { Preferences, WebCommand } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutoBuild } from './build-preflight.js';
import { key, NotSent, type Project, type Request } from './channel.js';
import { bindWrite, recoverIntent, type WriteBinding } from './intent.js';

type Change = Extract<
  WebCommand,
  {
    action:
      | 'configureBuild'
      | 'prepareBuild'
      | 'scan'
      | 'setPreferences'
      | 'setPersonalProfile'
      | 'setBudgetPolicy'
      | 'setBudget';
  }
>;
type Original = { action: Change['action']; key: string; binding: WriteBinding };

// Keep the receipt owner mounted across settings sections and dialog closes.
// A missing reply only permits another read of the same original key.
export function usePreferences(project: Project, request: Request, enabled: boolean) {
  const [value, set] = useState<Preferences>();
  const [problem, report] = useState('');
  const [writing, working] = useState<Change['action']>();
  const [pending, review] = useState(false);
  const [epoch, reload] = useState(0);
  const running = useRef(false);
  const original = useRef<Original | undefined>(undefined);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const read = useCallback(() => request<Preferences>({ action: 'preferences' }), [request]);
  const update = useCallback(
    (next: Preferences) => set((old) => (!old || old.revision <= next.revision ? next : old)),
    [],
  );
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    lifetime.current = controller;
    const sync = () => {
      if (document.hidden || running.current) return;
      void read().then(
        (next) => {
          if (!controller.signal.aborted) {
            update(next);
            report((current) => (current === 'UNAVAILABLE' ? '' : current));
          }
        },
        () => {
          if (!controller.signal.aborted) report('UNAVAILABLE');
        },
      );
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [enabled, read, update]);
  async function write(command?: Change) {
    if (!enabled || running.current || (command && original.current)) throw Error('REVIEW');
    running.current = true;
    working(command?.action ?? original.current?.action);
    const setup = command?.action === 'prepareBuild' ? lifetime.current?.signal : undefined;
    try {
      if (command) {
        original.current = { action: command.action, key: command.key, binding: bindWrite(project, command) };
        try {
          await request(command);
        } catch (error) {
          if (error instanceof NotSent) {
            original.current = undefined;
            throw error;
          }
        }
      }
      const prior = original.current;
      if (!prior) throw Error('REVIEW');
      const receipt = await recoverIntent(request, prior, prior.binding, setup).catch(() => undefined);
      if (!receipt) throw Error('REVIEW');
      original.current = undefined;
      if (receipt.state === 'declined') throw Error(receipt.reason ?? 'INVALID');
      return receipt;
    } finally {
      review(!!original.current);
      working(undefined);
      running.current = false;
    }
  }
  async function check() {
    if (running.current) return;
    report('');
    try {
      if (original.current) await write();
      update(await read());
    } catch (e) {
      report(e instanceof Error ? e.message : 'REVIEW');
    } finally {
      reload((n) => n + 1);
    }
  }
  async function change(updateFields: Partial<Omit<Preferences, 'revision'>>) {
    if (!value || running.current || original.current) return;
    report('');
    try {
      const receipt = await write({
        action: 'setPreferences',
        key: key(),
        ...value,
        ...updateFields,
      });
      const latest = await read();
      update(latest);
      if (latest.revision !== receipt.revision) report('CONFLICT');
    } catch (e) {
      report(e instanceof Error ? e.message : 'REVIEW');
      await read().then(update, () => {});
    }
  }
  return {
    enabled,
    value,
    problem,
    busy: !!writing || pending,
    preparing: writing === 'prepareBuild',
    change,
    write,
    check,
    pending,
    epoch,
  };
}
export type ProfileControls = ReturnType<typeof usePreferences> & {
  build: AutoBuild;
  workMode: boolean;
  routing: boolean;
  budgets: boolean;
};
