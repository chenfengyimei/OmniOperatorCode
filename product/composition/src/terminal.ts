import { check, validate, type TerminalLease, type ProductRun } from '@omnioperator/pd-contracts';
import { validate as cp } from '@omnioperator/cp-contracts';
import { requireThat, publicPath } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';

// Data for CP12, never evaluated by the host. The only executable is a file
// in the approved snapshot. A service lives in the same offline network namespace.
const driver = String.raw`import hashlib,http.client,os,pty,select,signal,sys,time
entry,port,expected=sys.argv[1:]
os.environ['TERM']='dumb'
pid,fd=pty.fork()
if pid==0:
 os.execve('/usr/bin/dash',['dash','./'+entry],os.environ)
stop=time.monotonic()+2.45
size=0
done=False
result=1
try:
 while time.monotonic()<stop:
  child,status=os.waitpid(pid,os.WNOHANG)
  if child:
   done=True
   if port=='0' and os.waitstatus_to_exitcode(status)==0:result=0
   break
  if select.select([fd],[],[],.02)[0]:
   try:size+=len(os.read(fd,4096))
   except OSError:pass
   if size>32768:break
  if port!='0':
   c=http.client.HTTPConnection('127.0.0.1',int(port),timeout=.12)
   try:
    c.request('GET','/')
    r=c.getresponse()
    body=r.read(65537)
    if r.status==200 and len(body)<=65536 and hashlib.sha256(body).hexdigest()==expected:result=0
    break
   except (OSError,http.client.HTTPException):pass
   finally:c.close()
finally:
 if not done:
  try:os.killpg(pid,signal.SIGKILL)
  except ProcessLookupError:pass
  os.waitpid(pid,0)
 os.close(fd)
sys.exit(result)
`;
export function terminalSuite(raw: unknown, files: string[]) {
  requireThat(raw && typeof raw === 'object' && !Array.isArray(raw), 'DENIED');
  const t = raw as Record<string, unknown>;
  requireThat(Object.keys(t).every((k) => ['entry', 'port', 'body'].includes(k)));
  const { entry, port, body } = t;
  requireThat(
    typeof entry === 'string' && publicPath(entry) && entry.endsWith('.sh') && files.includes(entry),
    'DENIED',
  );
  requireThat(
    (port === undefined && body === undefined) ||
      (typeof port === 'number' &&
        Number.isInteger(port) &&
        port >= 1024 &&
        port <= 65535 &&
        typeof body === 'string' &&
        /^[a-f0-9]{64}$/.test(body)),
  );
  const suite = cp('cp12', {
    program: 'python',
    args: ['-I', '-c', driver, entry, String(port ?? 0), body ?? '-'],
    shell: false,
    timeoutMs: 3200,
    cwd: '.',
    environmentRefs: [],
  });
  return { suite, binding: { entry, ...(typeof port === 'number' ? { port, body } : {}) } };
}
export function issueLease(db: Journal, run: ProductRun, approvalExpires: number) {
  const t = db.get<{ spec?: { terminal?: unknown; expires: number } }>('disclosure', run.id)?.spec;
  if (!t?.terminal) return;
  const lease = validate('pd17', {
    project: db.project,
    owner: run.session,
    generation: 1,
    expires: Math.min(approvalExpires, t.expires),
    operation: run.id,
  });
  db.put('terminal', run.id, lease);
}
export function terminalStatus(
  db: Journal,
  run: string,
  trust: number,
  claim?: { key: string; owner: string; generation: number },
) {
  const job = db.need<ProductRun>('run', run);
  requireThat(
    db.need<{ trust: number }>('binding', run).trust === trust && job.project === db.project,
    'DENIED',
  );
  const lease = validate('pd17', db.need<TerminalLease>('terminal', run));
  if (claim) {
    return db.command(claim.key, ['take', run, claim], () => {
      check('TerminalLease', lease);
      requireThat(
        lease.generation === claim.generation &&
          db.now() < lease.expires &&
          ['queued', 'running', 'paused'].includes(job.state),
        'CONFLICT',
      );
      const updated = validate('pd17', { ...lease, owner: claim.owner, generation: lease.generation + 1 });
      db.put('terminal', run, updated);
      db.event({ kind: 'terminal.attached', run, subject: run, revision: updated.generation });
      return updated;
    });
  }
  const port = db.need<{ spec: { terminal: { port?: number } } }>('disclosure', run).spec.terminal.port;
  const verified = job.state === 'completed' && !!db.get('execution-evidence', run);
  const service = port
    ? validate('pd18', {
        id: run,
        project: db.project,
        port,
        lease: lease.operation,
        state: verified
          ? 'stopped'
          : ['review', 'failed', 'cancelled'].includes(job.state)
            ? 'review'
            : 'pending',
      })
    : undefined;
  return { lease, state: job.state, verified, service, output: 'digest-only' };
}
