import type { Layout, LayoutView } from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { key, type Project, type Request } from './channel.js';
import type { Tabs } from './inspector-tabs.js';
import { bindWrite, recoverIntent } from './intent.js';

type Options = {
  enabled: boolean;
  project: Project;
  generation: number;
  request: Request;
  tabs: Tabs;
  refresh?: () => void;
};

// Layout is a project-scoped presentation projection. It never contains
// drafts, credentials, model choices or an in-flight execution state.
export function useWorkbenchLayout({ enabled, project, generation, request, tabs, refresh }: Options) {
  const [loaded, setLoaded] = useState(false);
  const revision = useRef(0);
  const lastSaved = useRef('');
  const pending = useRef<{ revision: number; layout: Layout; signature: string } | undefined>(undefined);
  const loading = useRef(false);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const signature = JSON.stringify(tabs.serialize());

  useEffect(() => {
    if (!enabled || loading.current) return;
    loading.current = true;
    let live = true;
    void request<LayoutView>({ action: 'layout' })
      .then((view) => {
        if (!live || view.project !== project.id || view.trust !== project.trust || view.generation !== generation)
          throw Error('CONFLICT');
        revision.current = view.revision;
        if (view.layout) {
          tabsRef.current.restore(view.layout);
          lastSaved.current = JSON.stringify(view.layout);
        } else {
          tabsRef.current.markRestored();
          lastSaved.current = JSON.stringify(tabsRef.current.serialize());
        }
        if (live) setLoaded(true);
      })
      .catch(() => {
        if (!live) return;
        tabsRef.current.markRestored();
        setLoaded(true);
      })
      .finally(() => {
        loading.current = false;
      });
    return () => {
      live = false;
    };
  }, [enabled, generation, project.id, project.trust, request]);

  useEffect(() => {
    if (!enabled || !loaded || !tabsRef.current.restored.current) return;
    const layout = tabsRef.current.serialize();
    const encoded = JSON.stringify(layout);
    if (encoded === lastSaved.current) return;
    pending.current = { revision: revision.current, layout, signature: encoded };
    const timer = window.setTimeout(() => {
      const item = pending.current;
      if (!item) return;
      pending.current = undefined;
      const command = { action: 'setLayout' as const, key: key(), revision: item.revision, layout: item.layout };
      const binding = bindWrite({ id: project.id, trust: project.trust }, command);
      void request<LayoutView>(command)
        .then((view) => {
          if (view.project !== project.id || view.trust !== project.trust || view.generation !== generation)
            throw Error('CONFLICT');
          revision.current = view.revision;
          lastSaved.current = item.signature;
        })
        .catch(async () => {
          const receipt = await recoverIntent(request, command, binding).catch(() => undefined);
          if (receipt?.state === 'accepted' && receipt.revision !== undefined) {
            revision.current = receipt.revision;
            lastSaved.current = item.signature;
          } else refresh?.();
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [enabled, generation, loaded, project.id, project.trust, request, refresh, signature]);

  return { loaded };
}
