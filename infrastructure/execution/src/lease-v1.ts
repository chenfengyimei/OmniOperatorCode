import type { Lease } from '@omnioperator/protocols';
type Relay = (value: Lease) => void;
const links = new WeakMap<object, { receive?: Relay }>();
export function supervise(plan: object): Relay {
  const link: { receive?: Relay } = {};
  links.set(plan, link);
  return (l) => link.receive?.(l);
}
export function subscription(plan: object) {
  const link = links.get(plan);
  links.delete(plan);
  return link;
}
