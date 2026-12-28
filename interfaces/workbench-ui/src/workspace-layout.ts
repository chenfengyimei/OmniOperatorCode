import type { Layout, LayoutView } from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { type Bookmark, key, type Project, type Request } from './channel.ts';
import type { Tabs } from './inspector-tabs.js';
import { bindWrite, recoverIntent } from './intent.ts';
import type { Location } from './navigation.js';
import { encodeDesk } from './workspace-model.ts';

type Owner = { project: Project; generation: number; request: Request };
type Options = Owner & {
  restoreHome: boolean;
  bookmarks: Map<string, Bookmark>;
  reading: boolean;
  enabled: boolean;
  tabs: Tabs;
  view: Location;
  collapsed: boolean;
  navigate: (view: Location, replace: boolean) => void;
  hide: (value: boolean) => void;
  editing: () => boolean;
  failed: () => void;
};
function revisionOf({ project, generation }: Owner, view: LayoutView) {
  if (
    view.project !== project.id ||
    view.trust !== project.trust ||
    view.generation !== generation ||
    !Number.isSafeInteger(view.revision) ||
    view.revision < 0
  )
    throw Error('CONFLICT');
  return view.revision;
}
// Only a confirmed write advances the base. Collapse changes made while a
// write is running into the most recent snapshot, including an undo to A
// while B is in flight. A conflict or an unknown outcome stops the writer.
export function layoutWriter(owner: Owner, revision: number, saved: string, failed: () => void) {
  let pending: Layout | undefined,
    running = false,
    stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { request, project } = owner;
  async function flush() {
    clearTimeout(timer);
    if (running || stopped) return;
    running = true;
    try {
      while (pending) {
        const layout = pending;
        pending = undefined;
        const signature = JSON.stringify(layout);
        if (signature === saved) continue;
        const command = { action: 'setLayout' as const, key: key(), revision, layout };
        const binding = bindWrite(project, command);
        const result = await request<LayoutView>(command)
          .then((view) => revisionOf(owner, view))
          .catch(async () => {
            const receipt = await recoverIntent(request, command, binding);
            return receipt?.state === 'accepted' ? receipt.revision : undefined;
          });
        if (result !== revision + 1) throw Error('CONFLICT');
        revision = result;
        saved = signature;
      }
    } catch {
      stopped = true;
      failed();
    } finally {
      running = false;
    }
  }
  return {
    flush,
    queue(layout: Layout) {
      if (stopped) return;
      pending = layout;
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 120);
    },
  };
}

export function useWorkbenchLayout(options: Options) {
  const { enabled, project, generation, request, tabs, view, collapsed } = options;
  const [loaded, ready] = useState(!enabled);
  const writer = useRef<ReturnType<typeof layoutWriter> | undefined>(undefined);
  const latest = useRef(options);
  latest.current = options;
  const layout = encodeDesk(
    tabs.desk,
    view.session,
    !!view.panel,
    collapsed,
    options.bookmarks.get(view.session),
    options.reading,
  );
  const signature = JSON.stringify(layout);
  // ProjectView is keyed by project, trust and generation. A slow initial read
  // must not replace edits, navigation or a deep link made in the meantime.
  useEffect(() => {
    if (!enabled) return;
    const owner = { project, generation, request };
    const first = latest.current;
    let live = true;
    const failed = () => {
      if (live) latest.current.failed();
    };
    void request<LayoutView>({ action: 'layout' })
      .then((result) => {
        if (!live) return;
        const revision = revisionOf(owner, result);
        const now = latest.current;
        const target = now.view;
        const saved = result.layout;
        if (
          saved &&
          first.tabs.desk === now.tabs.desk &&
          first.collapsed === now.collapsed &&
          !now.tabs.edited() &&
          !now.editing()
        ) {
          const primary = now.tabs.restore(saved);
          if (
            now.reading &&
            primary?.session &&
            primary.bookmark &&
            // A Worker or diff deep link only targets that pane, not Main.
            (!target.run || (!!target.panel && target.panel !== 'tabs')) &&
            (target.session === primary.session || (first.restoreHome && !target.session)) &&
            !now.bookmarks.has(primary.session)
          )
            now.bookmarks.set(primary.session, primary.bookmark);
          now.hide(saved.collapsed ?? false);
          if (
            first.restoreHome &&
            target.page === 'chat' &&
            !target.session &&
            !target.panel &&
            // A Worker or diff deep link only targets that pane, not Main.
            (!target.run || (!!target.panel && target.panel !== 'tabs')) &&
            !first.view.session &&
            !first.view.panel &&
            first.view.page === 'chat'
          ) {
            const session =
              saved.groups.flatMap((g) => g.tabs).find((t) => t.kind === 'primary')?.session ?? '';
            if (session || saved.visible !== false)
              now.navigate({ ...target, session, panel: saved.visible === false ? undefined : 'tabs' }, true);
          }
        }
        const baseline =
          saved ?? encodeDesk(first.tabs.desk, first.view.session, !!first.view.panel, first.collapsed);
        writer.current = layoutWriter(owner, revision, JSON.stringify(baseline), failed);
      })
      .catch(failed)
      .finally(() => {
        if (live) ready(true);
      });
    const flush = () => {
      void writer.current?.flush();
    };
    document.addEventListener('visibilitychange', flush);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', flush);
      flush();
      writer.current = undefined;
    };
  }, [enabled, generation, project, request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature excludes local editor state.
  useEffect(() => {
    if (loaded && enabled && view.page === 'chat') writer.current?.queue(layout);
  }, [enabled, loaded, signature, view.page]);
  return {
    loaded,
    flushLayout: () => {
      void writer.current?.flush();
    },
  };
}
