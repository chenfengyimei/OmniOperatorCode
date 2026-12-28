import { type ReactNode, type RefObject, useEffect, useState } from 'react';
import { createdFiles } from './change-index.js';
import { Changes, type Review, type ReviewNavigation } from './changes.js';
import type { ChangeAnchor, Tools } from './channel.js';
import { key } from './channel.js';
import { useReceiptHeading } from './focus.js';
import { deliveryHint, type Ticket } from './intent.js';
import type { useDelivery } from './receipt.js';
import { TestSummary, TicketSummary } from './review-summary.js';
import { InspectTicket, unresolved, useDeadline } from './ticket.js';
import { Confirm, Empty, Status, when } from './ui.js';

export type Delivery = ReturnType<typeof useDelivery>;

export function DeliveryNotice({ delivery, en }: { delivery: Delivery; en: boolean }) {
  const active = delivery.sending || delivery.checking;
  const heading = useReceiptHeading(active);
  const { unconfirmed, receipt } = delivery;
  return (
    <>
      <h3 ref={heading} tabIndex={-1} className="delivery-heading">
        {en ? 'Delivery and receipts' : '交付与单据'}
      </h3>
      {(unconfirmed || active || receipt) && (
        <div
          className="delivery-receipt"
          role="status"
          data-intent={unconfirmed?.key}
          data-reference={delivery.reference}
        >
          {unconfirmed ? (
            <>
              <p>
                {receipt === 'checking'
                  ? en
                    ? 'Still unconfirmed. Do not resubmit.'
                    : '交付请求仍待核查，请勿重复提交。'
                  : en
                    ? 'No reply. Check the original request before continuing.'
                    : '未收到明确回执，请先核查原交付请求。'}
              </p>
              <span>
                {unconfirmed.action === 'prepare'
                  ? en
                    ? 'Prepare receipt'
                    : '准备单据'
                  : en
                    ? 'Confirm changes'
                    : '确认操作'}
              </span>

              <button
                type="button"
                className="outline"
                disabled={active}
                onClick={() => void delivery.inspectOriginal()}
              >
                {en ? 'Check original delivery request' : '核查原交付请求'}
              </button>
            </>
          ) : active ? (
            <p>{en ? 'Waiting for a receipt…' : '正在等待交付回执…'}</p>
          ) : receipt === 'accepted' ? (
            <p>
              {en
                ? 'Request accepted. Check the receipt for the actual outcome.'
                : '原交付请求已受理，实际结果请核对单据。'}{' '}
            </p>
          ) : (
            <p>
              {delivery.reason === 'CONFLICT'
                ? en
                  ? 'Request declined. Check the receipt, changed files and Git index before continuing.'
                  : '原交付请求已拒绝。请先核对单据、文件变动与暂存区。'
                : en
                  ? 'Request declined. Check the latest state before continuing.'
                  : '原交付请求已拒绝，请先核对最新状态。'}
            </p>
          )}
        </div>
      )}
    </>
  );
}
export function TicketView({
  tools,
  delivery,
  stale,
  ticket: t,
  review,
  epoch,
}: {
  tools: Tools;
  delivery: Delivery;
  stale: boolean;
  ticket: Ticket;
  review?: Review;
  epoch: number;
}) {
  const { request, error, lang: en } = tools;
  const expired = useDeadline(t.state === 'pending' ? t.expires : undefined);
  const [checked, setChecked] = useState<{ epoch: number; value: Review }>();
  useEffect(() => {
    if (review || t.state !== 'pending' || expired || !epoch) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request<Review>({ action: 'review', run: t.run }, signal)
      .then((value) => {
        if (!signal.aborted) setChecked({ epoch, value });
      })
      .catch((e) => {
        if (!signal.aborted) error(e);
      });
    return () => {
      controller.abort();
    };
  }, [epoch, request, error, review, t.run, t.state, expired]);
  const source = review ?? (checked?.epoch === epoch ? checked.value : undefined);
  const hint = deliveryHint(source?.delivery);
  const canApprove =
    source?.eligible === true &&
    !!hint &&
    hint.pendingUntil >= t.expires &&
    hint.kinds.includes(t.kind) &&
    t.project === tools.project.id &&
    t.trust === tools.project.trust &&
    source.decision.id === t.run &&
    source.decision.base === t.base &&
    source.decision.candidate === t.candidate &&
    source.proof?.candidate === t.candidate &&
    source.proof.state === 'passed' &&
    !!source.proof.digest;
  const label = {
    apply: en ? 'Apply' : '写回',
    undo: en ? 'Undo' : '撤销',
    commit: en ? 'Local commit' : '本地提交',
  }[t.kind];
  return (
    <article className="record" data-ticket={t.id}>
      <div className="bar">
        <b>{label}</b>
        <span className="spacer" />
        <Status en={en} state={unresolved(t) ? 'review' : expired ? 'expired' : t.state} />
      </div>
      {unresolved(t) && (
        <p className="warning" role="status">
          {en
            ? 'Outcome unconfirmed. Check this receipt and the files locally before settling. Do not repeat the operation.'
            : '交付结果未确认。请按原单据核查文件及提交，在本机核销前不要重复操作。'}
        </p>
      )}
      <p className="muted break">
        {t.files.join(' · ')}
        {t.branch && ' · ' + t.branch}
      </p>
      {t.state === 'pending' && (
        <>
          <small>
            {en ? 'Expires' : '有效至'} {when(t.expires)}
          </small>
          <footer>
            {(['reject', 'approve'] as const).map((decision) => (
              <Confirm
                key={decision}
                label={decision === 'approve' ? (en ? 'Confirm ' : '确认') + label : en ? 'Reject' : '拒绝'}
                title={label}
                primary={decision === 'approve'}
                disabled={
                  expired ||
                  delivery.busy ||
                  stale ||
                  (decision === 'approve' && !canApprove) ||
                  !tools.allow(t.kind === 'commit' ? 'git' : 'delivery')
                }
                run={async () => {
                  if (t.expires <= Date.now() || (decision === 'approve' && !canApprove)) return;
                  await delivery.submit({
                    action: 'confirm',
                    decision,
                    ticket: t.id,
                    digest: t.digest,
                    key: key(),
                  });
                }}
              >
                {expired && (
                  <p role="status" className="warning">
                    {en ? 'This receipt has expired.' : '单据已过期，不能继续确认。'}
                  </p>
                )}
                <TicketSummary ticket={t} en={en} />
              </Confirm>
            ))}
          </footer>
        </>
      )}
      {!stale && <InspectTicket key={epoch + '/' + t.digest} tools={tools} id={t.id} original={t} />}
    </article>
  );
}
function deliveryGuidance(en: boolean, pending: boolean, kinds: Ticket['kind'][], review: Review) {
  if (pending)
    return en
      ? 'A receipt is still pending. Check the original in Recovery before starting another action.'
      : '还有单据待决定。请先到“核查与恢复”查看原单。';
  const created = createdFiles(review).size;
  const mixed = created > 0 && created < review.changes.length;
  if (created && kinds.includes('apply') && review.proof?.state !== 'passed')
    return en
      ? 'Review the new file, then verify it again to enable writing.'
      : '核对新文件内容后，点「复验原候选」。通过后即可准备写回。';
  if (mixed && kinds.includes('apply'))
    return en
      ? 'Confirm to update existing files and create the new files. A conflicting path blocks the write.'
      : '确认后会修改已有文件并创建新文件。新文件路径被占用时会停止写回。';
  if (mixed && kinds.includes('undo'))
    return en
      ? 'Undo restores modified files and removes files created in this change. Later edits block undo.'
      : '撤销会还原已修改的文件并移除本次新增文件。后续改动会阻止撤销。';
  if (created && kinds.includes('apply'))
    return en
      ? 'Confirm to create the new file. Existing files will never be overwritten.'
      : '确认写回后创建新文件，已有同名文件不会被覆盖。';
  if (created && kinds.includes('undo'))
    return en
      ? 'Undo removes the new file only if it has not changed.'
      : '新文件已写回。撤销将删除本次创建的文件，文件有改动时会阻止撤销。';
  if (created && review.tickets.some((t) => t.state === 'restored'))
    return en
      ? 'Creation undone. Start a new build to create a file.'
      : '已撤销新建文件。可以回到会话重新构建。';
  if (!kinds.length)
    return en
      ? 'Delivery is unavailable. Check the original receipt and local service before continuing.'
      : '交付暂不可用。请先核查原单据和本机服务。';
  if (kinds.includes('apply'))
    return en
      ? 'Undo and local commit are available only after writing the files.'
      : '写回后才能撤销或本地提交。';
  return en
    ? 'Already written. Review the files before undoing or committing locally.'
    : '已写回。请核对文件后再撤销或本地提交。';
}

export function ReviewPane({
  session,
  closeInspector,
  tools,
  delivery,
  run,
  epoch,
  attach,
  evidence = false,
  readOnly = false,
  navigation,
  info,
}: {
  session: string;
  info?: ReactNode;
  navigation?: ReviewNavigation;
  readOnly?: boolean;
  closeInspector: RefObject<HTMLButtonElement | null>;
  tools: Tools;
  delivery: Delivery;
  run: string;
  epoch: number;
  attach: (anchor: ChangeAnchor, origin: string) => boolean;
  evidence?: boolean;
}) {
  const { request, error, refresh, lang: en } = tools;
  const [page, set] = useState<{ review: Review; revision: number; epoch: number }>();
  // The parent is keyed by project, trust and host generation. Preserve this
  // run's layout and receipts while a refresh is pending. Only fresh data can
  // enable a quote, verification or delivery. Failed reads clear the old page.
  const v = epoch && page?.review.decision.id === run ? page.review : undefined;
  const revision = delivery.revision;
  const stale = page?.revision !== revision || page.epoch !== epoch;
  useEffect(() => {
    if (!epoch) return;
    if (!run) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request<Review>({ action: 'review', run }, signal)
      .then((x) => {
        if (signal.aborted) return;
        if (x.decision.id !== run) throw Error('CONFLICT');
        set({ review: x, revision, epoch });
      })
      .catch((e) => {
        if (!signal.aborted) {
          set(undefined);
          error(e);
        }
      });
    return () => {
      controller.abort();
    };
  }, [request, error, run, epoch, revision]);
  const hint = deliveryHint(v?.delivery);
  const deadline = stale ? undefined : hint?.pendingUntil || undefined;
  const elapsed = useDeadline(deadline);
  // The browser clock can request a read, never release a host hold.
  useEffect(() => {
    if (elapsed && deadline) refresh();
  }, [elapsed, deadline, refresh]);
  if (!run || !v || v.decision.id !== run)
    return (
      <>
        {!evidence && navigation?.actions}
        <Empty icon={evidence ? 'shield' : 'diff'}>
          {en ? 'Select a verified candidate from the conversation.' : '在对话中选择已验证的候选版本。'}
        </Empty>
      </>
    );
  const { proof, decision, changes } = v;
  const candidate = decision.candidate;
  const added = createdFiles(v);
  // A provider interruption or explicit cancellation can be retried with the
  // same immutable candidate. A recorded test failure is a real result and
  // must remain read-only until the user requests a new build.
  const retryableProof =
    !!proof && ['failed', 'cancelled'].includes(proof.state) && proof.test?.status !== 'failed';
  const blocked = readOnly || delivery.busy || stale || v.tickets.some(unresolved);
  const pending = !!deadline || v.tickets.some((t) => t.state === 'pending' && t.expires > Date.now());
  const committed = v.tickets.some((t) => t.state === 'committed');
  const kinds = hint?.kinds ?? [];
  const details = (
    <section className="contents">
      {info}
      <div className="bar">
        <b>{en ? 'Proposed changes' : '本次修改'}</b>
        {stale && <small role="status">{en ? 'Checking for updates…' : '正在核对最新结果…'}</small>}
        <span className="spacer" />
        <small>
          {changes.length} {en ? 'files' : '个文件'}
        </small>
      </div>

      {added.size > 0 && (
        <p>
          {changes.length
            ? en
              ? 'New file'
              : '新增文件'
            : en
              ? 'No usable content generated. Try a smaller task in Super or Work.'
              : '未生成可用内容，请缩小需求后重新构建。'}{' '}
          <code>{[...added].join(' · ')}</code>
        </p>
      )}
      <TestSummary review={v} en={en} />
      {proof && (
        <p className="bar">
          {en ? 'Recheck' : '再次检查'} <Status state={proof.state} en={en} />{' '}
        </p>
      )}
      {proof?.state === 'failed' && proof.test?.status === 'failed' && (
        <p role="alert" className="warning">
          {en
            ? `The pinned test failed with exit code ${proof.test.exit}. Write-back is blocked. Request a correction in Super or Work, then verify the new candidate.`
            : `原测试未通过，退出码 ${proof.test.exit}。已阻止写回。可用 Super 或 Work 请求修正，再复验新候选。`}
        </p>
      )}
      {!readOnly && v.eligible && changes.length > 0 && (!proof || retryableProof) ? (
        <footer>
          <Confirm
            key={candidate}
            focusAfterSubmit={closeInspector}
            label={en ? 'Verify again' : '复验原候选'}
            title={en ? 'Run the pinned suite' : '使用原验证套件'}
            disabled={blocked || pending || committed || !kinds.includes('apply') || !tools.allow('approval')}
            run={async () => {
              await delivery.submit({ action: 'verify', run, key: key(), candidate });
            }}
          >
            <p>{changes.map((change) => change.file).join(' · ')}</p>
            <p>
              {retryableProof
                ? en
                  ? 'The previous check did not settle. Retry the same pinned suite. No candidate bytes will change.'
                  : '上次复验没有完成。可以重试同一固定测试，不会改变候选文件。'
                : en
                  ? 'Approve the original test suite in chat. The files will stay unchanged.'
                  : '提交后可在会话中允许再次运行原测试，文件内容不会改变。'}
            </p>
          </Confirm>
        </footer>
      ) : (
        <div role="status">
          {(readOnly || !v.eligible || !changes.length || committed) && (
            <p>{en ? 'Read only' : '只读记录'}</p>
          )}
          {!v.eligible && changes.length > 0 && (
            <p className="muted">
              {en
                ? 'Delivery paused because this review is outside the delivery window or lacks build evidence.'
                : '此评审已超出可交付范围，或缺少完整的构建证据，已暂停交付。'}
            </p>
          )}
        </div>
      )}
      {(delivery.unconfirmed ||
        v.tickets.length > 0 ||
        (v.eligible && changes.length > 0 && proof?.state === 'passed')) && (
        <DeliveryNotice delivery={delivery} en={en} />
      )}
      {v.eligible && changes.length > 0 && !committed && !blocked && (
        <p className="muted" role="status">
          {deliveryGuidance(en, pending, kinds, v)}
        </p>
      )}
      {!readOnly &&
        v.eligible &&
        changes.length > 0 &&
        proof?.state === 'passed' &&
        proof.digest &&
        proof.candidate === candidate &&
        !committed && (
          <footer>
            {(['apply', 'undo', 'commit'] as const)
              .filter((kind) => !added.size || kinds.includes(kind))
              .map((kind) => (
                <button
                  type="button"
                  className="outline"
                  key={kind}
                  disabled={
                    blocked ||
                    pending ||
                    !kinds.includes(kind) ||
                    !tools.allow(kind === 'commit' ? 'git' : 'delivery')
                  }
                  onClick={() =>
                    void delivery.submit({
                      action: 'prepare',
                      kind,
                      key: key(),
                      candidate,
                      run,
                      proof: proof.digest ?? '',
                    })
                  }
                >
                  {
                    {
                      apply: en ? 'Prepare write' : '准备写回',
                      undo: en ? 'Prepare undo' : '准备撤销',
                      commit: en ? 'Prepare commit' : '准备提交',
                    }[kind]
                  }
                </button>
              ))}
          </footer>
        )}
      {!readOnly &&
        v.tickets
          .toReversed()
          .map((t) => (
            <TicketView
              key={t.id + t.digest + t.state}
              tools={tools}
              delivery={delivery}
              stale={stale}
              ticket={t}
              review={v}
              epoch={epoch}
            />
          ))}
    </section>
  );
  if (evidence) return details;
  return (
    <Changes
      tools={tools}
      session={session}
      key={JSON.stringify([run, decision.base, candidate])}
      review={v}
      link={{ run, base: decision.base, candidate }}
      en={en}
      refresh={refresh}
      stale={stale}
      navigation={navigation}
      attention={
        pending ||
        readOnly ||
        !!delivery.unconfirmed ||
        v.tickets.some(unresolved) ||
        proof?.state === 'failed'
      }
      attach={!stale && tools.allow('chat') ? (ref) => attach(ref, session) : undefined}
    >
      {details}
    </Changes>
  );
}
