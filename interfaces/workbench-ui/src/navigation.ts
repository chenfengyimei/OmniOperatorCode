import { useCallback, useEffect, useState } from 'react';
export {
  type Location,
  type RoutePage as Page,
  type View,
  home,
  isPage,
  locate,
  pathFor,
  projectPath,
} from '@omnioperator/workbench-client';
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
