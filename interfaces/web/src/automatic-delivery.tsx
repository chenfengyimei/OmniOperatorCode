import type { ModelScope } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Review } from './changes.js';
import type { Page, Tools } from './channel.js';
import { key } from './channel.js';
import { type Approval, canAutomaticallyDeliver, checkedScope, type Grant } from './chat-approval.js';
import { deliveryHint, matchesInspection, type Ticket } from './intent.js';
import type { useApprovalDecisions, useDelivery } from './receipt.js';
import { Detail, Icon, when } from './ui.js';

type Delivery = ReturnType<typeof useDelivery>;
type Decisions = ReturnType<typeof useApprovalDecisions>;
type Stage = 'idle' | 'verify' | 'approval' | 'prepare' | 'confirm' | 'waiting' | 'done' | 'blocked';
type ApprovalRecord = { row: Approval; scope: ModelScope };

/**
 * Find the fixed execution approval created for one recheck job. The prompt,
 * project and model binding are part of the correlation. A missing row is a
 * normal intermediate state while the worker is being admitted.
 */
async function findApproval(
  request: Tools['request'],
  project: Tools['project'],
  grant: Grant | undefined,
  run: string,
  candidate: string,
): Promise<ApprovalRecord | undefined> {
  let after = 0;
  let watermark = 0;
  for (let page = 0; page < 64; page++) {
    const result = await request<Page<Approval>>({ action: 'inbox', after, watermark });
    const row = result.items.find((item) => item.id === run);
    if (row) {
      if (
        row.project !== project.id ||
        row.run !== run ||
        row.action !== 'execute' ||
        row.state !== 'pending' ||
        row.expires <= Date.now() ||
        row.prompt !== 'Verify fixed candidate ' + candidate
      )
        throw Error('CONFLICT');
      const scope = await checkedScope(request, row);
      if (
        scope.approval?.mode !== 'build' ||
        scope.model?.provider !== row.provider ||
        scope.model?.model !== row.model
      )
        throw Error('CONFLICT');
      if (
        grant &&
        (scope.model.revision !== grant.revision ||
          scope.model.provider !== grant.provider ||
          scope.model.model !== grant.model)
      )
        throw Error('CONFLICT');
      return { row, scope };
    }
    if (result.next === null) return undefined;
    if (!Number.isSafeInteger(result.next) || result.next <= after) throw Error('REVIEW');
    after = result.next;
    watermark = result.cursor;
  }
  throw Error('BUDGET');
}

function statusText(stage: Stage, en: boolean) {
  const labels: Record<Exclude<Stage, 'idle'>, [string, string]> = {
    verify: ['正在当前会话复验候选…', 'Rechecking the candidate in this conversation…'],
    approval: ['正在核对复验审批…', 'Checking the recheck approval…'],
    prepare: ['正在准备写回…', 'Preparing the project write…'],
    confirm: ['正在写回项目文件…', 'Writing the project file…'],
    waiting: ['正在等待工程回执…', 'Waiting for the build receipt…'],
    done: ['已完成文件写回。', 'The file has been written to the project.'],
    blocked: ['自动流程已暂停，请查看下方状态。', 'Automatic flow paused. Check the status below.'],
  };
  return stage === 'idle' ? '' : labels[stage][en ? 1 : 0];
}

function RecheckApproval({
  tools,
  decisions,
  record,
  onSettled,
}: {
  tools: Tools;
  decisions: Decisions;
  record: ApprovalRecord;
  onSettled: () => void;
}) {
  const { row, scope } = record;
  const en = tools.lang;
  const pending = decisions.pendingRun(row.run);
  const expired = row.expires <= Date.now();
  const disabled = !tools.allow('approval') || pending || expired;
  async function decide(decision: 'approve' | 'reject') {
    if (disabled) return;
    const ok = await decisions.decide(row.run, {
      approval: row.id,
      digest: row.digest,
      revision: row.revision,
      decision,
    });
    if (ok) onSettled();
  }
  return (
    <section className="turn-approval automatic-approval" aria-label={en ? 'Recheck approval' : '复验审批'}>
      <div className="approval-strip">
        <Icon name="shield" size={16} />
        <strong>{en ? 'Allow the fixed recheck?' : '允许复验固定候选？'}</strong>
        <small>
          {expired ? (en ? 'Expired' : '已过期') : (en ? 'Expires ' : '有效至 ') + when(row.expires)}
        </small>
      </div>
      <div className="approval-body">
        <b>{row.model}</b>
        <span> · {scope.model?.origin}</span>
        <p>
          {en
            ? 'Only the pinned test suite runs. No candidate bytes are sent.'
            : '仅运行固定测试，不会重新生成或外发候选文件。'}
        </p>
        <details>
          <summary>{en ? 'Review scope' : '查看复验范围'}</summary>
          <div className="approval-details">
            <Detail data={scope.approval} />
            <pre>{row.prompt}</pre>
          </div>
        </details>
      </div>
      <footer>
        <small role="status">{pending ? (en ? 'Checking decision…' : '正在核对决定…') : null}</small>
        <button type="button" className="outline" disabled={disabled} onClick={() => void decide('reject')}>
          {en ? 'Reject' : '拒绝'}
        </button>
        <button type="button" className="primary" disabled={disabled} onClick={() => void decide('approve')}>
          {en ? 'Approve once' : '仅批准本次'}
        </button>
      </footer>
    </section>
  );
}

function matchingPending(review: Review, run: string, project: Tools['project']) {
  const candidate = review.decision.candidate;
  const base = review.decision.base;
  return review.tickets.find(
    (ticket) =>
      ticket.state === 'pending' &&
      ticket.expires > Date.now() &&
      ticket.kind === 'apply' &&
      ticket.run === run &&
      ticket.project === project.id &&
      ticket.trust === project.trust &&
      ticket.base === base &&
      ticket.candidate === candidate,
  );
}

function ticketLabel(ticket: Ticket, en: boolean) {
  return en
    ? `Write ${ticket.files.length} file${ticket.files.length === 1 ? '' : 's'}`
    : `写回 ${ticket.files.length} 个文件`;
}

/**
 * Shows the complete candidate → recheck → write path under the original
 * answer. Full permission may advance only a one-file starter build that was
 * submitted and accepted in this window. Every other path remains an inline,
 * explicit action and never sends the user to another page.
 */
export function AutomaticBuildDelivery({
  tools,
  delivery,
  decisions,
  grant,
  run,
  session,
  epoch,
  enabled,
  active,
}: {
  tools: Tools;
  delivery: Delivery;
  decisions: Decisions;
  grant: Grant | undefined;
  run: string;
  session: string;
  epoch: number;
  enabled: boolean;
  active: boolean;
}) {
  const { request, error, lang: en, project } = tools;
  const canAct = enabled && active && tools.allow('work');
  const [loaded, setLoaded] = useState<{ epoch: number; run: string; review: Review }>();
  const [approval, setApproval] = useState<ApprovalRecord>();
  const [approvalError, setApprovalError] = useState(false);
  const [validTicket, setValidTicket] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [stageState, setStageState] = useState<Stage>('idle');
  const stageRef = useRef<Stage>('idle');
  const flow = useRef(0);
  const identity =
    project.id + ':' + project.trust + ':' + session + ':' + run + ':' + (canAct ? 'active' : 'paused');
  const identityRef = useRef(identity);
  const grantRef = useRef(grant);
  const automaticJob = useRef<string | undefined>(undefined);
  const automaticTicket = useRef<string | undefined>(undefined);
  const waitingFor = useRef<'verify' | 'recheck' | 'prepare' | 'confirm' | undefined>(undefined);
  const setStage = useCallback((next: Stage) => {
    stageRef.current = next;
    setStageState(next);
  }, []);

  // A project, session, permission object or active page change invalidates
  // all late callbacks. They may finish their host request, but cannot start a
  // new approval or write against the new view.
  useEffect(() => {
    if (identityRef.current !== identity || grantRef.current !== grant) {
      flow.current++;
      identityRef.current = identity;
      grantRef.current = grant;
      automaticJob.current = undefined;
      automaticTicket.current = undefined;
      waitingFor.current = undefined;
      setStage('idle');
      setApproval(undefined);
      setValidTicket(false);
    }
  }, [grant, identity, setStage]);

  const current = loaded?.epoch === epoch && loaded.run === run ? loaded.review : undefined;
  const candidate = current?.decision.candidate;
  const proof = current?.proof;
  const proofJob = proof?.job;
  const pending = current ? matchingPending(current, run, project) : undefined;
  const autoStarter = !!current?.create && current.changes.length === 1;

  useEffect(() => {
    if (!canAct || !run) {
      setLoaded(undefined);
      setAuthorized(false);
      return () => undefined;
    }
    let live = true;
    void request<Review>({ action: 'review', run })
      .then((review) => {
        if (live && review.decision.id === run) setLoaded({ epoch, run, review });
      })
      .catch(() => {
        if (live) setLoaded(undefined);
      });
    return () => {
      live = false;
    };
  }, [canAct, epoch, request, run]);

  useEffect(() => {
    const token = flow.current;
    if (!canAct || !grant || grant.mode !== 'full' || !session || !run) {
      setAuthorized(false);
      return;
    }
    let live = true;
    setAuthorized(false);
    void canAutomaticallyDeliver(request, grant, run, session).then(
      (ok) => {
        if (live && token === flow.current && grantRef.current === grant && ok) setAuthorized(true);
      },
      () => {
        if (live && token === flow.current) setAuthorized(false);
      },
    );
    return () => {
      live = false;
    };
  }, [canAct, grant, request, run, session]);

  useEffect(() => {
    setApproval(undefined);
    setApprovalError(false);
    if (!canAct || !current || proof?.state !== 'approval' || !proofJob || !candidate) return;
    const token = flow.current;
    let live = true;
    void findApproval(request, project, grant, proofJob, candidate).then(
      (record) => {
        if (live && token === flow.current) setApproval(record);
      },
      (reason) => {
        if (!live || token !== flow.current) return;
        setApprovalError(true);
        if (reason instanceof Error && !['CONFLICT', 'REVIEW'].includes(reason.message)) error(reason);
      },
    );
    return () => {
      live = false;
    };
  }, [canAct, candidate, current, error, grant, proof?.state, proofJob, project, request]);

  useEffect(() => {
    setValidTicket(false);
    if (!pending || !current) return;
    const token = flow.current;
    let live = true;
    void matchesInspection(pending, project, pending.id, pending).then((ok) => {
      if (live && token === flow.current) setValidTicket(ok);
    });
    return () => {
      live = false;
    };
  }, [current, pending, project]);

  useEffect(() => {
    if (
      !canAct ||
      !authorized ||
      !autoStarter ||
      !current ||
      stageRef.current === 'blocked' ||
      stageRef.current === 'done'
    )
      return;
    if (delivery.unconfirmed) {
      setStage('blocked');
      return;
    }
    if (
      delivery.busy ||
      !current.eligible ||
      !candidate ||
      !deliveryHint(current.delivery)?.kinds.includes('apply')
    )
      return;
    const token = flow.current;
    const live = () => token === flow.current && grantRef.current === grant && canAct && authorized;
    if (!proof) {
      if (waitingFor.current === 'verify') return;
      waitingFor.current = 'verify';
      setStage('verify');
      void delivery.submit({ action: 'verify', run, key: key(), candidate }).then((result) => {
        if (!live()) return;
        if (!result || typeof result['id'] !== 'string') {
          setStage('blocked');
          return;
        }
        automaticJob.current = result['id'];
        setStage('waiting');
      });
      return;
    }
    if (proof.candidate !== candidate || !proof.job || automaticJob.current !== proof.job) return;
    if (proof.state === 'approval') {
      if (!approval || approval.row.run !== proof.job || waitingFor.current === 'recheck') return;
      waitingFor.current = 'recheck';
      setStage('approval');
      void decisions
        .decide(proof.job, {
          approval: approval.row.id,
          digest: approval.row.digest,
          revision: approval.row.revision,
          decision: 'approve',
        })
        .then((ok) => {
          if (!live()) return;
          setStage(ok ? 'waiting' : 'blocked');
        });
      return;
    }
    if (['failed', 'cancelled', 'review'].includes(proof.state)) {
      setStage('blocked');
      return;
    }
    if (proof.state !== 'passed' || !proof.digest) return;
    if (!pending) {
      if (waitingFor.current === 'prepare') return;
      waitingFor.current = 'prepare';
      setStage('prepare');
      void delivery
        .submit({ action: 'prepare', kind: 'apply', key: key(), candidate, run, proof: proof.digest })
        .then((result) => {
          if (!live()) return;
          if (!result || typeof result['id'] !== 'string') {
            setStage('blocked');
            return;
          }
          automaticTicket.current = result['id'];
          setStage('waiting');
        });
      return;
    }
    if (automaticTicket.current !== pending.id || !validTicket || waitingFor.current === 'confirm') return;
    waitingFor.current = 'confirm';
    setStage('confirm');
    void delivery
      .submit({
        action: 'confirm',
        decision: 'approve',
        ticket: pending.id,
        digest: pending.digest,
        key: key(),
      })
      .then((result) => setStage(live() ? (result ? 'waiting' : 'blocked') : 'idle'));
  }, [
    approval,
    authorized,
    autoStarter,
    canAct,
    candidate,
    current,
    decisions,
    delivery,
    grant,
    pending,
    proof,
    run,
    setStage,
    validTicket,
  ]);

  if (!canAct || !current?.eligible || !current.changes.length) return null;
  const hint = deliveryHint(current.delivery);
  const applied = current.tickets.some(
    (ticket) =>
      ticket.run === run &&
      ticket.project === project.id &&
      ticket.trust === project.trust &&
      ticket.candidate === current.decision.candidate &&
      (ticket.state === 'applied' || ticket.state === 'committed'),
  );
  const retryable =
    !!proof && ['failed', 'cancelled'].includes(proof.state) && proof.test?.status !== 'failed';
  const autoStatus = stageState !== 'idle' ? <p role="status">{statusText(stageState, en)}</p> : null;
  const disabled = delivery.busy || !tools.allow('approval');

  async function verify() {
    if (disabled || !candidate || !hint?.kinds.includes('apply')) return;
    setStage('verify');
    const result = await delivery.submit({ action: 'verify', run, key: key(), candidate });
    if (result && typeof result['id'] === 'string') {
      automaticJob.current = result['id'];
      setStage('waiting');
    } else setStage('blocked');
  }
  async function prepare() {
    if (
      delivery.busy ||
      !candidate ||
      !proof?.digest ||
      proof.state !== 'passed' ||
      !hint?.kinds.includes('apply')
    )
      return;
    setStage('prepare');
    const result = await delivery.submit({
      action: 'prepare',
      kind: 'apply',
      key: key(),
      candidate,
      run,
      proof: proof.digest,
    });
    if (result && typeof result['id'] === 'string') {
      automaticTicket.current = result['id'];
      setStage('waiting');
    } else setStage('blocked');
  }
  async function confirm() {
    if (delivery.busy || !pending || !validTicket || !tools.allow('delivery')) return;
    setStage('confirm');
    const result = await delivery.submit({
      action: 'confirm',
      decision: 'approve',
      ticket: pending.id,
      digest: pending.digest,
      key: key(),
    });
    setStage(result ? 'waiting' : 'blocked');
  }

  return (
    <section className="automatic-delivery delivery-actions" aria-label={en ? 'Build delivery' : '构建交付'}>
      {autoStatus}
      {delivery.unconfirmed ? (
        <p role="alert" className="warning">
          {en
            ? 'The last delivery request was not confirmed. Check its original receipt before trying again.'
            : '上次交付请求未确认，请先核查原回执，不能重复发送。'}
          <button type="button" className="outline" onClick={() => void delivery.inspectOriginal()}>
            {en ? 'Check receipt' : '核查原回执'}
          </button>
        </p>
      ) : applied ? (
        <p role="status">{en ? 'Files written to the project.' : '文件已写回项目。'}</p>
      ) : proof?.state === 'approval' ? (
        approval ? (
          <RecheckApproval
            tools={tools}
            decisions={decisions}
            record={approval}
            onSettled={() => {
              setApproval(undefined);
              setStage('waiting');
            }}
          />
        ) : (
          <p role="status" className="muted">
            {approvalError
              ? en
                ? 'Approval changed. Refresh to check it again.'
                : '审批状态已变化，请刷新重新核对。'
              : en
                ? 'Checking the recheck approval…'
                : '正在核对复验审批…'}
            {approvalError && (
              <button type="button" className="outline" onClick={tools.refresh}>
                {en ? 'Refresh' : '重新核对'}
              </button>
            )}
          </p>
        )
      ) : proof && ['queued', 'running', 'completed'].includes(proof.state) ? (
        <p role="status" className="muted">
          {en ? 'The fixed test is running…' : '固定测试正在运行…'}
        </p>
      ) : proof?.state === 'failed' && proof.test?.status === 'failed' ? (
        <p role="alert" className="warning">
          {en
            ? `The pinned test failed with exit code ${proof.test.exit}. Request a correction to create a new candidate.`
            : `原测试未通过，退出码 ${proof.test.exit}。请请求修正并生成新的候选。`}
        </p>
      ) : retryable ? (
        <button type="button" className="outline" disabled={disabled} onClick={() => void verify()}>
          {en ? 'Retry fixed check' : '重试固定复验'}
        </button>
      ) : !proof ? (
        <button
          type="button"
          className="outline"
          disabled={disabled || !hint?.kinds.includes('apply')}
          onClick={() => void verify()}
        >
          {en ? 'Verify candidate' : '复验候选'}
        </button>
      ) : proof.state === 'passed' && proof.digest && pending ? (
        <fieldset className="delivery-ticket-inline" aria-label={en ? 'Write-back receipt' : '写回单据'}>
          <span>
            {ticketLabel(pending, en)} · <code>{pending.files.join(', ')}</code>
          </span>
          <button
            type="button"
            className="primary"
            disabled={delivery.busy || !validTicket || !tools.allow('delivery')}
            onClick={() => void confirm()}
          >
            {en ? 'Confirm write' : '确认写回'}
          </button>
        </fieldset>
      ) : proof.state === 'passed' && proof.digest && hint?.kinds.includes('apply') ? (
        <button
          type="button"
          className="outline"
          disabled={delivery.busy || !tools.allow('delivery')}
          onClick={() => void prepare()}
        >
          {en ? 'Prepare write' : '准备写回'}
        </button>
      ) : (
        <p role="status" className="muted">
          {en ? 'Waiting for the candidate status…' : '正在等待候选状态…'}
        </p>
      )}
    </section>
  );
}
