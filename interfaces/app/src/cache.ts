import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type OfflineProject, validateOfflineProject } from '@omnioperator/protocols/app-host-v1';
import { app, safeStorage } from 'electron';

function encrypted() {
  return (
    app.isPackaged &&
    !process.env['CI'] &&
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  );
}

export function historyCache(directory: string, build: string) {
  const file = join(directory, 'history.v1');
  let memory: OfflineProject | undefined;
  let saved = 0;
  function clear() {
    memory = undefined;
    saved = 0;
    rmSync(file, { force: true });
  }
  function read() {
    if (!memory && encrypted()) {
      try {
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (!stat) return;
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 5 * 1024 * 1024) throw Error('INVALID');
        const entry = JSON.parse(safeStorage.decryptString(readFileSync(file)));
        if (entry.build !== build || !Number.isSafeInteger(entry.saved)) throw Error('VERSION');
        memory = validateOfflineProject(entry.view);
        saved = entry.saved;
      } catch {
        clear();
      }
    }
    if (saved && (saved > Date.now() || Date.now() - saved > 7 * 86400000)) clear();
    return memory;
  }
  return {
    clear,
    get: () => ({ view: read() ?? null, saved, persistent: encrypted() }),
    remember(input: unknown) {
      const next = validateOfflineProject(input);
      const previous = read();
      if (
        previous &&
        previous.project === next.project &&
        previous.trust === next.trust &&
        previous.generation === next.generation
      ) {
        if (!next.groups.length) next.groups = previous.groups;
        for (const old of previous.threads) {
          const fresh = next.threads.find((thread) => thread.id === old.id);
          if (fresh) {
            const seen = new Set(fresh.turns.map((row) => row.id));
            fresh.turns = [...fresh.turns, ...old.turns.filter((row) => !seen.has(row.id))]
              .sort((a, b) => b.created - a.created)
              .slice(0, 32);
          } else if (next.threads.length < 12) next.threads.push(old);
        }
      }
      while (JSON.stringify(next).length > 1024 * 1024) {
        if (next.threads.length > 1) next.threads.pop();
        else if (next.threads[0]?.turns.length) next.threads[0].turns.pop();
        else throw Error('INVALID');
      }
      if (memory && JSON.stringify(memory) === JSON.stringify(next)) return;
      memory = next;
      saved = Date.now();
      if (!encrypted()) return;
      const tmp = file + '.' + randomUUID();
      try {
        const bytes = safeStorage.encryptString(JSON.stringify({ view: memory, saved, build }));
        writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx', flush: true });
        renameSync(tmp, file);
      } catch {
        rmSync(file, { force: true });
      } finally {
        rmSync(tmp, { force: true });
      }
    },
  };
}
