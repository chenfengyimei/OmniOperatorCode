import type { BuildDefaults } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { key, type Request, type Snapshot } from './channel.js';
import type { AutoBuild } from './build-preflight.js';
import type { usePreferences } from './preferences.js';

type State = AutoBuild['state'];

// One owner per open project, shared by both composers and settings. Poll
// observations only. A lost write can only be resolved by its original key.
export function useBuildDefaults(
  request: Request,
  active: boolean,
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
    if (!active || index === undefined || profile.pending) return;
    let stopped = false,
      timer: number | undefined;
    function later(ms: number) {
      if (!stopped) timer = window.setTimeout(observe, ms);
    }
    async function observe() {
      try {
        const next = await request<BuildDefaults>({ action: 'buildDefaults' });
        if (stopped) return;
        if (next.state === 'prepare') {
          if (busy()) return later(500);
          if (attempted.current === next.stamp) return show('error');
          attempted.current = next.stamp;
          show('prepare');
          try {
            await prepare(next.stamp);
          } catch {
            // Another window may have installed the exact same defaults.
            // Look up the new state once, without issuing another write.
            const current = await request<BuildDefaults>({ action: 'buildDefaults' });
            if (!stopped) show(current.state === 'prepare' ? 'error' : current.state);
            return;
          }
          if (!stopped) later(0);
          return;
        }
        show(next.state);
        if (next.state === 'installing' || next.state === 'checking') later(2000);
        if (next.state === 'busy') later(5000);
      } catch {
        if (!stopped) show('error');
      }
    }
    void observe();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [request, active, index, model, revision, profile.epoch, profile.pending]);
  async function rescan() {
    if (!active || state !== 'empty' || profile.busy) return;
    show('prepare');
    try {
      await profile.write({ action: 'scan', key: key() });
      refresh();
      check();
    } catch {
      show('error');
    }
  }
  return { state: profile.pending ? 'review' : state, check, rescan };
}
