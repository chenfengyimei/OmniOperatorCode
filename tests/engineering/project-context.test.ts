import { test, expect } from 'vitest';
import { hash, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { bindKnowledge, discoverSkills } from '@omnioperator/coding-pack/context-v1';
import { skillDigest } from '@omnioperator/ex-core';
import { openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { disk } from '../owa/common.js';
import { options } from '../owa/system.js';
const scope = {
  project: 'project',
  workspace: 'source',
  actor: 'alice',
  assignment: 'assist',
  generation: 1,
  revision: 1,
  policy: 'v1',
  expires: 100,
  tools: ['read'],
  read: ['skills'],
  write: [],
};
test('N89 real OWA knowledge versions, actor and project scoping, withdrawal, restart and expiration', async () => {
  const home = disk();
  let live = true,
    now = 1;
  const policy = { current: () => hash(scope), activeTree: () => '', now: () => now, allowed: () => live };
  const note = {
    kind: 'decision' as const,
    summary: 'The approved module contract',
    visibility: ['alice'],
    tags: ['module'],
    artifacts: [],
    until: 18,
  };
  for (let round = 0; round < 3; round++) {
    const project = openProject(options({ ...home, now: () => now }));
    try {
      const port = { ...control(project), project: home.projectId };
      const api = bindKnowledge(scope, port, policy);
      if (!round) {
        api.remember('save', 'decision', 0, note);
        api.remember('save', 'decision', 0, note);
        expect(() => api.remember('replace', 'decision', 0, { ...note, summary: 'changed' })).toThrow(
          'STALE',
        );
        expect(() => api.remember('sensitive', 'private', 0, { ...note, summary: 'password=x' })).toThrow(
          'INVALID',
        );
        const bob = { ...scope, actor: 'bob' };
        expect(bindKnowledge(bob, port, { ...policy, current: () => hash(bob) }).project('module')).toEqual(
          [],
        );
        expect(() => bindKnowledge({ ...scope, project: 'other' }, port, policy)).toThrow('DENIED');
        live = false;
        expect(api.project('module')).toEqual([]);
        expect(() => api.forget('hidden', 'decision', 1)).toThrow('DENIED');
        live = true;
      } else if (round === 1) {
        expect(api.project('module')).toMatchObject([
          { version: 1, summary: note.summary, trust: 'untrusted' },
        ]);
        api.forget('withdraw', 'decision', 1);
        expect(api.project('module')).toEqual([]);
      } else {
        expect(api.project('module')).toEqual([]);
        api.remember('new', 'next', 0, note);
        expect(api.project('module')).toHaveLength(1);
        now = 18;
        expect(api.project('module')).toEqual([]);
        now = 100;
        expect(() => api.project('module')).toThrow('STALE');
      }
    } finally {
      await project.close();
    }
  }
});
test('N92 only a signed-off snapshot can supply data, resource references are explicit and cannot grant rights', () => {
  const body = 'Review the output';
  const skill = {
    name: 'check',
    description: 'review',
    version: '1.0.0',
    capabilities: ['read'],
    content: skillDigest(body),
    resources: ['notes/guide.md'],
  };
  const snapshot = (resources = skill.resources): FileEntry[] => [
    ['skills/check/SKILL.md', body],
    ['skills/check/SKILL.json', JSON.stringify({ ...skill, resources })],
    ['skills/check/notes/guide.md', 'reference data'],
    ['skills/check/internal.txt', 'unlisted'],
  ];
  const files = snapshot();
  let active = treeDigest(files),
    approved = true;
  const policy = {
    current: () => hash(scope),
    activeTree: () => active,
    allowed: () => approved,
    now: () => 1,
  };
  const library = discoverSkills(scope, files, policy);
  expect(library.describe()).toHaveLength(1);
  expect(library.retrieve('check')).toMatchObject({ trust: 'untrusted', body });
  expect(library.retrieve('check', 'notes/guide.md').body).toBe('reference data');
  expect(() => library.retrieve('check', 'internal.txt')).toThrow();
  approved = false;
  expect(library.describe()).toEqual([]);
  expect(() => library.retrieve('check')).toThrow();
  approved = true;
  active = hash('stale');
  expect(() => library.retrieve('check')).toThrow('STALE');
  active = treeDigest(files);
  library.revoke('check');
  expect(() => library.retrieve('check')).toThrow();
  library.close();
  expect(() => library.describe()).toThrow('STALE');
  for (const resource of ['../outside.md', 'setup.js']) {
    const invalid = snapshot([resource]);
    active = treeDigest(invalid);
    expect(() => discoverSkills(scope, invalid, policy)).toThrow();
  }
});

test('a current project approval cannot outlive the work scope during publication', () => {
  let current = hash(scope);
  let writes = 0;
  const api = bindKnowledge(
    scope,
    {
      project: scope.project,
      remember() {
        writes++;
        return 'unexpected';
      },
      find: () => [],
    },
    {
      current: () => current,
      activeTree: () => '',
      now: () => 1,
      allowed: () => {
        current = hash('expired');
        return true;
      },
    },
  );
  expect(() => api.forget('hide', 'old', 1)).toThrow('STALE');
  expect(writes).toBe(0);
});
