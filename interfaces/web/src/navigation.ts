import { useCallback, useEffect, useState } from 'react';
import { type Project, uuid } from './channel.js';

const paths = {
  board: 'board',
  activity: 'activity',
  execution: 'execution',
  tree: 'tree',
  agents: 'agents',
  results: 'results',
  team: 'team',
  chat: 'c',
  files: 'source',
  approval: 'inbox',
  collaboration: 'arcs',
  recovery: 'recovery',
  health: 'health',
  intervention: 'intervention',
} as const;
export type Page = keyof typeof paths;
export function isPage(page: string): page is Page {
  return Object.hasOwn(paths, page);
}
export type View = 'changes' | 'tasks' | 'evidence' | 'worker';
export type Location = {
  session: string;
  page: Page;
  point?: string | undefined;
  panel: View | 'tabs' | undefined;
  run: string;
};
export const home: Location = { page: 'chat', session: '', panel: undefined, run: '' };
function revision(value: string | undefined) {
  return !!value && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647;
}

// The fragment is a read locator, never a source of scope or a command.
export function projectPath(project: Project) {
  return '#/p/' + project.id + '/' + project.trust;
}
export function pathFor(project: Project, generation: number, view: Location) {
  const base = [projectPath(project), generation, paths[view.page], view.session || 'new'];
  if ((view.page === 'files' || view.page === 'collaboration') && view.point) base.push('at', view.point);
  if (view.panel) base.push(view.panel, view.run || 'none');
  else if (view.run) base.push('closed', view.run);
  return base.join('/');
}
export function locate(hash: string, projects: Project[], start: 'board' | 'chat') {
  if (hash.length > 200) return;
  const [prefix, kind, id, trust, generation, slug, conversation, ...tail] = hash.split('/');
  const point = tail[0] === 'at' ? tail[1] : undefined;
  if (point && !uuid.test(point)) return;
  const [inspector, run] = point ? tail.slice(2) : tail;
  const project = !hash ? projects[0] : projects.find((p) => p.id === id && String(p.trust) === trust);
  if (!project || !uuid.test(project.id)) return;
  if (!hash || hash === projectPath(project))
    return { project, generation: 0, view: { ...home, page: start } };
  const page = (Object.keys(paths) as Page[]).find((k) => paths[k] === slug);
  if (prefix !== '#' || kind !== 'p' || !revision(generation) || !page || !conversation) return;
  if (conversation !== 'new' && !uuid.test(conversation)) return;
  if (
    inspector !== undefined &&
    inspector !== 'tabs' &&
    inspector !== 'changes' &&
    inspector !== 'tasks' &&
    inspector !== 'worker' &&
    inspector !== 'evidence' &&
    inspector !== 'closed'
  )
    return;
  if (run && run !== 'none' && (!uuid.test(run) || conversation === 'new')) return;
  if (inspector === 'worker' && (page !== 'chat' || !run || run === 'none')) return;
  const view: Location = {
    page,
    point,
    session: conversation === 'new' ? '' : conversation,
    panel: inspector && inspector !== 'closed' ? inspector : undefined,
    run: run && run !== 'none' ? run : '',
  };
  if (pathFor(project, Number(generation), view) !== hash) return;
  return { project, generation: Number(generation), view };
}

export function useAddress() {
  const [hash, update] = useState(location.hash);
  useEffect(() => {
    const read = () => update(location.hash);
    window.addEventListener('popstate', read);
    window.addEventListener('hashchange', read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener('hashchange', read);
    };
  }, []);
  const write = useCallback((next: string, replace = false) => {
    if (location.hash !== next) {
      if (replace) history.replaceState(null, '', next || '/');
      else history.pushState(null, '', next);
    }
    update(next);
  }, []);
  return { hash, write };
}
