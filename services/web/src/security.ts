import { createPublicKey, type KeyObject, randomBytes, randomInt, randomUUID, verify } from 'node:crypto';
import { type Envelope, envelope, inspectionPrefix } from '@omnioperator/wb-contracts';

export function ensure(ok: unknown, code = 'DENIED'): asserts ok {
  if (!ok) throw Error(code);
}
export type Scope = { id: string; name: string; trust: number };
export type Mode = 'read' | 'chat' | 'approval' | 'collab' | 'delivery' | 'git' | 'work';
const isCurrentVersion = (version: Envelope['version']) =>
  version === '1.35.0' ||
  version === '1.36.0' ||
  version === '1.37.0' ||
  version === '1.38.0' ||
  version === '1.39.0' ||
  version === '1.40.0';
// Internal to the gateway. A second copy cannot tell the caller whether
// the first copy of this write reached the project host.
export class RepeatedWrite extends Error {}
// Only launcher windows that negotiate sequenced, signed traffic use this
// window. Never forget an old packet merely because its ID has aged out.
const span = 4096;
type Sequence = {
  high: number;
  slots: Map<number, { sequence: number; id: string }>;
  navigation?: string;
};
const freshSequence = (): Sequence => ({ high: 0, slots: new Map() });
// The browser key may only introduce a fresh page key on this gateway.
// It cannot sign workbench commands or widen the original launch scope.
type BrowserGrant = {
  publicKey: string;
  key: KeyObject;
  scopes: Scope[];
  opened: Map<string, number>;
};
type Page = {
  key: KeyObject;
  guardedClear: boolean;
  code: string;
  created: number;
  mode?: Mode;
  claimed: number;
  last: number;
  requests: Map<string, 'used' | 'write'>;
  scopes: Scope[];
  opened: Map<string, number>;
  direct?: {
    started: number;
    sequenced: boolean;
    sequence?: Sequence;
    transfer?: { entry: string; until: number };
    browser?: BrowserGrant;
    resumed?: boolean;
  };
};
type Entry = {
  launch?: string;
  reload?: string;
  sequence?: string;
  browser?: string;
  challenge?: string;
  navigation?: string;
  leave?: string;
};
const navigationId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function importKey(raw: string) {
  ensure(/^04[0-9a-f]{128}$/.test(raw));
  return createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200' + raw, 'hex'),
  });
}
function authenticate(
  key: KeyObject,
  origin: string,
  signature: string | undefined,
  raw: Buffer,
  entry: Entry,
) {
  const { reload, sequence, browser, challenge, navigation, leave } = entry;
  const prefix =
    origin +
    '\nPOST\n' +
    route +
    '\n' +
    (reload ? 'reload ' + reload + '\n' : sequence ? 'sequence ' + sequence + '\n' : '') +
    (browser ? 'browser ' + browser + '\n' : '') +
    (challenge ? 'challenge ' + challenge + '\n' : '') +
    (navigation ? 'navigation ' + navigation + '\n' : '') +
    (leave ? 'leave\n' : '');
  ensure(
    signature &&
      /^[a-f0-9]{128}$/.test(signature) &&
      verify(
        'sha256',
        Buffer.concat([Buffer.from(prefix), raw]),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'hex'),
      ),
  );
}
const supportsSetup = (e: Envelope) =>
  e.version === '1.11.0' ||
  e.version === '1.12.0' ||
  e.version === '1.13.0' ||
  e.version === '1.14.0' ||
  e.version === '1.15.0' ||
  e.version === '1.16.0' ||
  e.version === '1.17.0' ||
  e.version === '1.18.0' ||
  e.version === '1.19.0' ||
  e.version === '1.20.0' ||
  e.version === '1.21.0' ||
  e.version === '1.22.0' ||
  e.version === '1.23.0' ||
  e.version === '1.24.0' ||
  e.version === '1.25.0' ||
  e.version === '1.26.0' ||
  e.version === '1.27.0' ||
  e.version === '1.28.0' ||
  e.version === '1.29.0' ||
  e.version === '1.30.0' ||
  e.version === '1.31.0' ||
  e.version === '1.32.0' ||
  e.version === '1.33.0' ||
  e.version === '1.34.0' ||
  isCurrentVersion(e.version);
const supportsModels = (e: Envelope) => e.version === '1.9.0' || e.version === '1.10.0' || supportsSetup(e);
const sequenced = (e: Envelope) => e.version === '1.8.0' || supportsModels(e);
function reserve(p: Page, e: Envelope, value: string | undefined, navigation?: string) {
  const direct = p.direct;
  if (value === undefined) {
    ensure(!direct?.sequence && p.requests.size < 24000);
  } else {
    // A manual grant (including manual work) or a legacy refresh cannot
    // opt in. The initial claim must be signed by the private launch page.
    ensure(direct?.sequenced && sequenced(e));
    const sequence = Number(value);
    ensure(Number.isSafeInteger(sequence) && sequence > 0 && String(sequence) === value);
    if (!p.claimed) ensure(e.body.action === 'claim' && sequence === 1);
    if (!direct.sequence) {
      ensure(!p.claimed);
      direct.sequence = freshSequence();
    }
    const stream = direct.sequence;
    const slot = sequence % span;
    const prior = stream.slots.get(slot);
    if (sequence <= stream.high - span || prior?.sequence === sequence) {
      // A duplicate write may have been accepted even after eviction.
      if ('key' in e.body || e.body.action === 'addLocalProject' || e.body.action === 'chooseEngine')
        throw new RepeatedWrite('DENIED');
      throw Error('DENIED');
    }
    if (prior) p.requests.delete(prior.id);
    stream.slots.set(slot, { sequence, id: e.request });
    stream.high = Math.max(stream.high, sequence);
    if (navigation && sequence >= stream.high) stream.navigation = navigation;
  }
  p.requests.set(e.request, 'used');
}
const ticket = () => randomBytes(32).toString('hex');
export const route = '/workbench/v1';
export function decode(data: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  try {
    const parsed: unknown = JSON.parse(text);
    // The wire representation is exactly UTF-8 JSON.stringify without duplicate keys or alternate spellings.
    ensure(JSON.stringify(parsed) === text);
    return envelope(parsed);
  } catch {
    throw Error('INVALID');
  }
}
export function pairing(build: string, now: () => number, notice?: (code: string) => void) {
  const instance = randomUUID(),
    pages = new Map<string, Page>();
  const browsers = new Map<string, BrowserGrant>();
  const challenges = new Map<string, number>();
  function detach(browser?: BrowserGrant) {
    if (browser && browsers.get(browser.publicKey) === browser) browsers.delete(browser.publicKey);
  }
  function challenge() {
    checkClock();
    ensure(!notice);
    const nonce = ticket();
    if (challenges.size >= 128) challenges.delete(challenges.keys().next().value ?? '');
    challenges.set(nonce, now() + 30000);
    return nonce;
  }
  function consume(nonce: string) {
    checkClock();
    ensure(!notice && challenges.delete(nonce), 'LOCKED');
    return nonce.slice(0, 8).toUpperCase();
  }
  // Independent launches can overlap while a browser starts. The launcher
  // alone can reserve a grant. A GET or an ordinary pair cannot redeem it.
  type Launch = { token: string; redeemed: boolean; scopes: Scope[]; until: number; cleanup?: () => void };
  const launches = new Map<string, Launch>();
  function discard(pending: Launch) {
    if (launches.delete(pending.token)) pending.cleanup?.();
  }
  function clear() {
    pages.clear();
    browsers.clear();
    challenges.clear();
    for (const pending of launches.values()) discard(pending);
  }
  let count = 0,
    window = now();
  let highWater = window;
  // All live page grants belong to one time interval. A clock rollback
  // invalidates it, even if the affected page has not recently sent input.
  function checkClock() {
    const wall = now();
    if (wall < highWater) {
      clear();
      window = wall;
      count = 0;
    }
    highWater = wall;
    for (const [nonce, until] of challenges) if (wall >= until) challenges.delete(nonce);
    for (const pending of launches.values()) if (wall >= pending.until) discard(pending);
  }
  function prepareLaunch(scopes: Scope[] | Scope, cleanup: () => void) {
    checkClock();
    ensure(launches.size < 16, 'BUDGET');
    const list = Array.isArray(scopes) ? scopes : [scopes];
    ensure(list.length > 0 && list.length <= 16);
    const pending = {
      token: ticket(),
      redeemed: false,
      scopes: structuredClone(list),
      until: now() + 90000,
      cleanup,
    };
    launches.set(pending.token, pending);
    return { token: pending.token, cancel: () => discard(pending) };
  }
  function redeem(token: string) {
    checkClock();
    const launch = launches.get(token);
    ensure(launch && !launch.redeemed, 'LOCKED');
    launches.delete(token);
    launch.redeemed = true;
    launch.token = ticket();
    launches.set(launch.token, launch);
    launch.cleanup?.();
    delete launch.cleanup;
    return launch.token;
  }
  function current(connection: string) {
    checkClock();
    const p = pages.get(connection);
    if (!p) return;
    const started = p.direct?.started || p.claimed;
    if (
      (!p.claimed && now() - p.created >= 90000) ||
      (!p.direct?.sequence && started && (now() - p.last >= 1800000 || now() - started >= 28800000)) ||
      (p.direct?.transfer && now() >= p.direct.transfer.until)
    ) {
      pages.delete(connection);
      return;
    }
    return p;
  }
  function list() {
    const rows = [];
    for (const id of pages.keys()) {
      const p = current(id);
      if (p)
        rows.push({
          id,
          code: p.code,
          claimed: !!p.claimed && !p.direct?.transfer,
          mode: p.mode ?? 'pending',
        });
    }
    return rows;
  }
  function allow(code: string, mode: Mode, scope: Scope[]) {
    const item = list().find((x) => !x.claimed && x.code === code && x.mode === 'pending');
    ensure(item);
    const p = pages.get(item.id);
    ensure(p);
    p.mode = mode;
    p.scopes = structuredClone(scope);
  }
  function directScope(token: string, redeemed: boolean) {
    checkClock();
    const launch = launches.get(token);
    ensure(launch && launch.redeemed === redeemed, 'LOCKED');
    return launch.scopes.map((scope) => ({ ...scope }));
  }
  // A secondary folder may go offline between restore and the first claim.
  // Narrow this launch only. A transient read failure does not revoke trust.
  function omitRestored(token: string, project: string) {
    checkClock();
    const launch = launches.get(token);
    ensure(launch && launch.scopes[0]?.id !== project, 'LOCKED');
    launch.scopes = launch.scopes.filter((scope) => scope.id !== project);
  }
  function accept(
    e: Envelope,
    origin: string,
    signature: string | undefined,
    raw: Buffer,
    entry: Entry = {},
  ) {
    checkClock();
    ensure(e.build === build && e.instance === instance, 'VERSION');
    const { launch: proof, reload, sequence, browser, challenge: nonce, navigation, leave } = entry;
    if (navigation !== undefined)
      ensure(
        !notice &&
          (e.version === '1.36.0' ||
            e.version === '1.37.0' ||
            e.version === '1.38.0' ||
            e.version === '1.39.0' ||
            e.version === '1.40.0') &&
          navigationId.test(navigation) &&
          (sequence !== undefined ||
            (browser !== undefined && nonce !== undefined && e.body.action === 'pair')),
      );
    if (browser !== undefined || nonce !== undefined) {
      ensure(
        !notice && supportsSetup(e) && proof === undefined && reload === undefined && leave === undefined,
      );
      ensure(browser && /^04[0-9a-f]{128}$/.test(browser));
      ensure(
        (e.body.action === 'pair' && nonce && /^[0-9a-f]{64}$/.test(nonce) && sequence === undefined) ||
          (e.body.action === 'claim' && nonce === undefined && sequence === '1'),
      );
    }
    if (leave !== undefined)
      ensure(
        leave === '1' &&
          e.body.action === 'lock' &&
          supportsSetup(e) &&
          reload === undefined &&
          proof === undefined &&
          sequence === undefined,
      );
    if (sequence !== undefined)
      ensure(
        !reload &&
          !proof &&
          e.body.action !== 'lock' &&
          e.body.action !== 'pair' &&
          /^[1-9]\d{0,15}$/.test(sequence),
      );
    const guardedClear = e.version === '1.6.0' || e.version === '1.7.0' || sequenced(e);
    if (proof !== undefined)
      ensure(!reload && e.body.action === 'pair' && guardedClear && /^[a-f0-9]{64}$/.test(proof));
    if (reload !== undefined)
      ensure(
        (e.body.action === 'pair' || e.body.action === 'lock') && guardedClear && navigationId.test(reload),
      );
    const id = e.connection;
    if (e.body.action === 'pair') {
      if (now() - window >= 60000) {
        count = 0;
        window = now();
      }
      const rows = list();
      const previous = reload && rows.find((r) => pages.get(r.id)?.direct?.transfer?.entry === reload);
      let registered: BrowserGrant | undefined;
      let orphan: string | undefined;
      if (browser && nonce) {
        registered = browsers.get(browser);
        ensure(registered && challenges.has(nonce), 'LOCKED');
        ensure(e.body.publicKey !== browser);
        authenticate(registered.key, origin, signature, raw, entry);
        consume(nonce);
        if (navigation) {
          // A browser reconnect may retire only its own page whose last
          // sequenced request recorded the same navigation key. A copied URL
          // receives a different key and never evicts a live peer.
          const matches = rows.filter((row) => {
            const page = pages.get(row.id);
            return (
              page?.claimed &&
              page.direct?.browser === registered &&
              page.direct?.sequence?.navigation === navigation
            );
          });
          if (matches.length === 1) orphan = matches[0]?.id;
        }
      } else ensure(!signature);
      ensure(proof || previous || registered || notice, 'LOCKED');
      // The manual challenge limit must not lock out a signed refresh or
      // consume the budget of another browser on the same gateway.
      if (!proof && !previous && !registered) ensure(++count <= 12);
      ensure(rows.length < 16 || previous || orphan, 'BUDGET');
      ensure(!current(id) && e.request !== id);
      const key = importKey(e.body.publicKey);
      let code: string;
      do {
        code = String(randomInt(100000, 1000000));
      } while (list().some((p) => p.code === code));
      const page: Page = {
        key,
        guardedClear,
        code,
        created: now(),
        claimed: 0,
        last: 0,
        requests: new Map([[e.request, 'used']]),
        scopes: [],
        opened: new Map(),
      };
      if (proof) {
        const scopes = directScope(proof, true);
        page.mode = 'work';
        page.scopes = scopes;
        page.direct = { started: 0, sequenced: sequenced(e) };
        launches.delete(proof);
      } else if (registered) {
        page.mode = 'work';
        page.scopes = structuredClone(registered.scopes);
        page.direct = {
          started: 0,
          sequenced: true,
          sequence: freshSequence(),
          browser: registered,
          resumed: true,
        };
        if (orphan) pages.delete(orphan);
      } else if (previous) {
        const old = current(previous.id);
        ensure(old?.direct?.transfer && old.claimed && old.mode, 'LOCKED');
        ensure(!old.direct.sequence || sequenced(e), 'VERSION');
        // Rotate the page key, never the project, host generation or deadlines.
        page.mode = old.mode;
        page.scopes = old.scopes;
        page.opened = old.opened;
        page.last = old.last;
        page.direct = {
          started: old.direct.started,
          sequenced: !!old.direct.sequence,
          ...(old.direct.sequence ? { sequence: freshSequence() } : {}),
          ...(old.direct.browser && { browser: old.direct.browser }),
        };
        pages.delete(previous.id);
      }
      pages.set(id, page);
      if (!page.direct) notice?.(code);
      return {
        response: { code, expires: now() + 90000 },
        direct: !!page.direct,
        sequenced: !!page.direct?.sequenced,
      };
    }
    const p = current(id);
    ensure(p && !p.direct?.transfer, 'LOCKED');
    authenticate(p.key, origin, signature, raw, entry);
    const previous = p.requests.get(e.request);
    if (previous === 'write') throw new RepeatedWrite('DENIED');
    ensure(!previous);
    // A legacy connection may negotiate the new protocol after pairing.
    // Once authenticated at 1.6 it cannot fall back to unguarded clearing.
    if (guardedClear) p.guardedClear = true;
    // A page can release only its own entry, including the unclaimed WB 1.2 challenge.
    // The signature and instance checks must precede this, even on pagehide.
    if (e.body.action === 'lock') {
      ensure(
        (p.claimed && p.mode) ||
          e.version === '1.2.0' ||
          e.version === '1.3.0' ||
          e.version === '1.4.0' ||
          e.version === '1.5.0' ||
          guardedClear,
        'LOCKED',
      );
      if (reload) {
        ensure(p.direct && p.claimed, 'DENIED');
        p.direct.transfer = { entry: reload, until: now() + 10000 };
      } else {
        if (leave) ensure(p.direct?.sequenced);
        else if (p.claimed) detach(p.direct?.browser);
        pages.delete(id);
      }
      return { response: { locked: true } };
    }
    reserve(p, e, sequence, navigation);
    if (e.body.action === 'claim') {
      ensure(!p.claimed);
      if (browser) {
        ensure(p.direct?.sequence && !p.direct.started && !p.direct.browser && p.mode === 'work');
        const key = importKey(browser);
        ensure(!key.equals(p.key) && !browsers.has(browser));
        if (browsers.size >= 16) browsers.delete(browsers.keys().next().value ?? '');
        p.direct.browser = { publicKey: browser, key, scopes: structuredClone(p.scopes), opened: new Map() };
        browsers.set(browser, p.direct.browser);
      }
      if (p.direct?.resumed) {
        const grant = p.direct.browser;
        ensure(grant && browsers.get(grant.publicKey) === grant, 'LOCKED');
      }
      if (!p.mode) return { response: { waiting: true } };
      const complete = () => {
        p.claimed = now();
        if (!p.direct?.started) {
          p.last = p.claimed;
          if (p.direct) p.direct.started = p.claimed;
        }
      };
      const response = { waiting: false, mode: p.mode, projects: p.scopes };
      if (p.direct?.resumed) {
        // Keep the page unclaimed until the SDK has verified every scope.
        // reserve() refuses commands while this check is in flight.
        return {
          response,
          recheck: p.scopes,
          validate() {
            const grant = p.direct?.browser;
            ensure(
              grant &&
                browsers.get(grant.publicKey) === grant &&
                current(id) === p &&
                !p.direct?.transfer &&
                !p.claimed,
              'LOCKED',
            );
            complete();
          },
        };
      }
      complete();
      return { response };
    }
    ensure(p.claimed && p.mode, 'LOCKED');
    if (e.activity) p.last = now();
    if (e.body.action === 'projects') return { response: { projects: p.scopes, mode: p.mode } };
    ensure(e.body.action !== 'hello' && e.project && e.trust);
    const scope = p.scopes.find((s) => s.id === e.project && s.trust === e.trust);
    ensure(scope);
    if (
      (e.body.action === 'submit' || e.body.action === 'feedback') &&
      (e.body.mode === 'build' || e.body.mode === 'work') &&
      inspectionPrefix(e.body.text)
    ) {
      ensure(
        e.version === '1.19.0' ||
          e.version === '1.20.0' ||
          e.version === '1.21.0' ||
          e.version === '1.22.0' ||
          e.version === '1.23.0' ||
          e.version === '1.24.0' ||
          e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version),
        'VERSION',
      );
      ensure(p.direct?.sequence && p.mode === 'work' && e.body.action === 'submit' && !e.body.anchor);
    }
    if (
      ['budgetCenter', 'setBudgetPolicy', 'decideBudget'].includes(e.body.action) ||
      'budgetPrompt' in e.body
    ) {
      ensure(
        (e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version)) &&
          p.direct?.sequence &&
          p.mode === 'work',
      );
      if ('budgetPrompt' in e.body)
        ensure(e.body.family === 'super' && e.body.mode === 'build' && e.body.saveToProject !== undefined);
    }
    if (e.body.action === 'moveMessage')
      ensure(
        (e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version)) &&
          p.direct?.sequence &&
          p.mode === 'work',
      );
    if (
      (e.version === '1.26.0' ||
        e.version === '1.27.0' ||
        e.version === '1.28.0' ||
        e.version === '1.29.0' ||
        e.version === '1.30.0' ||
        e.version === '1.31.0' ||
        e.version === '1.32.0' ||
        e.version === '1.33.0' ||
        e.version === '1.34.0' ||
        isCurrentVersion(e.version)) &&
      (e.body.action === 'submit' || e.body.action === 'feedback')
    ) {
      if (e.body.family === 'super') ensure(e.body.mode === 'build' || e.body.mode === 'ask');
      if (e.body.family === 'direct') ensure(e.body.mode !== 'build');
      if (e.body.action === 'submit' && e.body.followUp)
        ensure(e.body.mode === 'work' && e.body.followUp.mode !== 'auto');
    }
    if (e.body.action === 'routeMessage' || 'followUp' in e.body) {
      ensure(
        (e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version)) &&
          p.direct?.sequence &&
          p.mode === 'work',
      );
      if (e.body.action === 'submit') ensure(e.body.saveToProject !== undefined && !e.body.anchor);
    }
    if (e.body.action === 'retrySubagent') ensure(p.mode === 'work' && p.direct?.sequence);
    if ('saveToProject' in e.body) {
      ensure(
        (e.version === '1.21.0' ||
          e.version === '1.22.0' ||
          e.version === '1.23.0' ||
          e.version === '1.24.0' ||
          e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version)) &&
          p.direct?.sequence &&
          p.mode === 'work',
      );
      ensure(
        e.body.action === 'decide'
          ? e.body.decision === 'approve' && e.body.automatic === undefined
          : !!e.body.binding &&
              (e.body.mode === 'build' || e.body.mode === 'work') &&
              !inspectionPrefix(e.body.text),
      );
    }
    if (e.body.action === 'buildDefaults' || e.body.action === 'prepareBuild')
      ensure(
        e.version === '1.12.0' ||
          e.version === '1.13.0' ||
          e.version === '1.14.0' ||
          e.version === '1.15.0' ||
          e.version === '1.16.0' ||
          e.version === '1.17.0' ||
          e.version === '1.18.0' ||
          e.version === '1.19.0' ||
          e.version === '1.20.0' ||
          e.version === '1.21.0' ||
          e.version === '1.22.0' ||
          e.version === '1.23.0' ||
          e.version === '1.24.0' ||
          e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version),
      );
    if (e.body.action === 'personalProfile' || e.body.action === 'setPersonalProfile')
      ensure(
        e.version === '1.13.0' ||
          e.version === '1.14.0' ||
          e.version === '1.15.0' ||
          e.version === '1.16.0' ||
          e.version === '1.17.0' ||
          e.version === '1.18.0' ||
          e.version === '1.19.0' ||
          e.version === '1.20.0' ||
          e.version === '1.21.0' ||
          e.version === '1.22.0' ||
          e.version === '1.23.0' ||
          e.version === '1.24.0' ||
          e.version === '1.25.0' ||
          e.version === '1.26.0' ||
          e.version === '1.27.0' ||
          e.version === '1.28.0' ||
          e.version === '1.29.0' ||
          e.version === '1.30.0' ||
          e.version === '1.31.0' ||
          e.version === '1.32.0' ||
          e.version === '1.33.0' ||
          e.version === '1.34.0' ||
          isCurrentVersion(e.version),
      );
    if (
      [
        'turnPreview',
        'buildOptions',
        'buildDefaults',
        'prepareBuild',
        'configureBuild',
        'chooseEngine',
        'preferences',
        'setPreferences',
        'personalProfile',
        'setPersonalProfile',
        'setBudget',
        'layout',
        'setLayout',
      ].includes(e.body.action)
    )
      ensure(p.direct?.sequence && p.mode === 'work' && supportsSetup(e));
    if (
      e.body.action === 'setSessionPermission' ||
      'includePermission' in e.body ||
      'automatic' in e.body ||
      ((e.body.action === 'submit' || e.body.action === 'feedback') && e.body.binding?.initialPermission)
    )
      ensure(
        p.direct?.sequence &&
          p.mode === 'work' &&
          (e.version === '1.17.0' ||
            e.version === '1.18.0' ||
            e.version === '1.19.0' ||
            e.version === '1.20.0' ||
            e.version === '1.21.0' ||
            e.version === '1.22.0' ||
            e.version === '1.23.0' ||
            e.version === '1.24.0' ||
            e.version === '1.25.0' ||
            e.version === '1.26.0' ||
            e.version === '1.27.0' ||
            e.version === '1.28.0' ||
            e.version === '1.29.0' ||
            e.version === '1.30.0' ||
            e.version === '1.31.0' ||
            e.version === '1.32.0' ||
            e.version === '1.33.0' ||
            e.version === '1.34.0' ||
            isCurrentVersion(e.version)),
      );
    if (
      e.body.action === 'modelConfigure' ||
      e.body.action === 'modelDefault' ||
      e.body.action === 'modelConnections' ||
      e.body.action === 'modelCatalogue' ||
      e.body.action === 'modelDiscover' ||
      'binding' in e.body
    )
      ensure(p.direct?.sequence && p.mode === 'work' && supportsModels(e));
    if ('key' in e.body) {
      const action = e.body.action;
      if (p.guardedClear && action === 'change') ensure(e.body.state !== 'clear', 'VERSION');
      const need =
        action === 'prepare'
          ? e.body.kind === 'commit'
            ? 'git'
            : 'delivery'
          : action === 'confirm'
            ? 'ticket'
            : action.startsWith('ar.')
              ? 'collab'
              : action === 'decide' || action === 'verify'
                ? 'approval'
                : 'chat';
      ensure(
        p.mode === 'work' || p.mode === need || (need === 'ticket' && ['git', 'delivery'].includes(p.mode)),
      );
    }

    const gen = p.opened.get(scope.id);
    ensure(e.body.action === 'open' ? e.generation === undefined : !!gen && e.generation === gen, 'CONFLICT');
    if (e.body.action === 'chooseProject') return { scope, selection: true as const };
    if (
      e.body.action === 'chooseEngine' ||
      e.body.action === 'addLocalProject' ||
      e.body.action === 'showDirectory'
    ) {
      const action = e.body.action;
      ensure((e.version === '1.7.0' || sequenced(e)) && p.direct && p.mode === 'work');
      ensure(action !== 'addLocalProject' || p.scopes.length < 16, 'BUDGET');
      const check = () => {
        ensure(current(id) === p && !p.direct?.transfer && p.opened.get(scope.id) === gen, 'LOCKED');
      };
      // A duplicate cannot establish whether the original local trust
      // confirmation reached the project host.
      if (action !== 'showDirectory') p.requests.set(e.request, 'write');
      let consumed = false;
      // Only the trusted launcher can supply this scope after native confirmation.
      // A reload rotates the page object and invalidates any outstanding selection.
      return {
        scope,
        directory: action,
        check,
        attach(next: Scope) {
          check();
          ensure(action === 'addLocalProject' && !consumed);
          consumed = true;
          const existing = p.scopes.find((s) => s.id === next.id);
          if (existing) ensure(existing.trust === next.trust, 'CONFLICT');
          else {
            ensure(p.scopes.length < 16, 'BUDGET');
            p.scopes.push({ ...next });
          }
        },
      };
    }
    // Reserve before the first asynchronous check: a repeat can arrive
    // while the original is still waiting for project verification.
    if ('key' in e.body) p.requests.set(e.request, 'write');
    return {
      scope,
      mode: p.mode,
      params: { project: scope.id, trust: scope.trust, generation: e.generation ?? 0, body: e.body },
      finish: (value: unknown) => {
        ensure(current(id) === p && !p.direct?.transfer, 'LOCKED');
        if (e.body.action === 'open') {
          ensure(
            value &&
              typeof value === 'object' &&
              'generation' in value &&
              typeof value.generation === 'number',
            'VERSION',
          );
          const grant = p.direct?.browser;
          const prior = grant?.opened.get(scope.id);
          if ((gen && gen !== value.generation) || (prior && prior !== value.generation)) {
            detach(grant);
            if (grant) pages.delete(id);
            throw Error('LOCKED');
          }
          if (grant?.scopes.some((s) => s.id === scope.id)) grant.opened.set(scope.id, value.generation);
          p.opened.set(scope.id, value.generation);
        }
        return value;
      },
    };
  }
  function forget(project: string) {
    for (const grant of browsers.values()) if (grant.scopes.some((s) => s.id === project)) detach(grant);
    for (const pending of launches.values()) {
      // Losing a secondary restored folder should not strand the user's
      // explicitly requested project before the first page even opens.
      if (pending.scopes[0]?.id === project) discard(pending);
      else pending.scopes = pending.scopes.filter((scope) => scope.id !== project);
    }
    for (const [id, page] of pages) if (page.scopes.some((s) => s.id === project)) pages.delete(id);
  }
  return {
    allow,
    challenge,
    consume,
    prepareLaunch,
    directScope,
    omitRestored,
    redeem,
    list,
    accept,
    instance,
    forget,
    revoke(id?: string) {
      if (id) {
        detach(pages.get(id)?.direct?.browser);
        return pages.delete(id);
      }
      clear();
      return;
    },
  };
}
