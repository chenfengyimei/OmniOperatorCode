import type { BuildOptions, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { eventRequest } from './request-text.js';
import { buildPreflightIssue } from './build-preflight.js';
import { type Conversation, key, matchesSource, NotSent, type SourcePage, type Tools } from './channel.js';
import { bindWrite, matchesRun, recoverIntent } from './intent.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import type { ChatProps, Submission, ChatHistory } from './conversation-types.js';
import type { DraftEditor } from './composer-draft.js';
import type { ComposerModel } from './composer-model.js';
import type { ComposerPreview } from './composer-preview.js';

export type ComposerSend = ReturnType<typeof useComposerSend>;

// Enter is held locally only during preflight. Once pinned, an uncertain
// host write is resolved by the original receipt instead of a second send.
export function useComposerSend(
  props: Pick<
    ChatProps,
    | 'tools'
    | 'session'
    | 'snapshot'
    | 'anchor'
    | 'obscured'
    | 'projectResults'
    | 'sendKey'
    | 'defaultFollowUp'
    | 'build'
    | 'expire'
  >,
  { headPage }: Pick<ChatHistory, 'headPage'>,
  editor: DraftEditor,
  model: ComposerModel,
  preparation: ComposerPreview,
) {
  const { tools, session, snapshot, anchor } = props;
  const { request, error, refresh } = tools;
  const {
    canRead,
    source,
    current,
    conflict,
    worker,
    mode,
    value,
    openSession,
    loadingDraft,
    showNotSent,
    expired,
    unavailable,
    waitingForDraft,
    composing,
    ime,
    sending,
    writes,
  } = editor;
  const { active, accepted, receiving, pin, keepAfterRefusal, keepDraft } = writes;
  const {
    tuning,
    activeModel,
    loadingDefault,
    models,
    grant,
    newPermission,
    saved,
    ready,
    savingPermission,
    modelOverride,
    submitted,
  } = model;
  const {
    sendMode,
    inspect,
    concurrent,
    preview,
    buildState,
    waitingForBuild,
    buildIssue,
    preflight,
    recheckDefaults,
    buildBlocked,
    tooLong,
    messageText,
    annotationsInvalid,
    checkBuild,
    followUp,
  } = preparation;
  // Enter during a read-only preflight belongs to this exact composer.
  // Drop it on edits, navigation, changes of authority, or a hidden page.
  const visit = useRef(0);
  // A retained pane disconnects layout effects while hidden. A delayed
  // Enter must not be revived when the same editor becomes visible again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each visit owns its read-only checks.
  useLayoutEffect(() => {
    const invalidate = () => {
      visit.current++;
    };
    document.addEventListener('visibilitychange', invalidate);
    return () => {
      invalidate();
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [canRead, props.obscured, session, request]);
  const [queuedSend, queueSend] = useState<{
    visit: number;
    scope: string;
    restoring?: { session: string; text: string };
    request: Tools['request'];
    deadline: number;
    after: string | undefined;
    rescanFrom?: number;
  }>();
  const previousChange =
    props.projectResults && engineeringMode(sendMode) && !inspect
      ? headPage?.items.find(
          (r) => r.session === session && (r.delivery === 'working' || r.delivery === 'ask'),
        )
      : undefined;
  const queueAtHost =
    concurrent ||
    (tools.teams && !anchor && previousChange?.delivery === 'working' && preview?.issue === 'none');
  const waitForChange =
    !queueAtHost && previousChange?.delivery === 'working' && previousChange.state !== 'paused'
      ? previousChange.id
      : undefined;
  const sendScope = JSON.stringify([
    tools.project.id,
    tools.project.trust,
    tools.generation,
    session,
    current?.revision,
    worker,
    mode,
    sendMode,
    props.sendKey,
    props.defaultFollowUp,
    value,
    anchor,
    tuning.selected,
    tuning.binding,
    activeModel?.provider,
    activeModel?.model,
    loadingDefault ? snapshot.model?.revision : models.data?.revision,
    grant?.mode ?? (!session ? newPermission : undefined),
    grant?.permissionRevision,
    saved?.revision ?? (loadingDefault && openSession && models.remember ? 0 : undefined),
    anchor ? snapshot.index : undefined,
  ]);
  // Waiting for the directory or a draft may legitimately change readiness.
  // Once final checks start, every input to the write must stay current.
  const checking = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: invalidate the in-flight read on a changed selection or authority.
  useLayoutEffect(() => {
    return () => {
      checking.current++;
    };
  }, [sendScope, snapshot.index, conflict, expired, ready, savingPermission]);
  // A previous save can finish between two defaults polls. Retain this
  // exact send while the host checks the new file state, including when
  // the previous turn stopped to protect an external edit.
  const staleBusy =
    props.projectResults &&
    !anchor &&
    !previousChange &&
    !concurrent &&
    buildState === 'busy' &&
    preview?.kind === 'change' &&
    preview.issue === 'stale';
  const starting = !inspect && (waitingForBuild || buildIssue === 'checking' || staleBusy);
  // A deliberate send can refresh a stale automatic scope once. Manual
  // scopes and attached source locations need their original revision.
  const canRescan =
    props.projectResults &&
    !anchor &&
    !previousChange &&
    !concurrent &&
    !buildIssue &&
    buildState === 'ready' &&
    preview?.kind === 'change' &&
    preview.issue === 'stale';
  const rescan = useEffectEvent(() => void props.build.rescan());
  const preparingSend =
    loadingDefault ||
    loadingDraft ||
    !!(
      engineeringMode(sendMode) &&
      preview !== null &&
      (preflight.pending ||
        canRescan ||
        (!concurrent &&
          (starting || waitForChange) &&
          (!preview || ['environment', 'stale', 'none'].includes(preview.issue))))
    );
  useEffect(() => {
    if (staleBusy && queuedSend) recheckDefaults();
  }, [staleBusy, queuedSend, recheckDefaults]);
  const finishSend = useEffectEvent(() => void send());
  const stopWaiting = useEffectEvent((code: string) => {
    queueSend(undefined);
    showNotSent(code);
  });
  const previousOutcome = queuedSend?.after
    ? headPage?.items.find((r) => r.session === session && r.id === queuedSend.after)?.delivery
    : undefined;
  const invalidSend =
    !canRead ||
    props.obscured ||
    !!expired ||
    unavailable ||
    !!conflict ||
    (!ready && !loadingDefault) ||
    savingPermission ||
    (waitingForDraft && !loadingDraft) ||
    composing;
  const canSend =
    !invalidSend &&
    !tooLong &&
    !annotationsInvalid &&
    !!messageText.trim() &&
    (preparingSend || (!buildBlocked && ready && !waitingForDraft));
  useEffect(() => {
    if (!queuedSend) return;
    if (queuedSend.visit !== visit.current) return queueSend(undefined);
    const same = queuedSend.scope === sendScope && queuedSend.request === request;
    if (
      !same &&
      queuedSend.restoring?.session === session &&
      queuedSend.restoring.text === value &&
      queuedSend.request === request &&
      !invalidSend &&
      !document.hidden
    )
      return stopWaiting('SEND_SETTINGS_CHANGED');
    if (!same || invalidSend || document.hidden) return queueSend(undefined);
    const remaining = queuedSend.deadline - Date.now();
    if (remaining <= 0) return stopWaiting('SEND_TIMEOUT');
    if (
      queuedSend.after &&
      waitForChange !== queuedSend.after &&
      previousOutcome !== 'saved' &&
      !(queueAtHost && previousChange?.id === queuedSend.after && previousOutcome === 'working')
    )
      return stopWaiting('PREVIOUS_STOPPED');
    if (canRescan && queuedSend.rescanFrom === undefined) {
      queueSend({ ...queuedSend, rescanFrom: snapshot.index });
      rescan();
      return;
    }
    if (
      queuedSend.rescanFrom !== undefined &&
      !starting &&
      !preflight.pending &&
      (canRescan || buildState !== 'ready' || snapshot.index <= queuedSend.rescanFrom)
    )
      return stopWaiting('PROJECT_CHANGED');
    if (!preparingSend) {
      queueSend(undefined);
      if (!buildBlocked) finishSend();
      return;
    }
    const cancel = () => queueSend(undefined);
    const timer = window.setTimeout(() => stopWaiting('SEND_TIMEOUT'), remaining);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [
    queuedSend,
    session,
    value,
    sendScope,
    invalidSend,
    preparingSend,
    buildBlocked,
    request,
    waitForChange,
    queueAtHost,
    previousChange?.id,
    previousOutcome,
    canRescan,
    snapshot.index,
    buildState,
    starting,
    preflight.pending,
  ]);
  async function send() {
    showNotSent(undefined);
    if (!canSend || document.hidden || ime.current || sending.current) return;
    if (preparingSend) {
      queueSend(
        (queued) =>
          queued ?? {
            visit: visit.current,
            scope: sendScope,
            request,
            deadline: Date.now() + 120000,
            after: waitForChange,
            ...((loadingDraft || (openSession && loadingDefault)) && { restoring: { session, text: value } }),
          },
      );
      return;
    }
    // A pointer click moves focus to the submit button before the form event.
    // Keep the editor focused while the request is in flight so the composer
    // never loses its caret when the session is promoted.
    const draft = writes.begin();
    const origin = visit.current;
    const selection = checking.current;
    const stale = () => origin !== visit.current || selection !== checking.current || document.hidden;
    let target: Conversation | undefined = current;
    let submission: Submission | undefined;
    try {
      if (engineeringMode(sendMode) && !inspect && !concurrent) {
        if (previousChange && !queueAtHost) throw new NotSent('PREVIOUS_PENDING');
        const readiness = await checkBuild();
        if (stale()) return;
        const issue = buildPreflightIssue(readiness, modelOverride, !readiness);
        if (issue) throw new NotSent(issue === 'model' ? 'BUILD_MODEL' : 'BUILD_ENVIRONMENT');
      }
      if (source) {
        const { file, digest, index, line, end } = source;
        try {
          const page = await request<SourcePage>({
            action: 'source',
            file,
            digest,
            index,
            after: line - 1,
          });
          if (stale()) return;
          if (!matchesSource(source, line - 1, end, page)) throw Error('CONFLICT');
        } catch (reason) {
          if (stale()) return;
          if (reason instanceof Error && ['CONFLICT', 'DENIED'].includes(reason.message)) {
            props.expire(source, session);
            refresh();
          } else error(reason);
          return;
        }
      }
      let created = false;
      if (!target) {
        const create = {
          action: 'create',
          title:
            (worker ? (worker.role === 'developer' ? 'Worker · ' : 'Reviewer · ') : '') +
            Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, 48).join(''),
          ...(worker && { worker }),
          key: key(),
        } satisfies WebCommand;
        const creating = {
          key: create.key,
          action: 'create' as const,
          binding: bindWrite(tools.project, create),
        };
        pin(creating);
        const opened = await request<Conversation & { project: string }>(create).catch(
          async (error: unknown) => {
            if (!props.projectResults || error instanceof NotSent || !active(creating)) throw error;
            const receipt = await recoverIntent(request, creating, creating.binding);
            if (receipt?.state === 'declined') throw new NotSent(receipt.reason ?? 'DENIED');
            if (!receipt?.reference || !active(creating)) throw error;
            const { current } = await request<ThreadPage>({
              action: 'thread',
              session: receipt.reference,
              after: 0,
              watermark: 0,
            });
            if (
              !active(creating) ||
              current.id !== receipt.reference ||
              current.revision !== receipt.revision ||
              current.state !== 'open'
            )
              throw error;
            return { ...current, project: tools.project.id };
          },
        );
        if (
          !opened.id ||
          (worker &&
            (opened.id === worker.session || opened.project !== tools.project.id || opened.state !== 'open'))
        )
          throw Error('REVIEW');
        target = opened;
        created = true;
      }
      if (!writes.mounted()) return;
      const body = {
        key: key(),
        text: messageText,
        mode: sendMode,
        ...(sendMode === 'ask' &&
          tools.externalEvents &&
          !anchor &&
          (mode === 'build' || worker) &&
          eventRequest(value) && { externalAccess: true as const }),
        ...(tools.families && { family: mode === 'build' ? ('super' as const) : ('direct' as const) }),
        revision: target.revision,
        session: target.id,
        ...(props.projectResults &&
          models.data &&
          (concurrent || (preview?.kind === 'change' && preview.issue === 'none')) &&
          engineeringMode(sendMode) && {
            ...(tools.budgets && sendMode === 'build' && { budgetPrompt: true as const }),
            saveToProject: grant?.mode === 'full' ? (session ? (grant.permissionRevision ?? 0) : 1) : 0,
          }),
        ...(models.data && {
          binding: {
            revision: models.data.revision,
            ...tuning.selected,
            ...tuning.binding,
            ...(!session && grant && { initialPermission: grant.mode }),
          },
        }),
      };
      let message: Extract<WebCommand, { action: 'submit' | 'feedback' }>;
      if (anchor && 'run' in anchor) {
        const { run, ...change } = anchor;
        message = { action: 'feedback', ...body, run, change };
      } else
        message = { action: 'submit', ...body, ...(followUp && { followUp }), ...(anchor ? { anchor } : {}) };
      const command: Submission = {
        key: body.key,
        action: message.action,
        ...(body.family && { family: body.family }),
        binding: bindWrite(tools.project, message),
        target: target.id,
        text: value,
        ...(created && { created: true, title: target.title }),
        ...(source && { source }),
        draft,
      };
      submission = command;
      pin(command);
      const result = await request<Record<string, unknown>>(message).catch(async (error: unknown) => {
        if (!props.projectResults || error instanceof NotSent || !active(command)) throw error;
        const receipt = await recoverIntent(request, command, command.binding);
        // A plain submission has already passed the wire length check. Only
        // a confirmed intake refusal can identify saturation. Project spend
        // is checked later, when a run actually starts.
        if (receipt?.state === 'declined' && receipt.reason === 'BUDGET' && !anchor)
          throw new NotSent('QUEUE_FULL');
        if (receipt?.state === 'declined') throw new NotSent(receipt.reason ?? 'DENIED');
        if (receipt?.state !== 'accepted' || !active(command)) throw error;
        return { id: receipt.reference, session: command.target };
      });
      if (!matchesRun(command.target, result)) throw Error('REVIEW');
      if (active(command)) submitted(command, message, result);
      await accepted(command);
    } catch (e) {
      if (receiving()) {
        if (e instanceof NotSent) {
          if (submission) await keepAfterRefusal(submission);
          else keepDraft(target?.id, source);
          // A simultaneous edit from another session can win after preflight.
          // Only classify a confirmed refusal. Never retry the submission.
          const busyProject =
            submission &&
            props.projectResults &&
            engineeringMode(sendMode) &&
            e.message === 'CONFLICT' &&
            (await request<BuildOptions>({ action: 'buildOptions' }).catch(() => undefined))?.busy;
          if (busyProject) showNotSent('PROJECT_BUSY');
          else if (['QUEUE_FULL', 'PREVIOUS_PENDING', 'BUILD_ENVIRONMENT', 'BUILD_MODEL'].includes(e.message))
            showNotSent(e.message);
          else error(e);
        } else error(Error('REVIEW'));
      }
      refresh();
    } finally {
      writes.finish();
    }
  }
  return { canSend, preparingSend, queuedSend, waitForChange, starting, canRescan, send };
}
