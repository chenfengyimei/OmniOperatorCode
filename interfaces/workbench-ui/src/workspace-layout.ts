import type { Layout, LayoutView } from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { type Bookmark, key, type Project, type Request } from './channel.ts';
import type { Tabs } from './inspector-tabs.js';
import { bindWrite, recoverIntent } from './intent.ts';
import type { Location } from './navigation.js';
import { encodeDesk } from './workspace-model.ts';

type Owner = { project: Project; generation: number; request: Request };
type Options = Owner & {
  saves: Map<string, Promise<void>>;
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
    running: Promise<void> | undefined,
    stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { request, project } = owner;
  async function flush() {
    clearTimeout(timer);
    while (running) await running;
    if (!pending || stopped) return;
    running = drain();
    try {
      await running;
    } finally {
      running = undefined;
    }
  }
  async function drain() {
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
      pending = undefined;
      stopped = true;
      failed();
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
  const { enabled, project, generation, request, tabs, view, collapsed, saves } = options;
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
    const scope = JSON.stringify([project.id, project.trust, generation]);
    const controller = new AbortController();
    let live = true;
    const failed = () => {
      if (live) latest.current.failed();
    };
    const read = async () => {
      // A different project opens immediately. Only a return to the same
      // binding waits for its previous writer and original receipt lookup.
      const pending = saves.get(scope);
      if (pending) await pending;
      if (!live) return;
      const result = await request<LayoutView>({ action: 'layout' }, controller.signal);
      if (!live) return;
      const revision = revisionOf(owner, result);
      const now = latest.current;
      const target = now.view;
      const saved = result.layout;
      if (saved && first.tabs.desk === now.tabs.desk && !now.tabs.edited()) {
        const primary = now.tabs.restore(saved);
        const atHome =
          first.restoreHome &&
          first.view.page === 'chat' &&
          !first.view.session &&
          !first.view.panel &&
          !first.view.run &&
          target.page === 'chat' &&
          !target.session &&
          !target.panel &&
          !target.run &&
          !now.editing();
        if (
          now.reading &&
          primary?.session &&
          primary.bookmark &&
          // A Worker or diff deep link only targets that pane, not Main.
          (!target.run || (!!target.panel && target.panel !== 'tabs')) &&
          (target.session === primary.session || atHome) &&
          !now.bookmarks.has(primary.session)
        )
          now.bookmarks.set(primary.session, primary.bookmark);
        if (first.collapsed === now.collapsed) now.hide(saved.collapsed ?? false);
        if (atHome) {
          const session = primary?.session ?? '';
          if (session || saved.visible !== false)
            now.navigate({ ...target, session, panel: saved.visible === false ? undefined : 'tabs' }, true);
        }
      }
      const baseline =
        saved ?? encodeDesk(first.tabs.desk, first.view.session, !!first.view.panel, first.collapsed);
      writer.current = layoutWriter(owner, revision, JSON.stringify(baseline), failed);
    };
    void read()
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
      controller.abort();
      const pending = writer.current?.flush();
      writer.current = undefined;
      if (pending) {
        saves.set(scope, pending);
        void pending.finally(() => {
          if (saves.get(scope) === pending) saves.delete(scope);
        });
      }
    };
  }, [enabled, generation, project, request, saves]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature excludes local editor state.
  useEffect(() => {
    if (loaded && enabled && view.page === 'chat') writer.current?.queue(layout);
  }, [enabled, loaded, signature, view.page]);
  return loaded;
}
