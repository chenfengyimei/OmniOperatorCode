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
  const trusted = (skill: Skill) => allowed(structuredClone(skill)) === true;
  const relative = (p: string) =>
    p.split('/').every((v) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(v) && !/[.]$/.test(v));
  return {
    add(raw: Skill, ref: string) {
      const s = validate('ex06', raw);
      if (!trusted(s) || !relative(ref) || !s.resources.every(relative) || skills.has(s.name))
        throw Error('DENIED');
      if (skillDigest(read(ref)) !== s.content) throw Error('STALE');
      if (!trusted(s) || skills.has(s.name)) throw Error('DENIED');
      skills.set(s.name, { skill: s, ref });
    },
    describe() {
      return [...skills.values()]
        .filter((e) => trusted(e.skill) && skills.get(e.skill.name) === e)
        .map(({ skill: s }) => ({ name: s.name, description: s.description, version: s.version }));
    },
    retrieve(name: string, available: readonly string[]) {
      const e = skills.get(name);
      if (!e) throw Error('DENIED');
      const check = () => {
        if (
          !trusted(e.skill) ||
          skills.get(name) !== e ||
          !Array.isArray(available) ||
          !e.skill.capabilities.every((id) => available.includes(id))
        )
          throw Error('DENIED');
      };
      check();
      const body = read(e.ref);
      check();
      if (skillDigest(body) !== e.skill.content) throw Error('STALE');
      return { trust: 'untrusted' as const, body, digest: e.skill.content };
    },
    revoke(name: string) {
      skills.delete(name);
    },
  };
}
