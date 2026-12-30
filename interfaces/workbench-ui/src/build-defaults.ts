import type { BuildDefaults, BuildOptions } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { key, NotSent, type Request, type Snapshot } from './channel.js';
import { type AutoBuild, starterScope } from './build-preflight.js';
import type { usePreferences } from './preferences.js';

type State = AutoBuild['state'];

// One owner per open project, shared by both composers and settings. Poll
// observations only. A lost write can only be resolved by its original key.
export function useBuildDefaults(
  request: Request,
  enabled: boolean,
  snapshot: Snapshot | undefined,
  profile: ReturnType<typeof usePreferences>,
  refresh: () => void,
): AutoBuild {
  const [state, show] = useState<State>();
  const [revision, update] = useState(0);
  const attempted = useRef('');
  const check = useCallback(() => update((n) => n + 1), []);
  const busy = useEffectEvent(() => profile.busy);
  const prepare = useEffectEvent(async (stamp: string) => {
    await profile.write({ action: 'prepareBuild', key: key(), stamp });
    refresh();
  });
  const index = snapshot?.index;
  const model = snapshot?.model?.revision;
  // biome-ignore lint/correctness/useExhaustiveDependencies: model and receipt revisions invalidate the host projection.
  useEffect(() => {
    if (!enabled || index === undefined || profile.buildPending || profile.preparing) return;
    let stopped = false,
      mismatches = 0,
      timer: number | undefined;
    function later(ms: number) {
      if (!stopped) timer = window.setTimeout(observe, ms);
    }
    async function display(next: BuildDefaults) {
      if (stopped) return;
      if (next.state !== 'ready') {
        show(next.state === 'prepare' ? 'error' : next.state);
        // Installation can outlive a composer. Only the queued send expires.
        if (next.state === 'installing' || next.state === 'checking') later(2000);
        if (next.state === 'busy') later(5000);
        return;
      }
      const options = await request<BuildOptions>({ action: 'buildOptions' });
      if (stopped) return;
      // Another window may have changed the scope between reads. Never
      // spin forever or use options from a different revision.
      if (options.stamp !== next.stamp) return ++mismatches < 3 ? later(500) : show('error');
      show(starterScope(options) ? 'starter' : 'ready');
    }
    async function observe() {
      try {
        const next = await request<BuildDefaults>({ action: 'buildDefaults' });
        if (stopped) return;
        if (next.state === 'prepare') {
          if (busy()) {
            // A separate preference or budget receipt is unrelated to the
            // build scope, but it still prevents another write through the
            // shared receipt owner. Surface a review state once instead of
            // polling forever and misleadingly blocking the composer.
            if (profile.pending && !profile.buildPending) return show('review');
            return later(500);
          }
          if (attempted.current === next.stamp) return show('error');
          attempted.current = next.stamp;
          show('prepare');
          try {
            await prepare(next.stamp);
          } catch (error) {
            if (stopped) return;
            // A correlated refusal proves that this attempt was not sent.
            // Release the stamp for a later, explicit recheck. Unknown
            // outcomes remain fenced to prevent duplicate setup commands.
            if (error instanceof NotSent) {
              attempted.current = '';
              show('error');
              return;
            }
            // Another window may have installed the exact same defaults.
            // Look up the new state once, without issuing another write.
            const current = await request<BuildDefaults>({ action: 'buildDefaults' });
            await display(current);
            return;
          }
          if (!stopped) later(0);
          return;
        }
        await display(next);
      } catch {
        if (!stopped) show('error');
      }
    }
    void observe();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [request, enabled, index, model, revision, profile.epoch, profile.buildPending, profile.preparing]);
  async function rescan() {
    if (
      !enabled ||
      !snapshot ||
      profile.busy ||
      profile.buildPending ||
      state === 'busy' ||
      state === 'prepare' ||
      state === 'review'
    )
      return;
    show('prepare');
    try {
      await profile.write({ action: 'scan', key: key() });
      refresh();
      check();
    } catch {
      show('error');
    }
  }
  // A scan event can publish a new index before the original setup receipt.
  // Neither composer may use that new index as acknowledgement of the write.
  return {
    enabled,
    state: profile.buildPending ? 'review' : profile.preparing ? 'prepare' : state,
    check,
    checkReceipt: profile.buildPending ? profile.check : undefined,
    rescan,
  };
}
