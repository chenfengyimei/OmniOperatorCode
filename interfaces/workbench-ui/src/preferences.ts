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
  const [pendingAction, setPendingAction] = useState<Change['action']>();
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
    const action = command?.action ?? original.current?.action;
    // Keep the complete automatic setup cycle inside the composer queue's
    // 120-second lifetime. The initial prepare request and receipt recovery
    // share this absolute deadline. A late or unknown write remains pending
    // for the original key and is never repeated.
    const setupStarted = Date.now();
    const setupDeadline = action === 'prepareBuild' ? setupStarted + 115000 : undefined;
    const lifetimeSignal = action === 'prepareBuild' ? lifetime.current?.signal : undefined;
    const setupTimeout =
      setupDeadline !== undefined ? AbortSignal.timeout(setupDeadline - setupStarted) : undefined;
    const setup =
      lifetimeSignal && setupTimeout
        ? AbortSignal.any([lifetimeSignal, setupTimeout])
        : (lifetimeSignal ?? setupTimeout);
    try {
      if (command) {
        original.current = { action: command.action, key: command.key, binding: bindWrite(project, command) };
        try {
          await request(command, setup);
        } catch (error) {
          if (error instanceof NotSent) {
            original.current = undefined;
            throw error;
          }
        }
      }
      const prior = original.current;
      if (!prior) throw Error('REVIEW');
      const receipt = await recoverIntent(request, prior, prior.binding, setup, setupDeadline).catch(
        () => undefined,
      );
      if (!receipt) throw Error('REVIEW');
      original.current = undefined;
      // The host has positively recorded a refusal, so no write was sent for
      // this intent. Keep the normal NotSent classification so callers can
      // offer an explicit retry without confusing it with an unknown write.
      if (receipt.state === 'declined') throw new NotSent(receipt.reason ?? 'INVALID');
      return receipt;
    } finally {
      const unresolved = original.current;
      review(!!unresolved);
      setPendingAction(unresolved?.action);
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
    // An unresolved profile or budget write must remain visible in Settings,
    // but it does not invalidate an already-ready build environment. Only an
    // unresolved build command can fence automatic setup and its composer.
    buildPending:
      pendingAction === 'configureBuild' || pendingAction === 'prepareBuild' || pendingAction === 'scan',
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
  unlimitedBudget: boolean;
};
