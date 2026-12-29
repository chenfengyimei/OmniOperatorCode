import { generateKeyPairSync, sign } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Lease } from '@omnioperator/protocols';
import type { Attempt } from '@omnioperator/sb-contracts';

// A single provider has a single physical writer. Only the original in-process
// provider and the exact registered attempt can consume this offer.
const pending = new WeakMap<object, { attempt: string; controller: Controller }>();
export function offer(provider: object, attempt: Attempt, first: Lease) {
  const controller = supervise(structuredClone(attempt), first);
  pending.set(provider, {
    attempt: identity(attempt),
    controller,
  });
  return controller;
}
function identity(a: Attempt) {
  return JSON.stringify([
    a.bootId,
    a.operationId,
    a.fence,
    a.policyDigest,
    a.until,
    a.deadline,
    a.spaceId,
    a.targetId,
    a.environmentId,
    a.backendId,
    a.backendRevision,
  ]);
}
export function claim(provider: object, a: Attempt) {
  const slot = pending.get(provider);
  pending.delete(provider);
  if (slot && slot.attempt !== identity(a)) throw Error('stale supervision');
  return slot?.controller;
}
export type Controller = ReturnType<typeof supervise>;

function supervise(a: Attempt, first: Lease) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const wall = Date.now(),
    mono = performance.now();
  const now = () => Math.max(Date.now(), wall + performance.now() - mono);
  let end = first.until,
    send: ((line: string) => void) | undefined;
  const line = () =>
    String(end) + ' ' + sign(null, Buffer.from(String(end)), privateKey).toString('base64') + '\n';
  const matches = (l: Lease) =>
    l.state === 'held' &&
    l.bootId === a.bootId &&
    l.operationId === a.operationId &&
    l.spaceId === a.spaceId &&
    l.targetId === a.targetId &&
    l.fence === a.fence;
  if (!matches(first) || end <= now() || end >= a.until) throw Error('invalid initial lease');
  return {
    args: [
      watchdog,
      publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      String(end),
      String(a.until),
    ],
    start(write: (line: string) => void) {
      if (send || now() >= end) throw Error('lease expired');
      send = write;
      write(line());
    },
    update(l: Lease) {
      if (!matches(l) || !Number.isSafeInteger(l.until) || l.until <= end || end === a.until || now() >= end)
        return false;
      end = Math.min(l.until, a.until);
      send?.(line());
      return true;
    },
  };
}

// PID 1 owns stdin. The workload never receives the private key or a command channel.
// Container termination stops descendants even when the host or docker client dies.
const watchdog = String.raw`
const {verify,createPublicKey}=require('node:crypto');
const {spawn}=require('node:child_process');
const [key,initial,ceiling,...args]=process.argv.slice(1);
const pub=createPublicKey({type:'spki',format:'der',key:Buffer.from(key,'base64')});
const epoch=Date.now(), origin=performance.now();
const now=()=>Math.max(Date.now(),epoch+performance.now()-origin);
let timer,end=Number(initial),text='',job;
const stop=()=>process.exit(124);
function arm(){
 clearTimeout(timer);
 if(end<=now())stop();
 timer=setTimeout(stop,Math.ceil(end-now()));
}
arm();
process.stdin.on('end',stop).on('error',stop).on('data',chunk=>{
 text+=chunk.toString('ascii');
 if(text.length>4096)stop();
 while(text.includes('\n')){
  const n=text.indexOf('\n'), line=text.slice(0,n); text=text.slice(n+1);
  const [raw,sig]=line.split(' '), next=Number(raw);
  if(now()>=end||!Number.isSafeInteger(next)||next<end||next>Number(ceiling)||!verify(null,Buffer.from(raw),pub,Buffer.from(sig,'base64')))stop();
  end=next;arm();
  if(!job){
   // With inherited descriptors libuv skips CREATE_NO_WINDOW. Detach from
   // the console only. The enclosing Windows Job still owns every process.
   // A pre-opened empty file keeps the signature channel private without
   // requiring the package token to open a Windows console device.
   const win=process.platform==='win32';
   const input=win?require('node:fs').openSync(require('node:path').join(__dirname,'stdin'),'r'):'ignore';
   try {
    job=spawn(process.execPath,['--',...args],{windowsHide:true,detached:win,stdio:[input,'inherit','inherit']});
   } finally { if(win)require('node:fs').closeSync(input); }
   job.on('error',stop).on('exit',code=>process.exit(now()>=end?124:(code??1)));
  }
 }
});
`;
