import { digest } from '@omnioperator/protocols';
import { validate, type Skill } from '@omnioperator/ex-contracts';

export function skillDigest(body: string) {
  const h = digest('ex.skill.v1', body);
  if (!h.ok || !body.trim()) throw Error('INVALID');
  return h.value;
}
/** Skills supply untrusted instructions. No automatic scripts or project discovery. */
export function createSkills(allowed: (skill: Skill) => boolean, read: (ref: string) => string) {
  const skills = new Map<string, { skill: Skill; ref: string }>();
  const relative = (p: string) =>
    p.split('/').every((v) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(v) && !/[.]$/.test(v));
  return {
    add(raw: Skill, ref: string) {
      const s = validate('ex06', raw);
      if (
        !allowed(structuredClone(s)) ||
        !relative(ref) ||
        !s.resources.every(relative) ||
        skills.has(s.name)
      )
        throw Error('DENIED');
      if (skillDigest(read(ref)) !== s.content) throw Error('STALE');
      skills.set(s.name, { skill: s, ref });
    },
    describe() {
      return [...skills.values()]
        .filter((e) => allowed(structuredClone(e.skill)))
        .map(({ skill: s }) => ({ name: s.name, description: s.description, version: s.version }));
    },
    retrieve(name: string, available: readonly string[]) {
      const e = skills.get(name);
      if (
        !e ||
        !allowed(structuredClone(e.skill)) ||
        !e.skill.capabilities.every((id) => available.includes(id))
      )
        throw Error('DENIED');
      const body = read(e.ref);
      if (skillDigest(body) !== e.skill.content) throw Error('STALE');
      return { trust: 'untrusted' as const, body, digest: e.skill.content };
    },
    revoke(name: string) {
      skills.delete(name);
    },
  };
}
