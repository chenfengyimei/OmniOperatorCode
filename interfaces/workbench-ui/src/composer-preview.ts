import type { Readiness } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type BuildPreflightIssue,
  buildPreflightIssue,
  defaultBuildText,
  preparing,
} from './build-preflight.js';
import { reviewNotes } from './change-feedback.js';
import type { Run } from './channel.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import { discussion, eventRequest } from './request-text.js';
import { useTurnPreview } from './turn-preview.js';
import type { ChatProps, ChatHistory } from './conversation-types.js';
import type { DraftEditor } from './composer-draft.js';
import type { ComposerModel } from './composer-model.js';

export type ComposerPreview = ReturnType<typeof useComposerPreview>;

// Preview and readiness are read-only. Only the send hook can create a turn.
export function useComposerPreview(
  props: Pick<
    ChatProps,
    | 'tools'
    | 'session'
    | 'anchor'
    | 'snapshot'
    | 'build'
    | 'obscured'
    | 'longTurns'
    | 'workerRunning'
    | 'turnPreview'
    | 'defaultFollowUp'
    | 'epoch'
  >,
  { thread, headPage }: ChatHistory,
  {
    mode,
    canRead,
    value,
    family,
    worker,
  }: Pick<DraftEditor, 'mode' | 'canRead' | 'value' | 'family' | 'worker'>,
  {
    loadingDefault,
    activeModel,
    models,
    tuning,
    modelOverride,
  }: Pick<ComposerModel, 'loadingDefault' | 'activeModel' | 'models' | 'tuning' | 'modelOverride'>,
) {
  const { tools, session, anchor, snapshot, epoch } = props;
  const { request, lang: en } = tools;
  const [buildCheck, setBuildCheck] = useState<
    { status: 'idle' | 'checking' | 'error' } | { status: 'ready'; readiness: Readiness }
  >({ status: 'idle' });
  // Super and Work share the same environment. Switching between them must
  // not invalidate a result (or a read in flight). Sending still checks afresh.
  const needsEnvironment = engineeringMode(mode);
  const checkSequence = useRef(0);
  const { state: buildState, check: recheckDefaults } = props.build;
  // Paired pages can read an existing declaration but never receive the
  // direct window's automatic setup projection.
  const awaitingDefaults = props.build.enabled && buildState === undefined;
  const checkBuild = useCallback(async () => {
    const id = ++checkSequence.current;
    setBuildCheck({ status: 'checking' });
    try {
      const readiness = await request<Readiness>({ action: 'readiness' });
      if (id !== checkSequence.current) return undefined;
      setBuildCheck({ status: 'ready', readiness });
      if (readiness.state === 'expiring' || readiness.state === 'expired') recheckDefaults();
      return readiness;
    } catch {
      if (id === checkSequence.current) setBuildCheck({ status: 'error' });
      return undefined;
    }
  }, [request, recheckDefaults]);
  useEffect(() => {
    if (!needsEnvironment || !canRead || props.obscured || awaitingDefaults || preparing(buildState)) {
      checkSequence.current++;
      setBuildCheck({ status: 'idle' });
      return;
    }
    void checkBuild();
  }, [needsEnvironment, canRead, props.obscured, checkBuild, awaitingDefaults, buildState]);
  useEffect(() => {
    if (buildCheck.status !== 'ready' || buildCheck.readiness.state !== 'declared') return;
    const until = buildCheck.readiness.expires - Date.now() - 15000;
    const timer = window.setTimeout(
      () => void checkBuild(),
      Math.max(1000, Math.min(2147483647, until + 10)),
    );
    return () => window.clearTimeout(timer);
  }, [buildCheck, checkBuild]);
  // Preview the instructions including review notes. The host independently
  // rebuilds the attributions and reads all excerpts from verified contents.
  const batch = anchor && 'run' in anchor && anchor.note !== undefined ? anchor : undefined;
  const notes = batch ? reviewNotes(batch) : [];
  const subjects = [...new Set(notes.map((note) => note.file))].join(en ? ', ' : '、');
  const prompt = engineeringMode(mode)
    ? en
      ? 'Update ' + subjects + ' according to these review comments.'
      : '请按以下代码反馈修改 ' + subjects + '。'
    : en
      ? 'Review the following comments on ' + subjects + '.'
      : '请分析以下关于 ' + subjects + ' 的代码反馈。';
  const messageText = batch ? prompt + (value.trim() ? '\n' + value : '') : value;
  const previewText = batch
    ? messageText +
      '\n\n' +
      notes
        .map(({ file, side, line, end, workerId, note }, i) => {
          const range = (side === 'base' ? '−' : '+') + 'L' + line + (end > line ? '–' + end : '');
          const owner = workerId ? ' · Worker · ' + workerId.slice(0, 8) : '';
          return i + 1 + '. ' + file + ' (' + range + owner + ') ' + note.trim();
        })
        .join('\n')
    : messageText;
  const annotationsInvalid = notes.some((note) => !note.note.trim());
  const turnLimit = props.longTurns ? 32768 : 8000;
  const length = props.longTurns ? Array.from(previewText).length : previewText.length;
  const extraBytes = props.longTurns ? 0 : new TextEncoder().encode(previewText).byteLength - 16384;
  const tooLong = length > turnLimit || extraBytes > 0;
  const queue =
    tools.routing && family !== 'super' && mode !== 'build' && headPage?.current.id === session
      ? (headPage.queue ?? []).filter((item) => !item.byMain)
      : [];
  const activeJob = (r: Run) =>
    r.session === session &&
    engineeringMode(r.mode) &&
    (r.state === 'running' ||
      r.state === 'approval' ||
      (r.state === 'completed' && r.delivery === 'working')) &&
    !!r.delivery;
  const activeWork =
    headPage?.current.id === session
      ? (headPage.items.find(activeJob) ??
        (thread?.cursor === headPage.cursor ? thread.items.find(activeJob) : undefined))
      : undefined;
  const targetWork =
    (headPage?.current.id === session ? headPage.activeWork : undefined) ??
    activeWork?.id ??
    (props.workerRunning ? worker?.run : undefined) ??
    queue[0]?.target;
  const discussing = !!(
    tools.teams &&
    mode === 'build' &&
    !worker &&
    !anchor &&
    (discussion(value) || (tools.externalEvents && eventRequest(value))) &&
    (tools.families ||
      !!targetWork ||
      headPage?.items.some((r) => r.session === session && r.delivery === 'working'))
  );
  const sendMode =
    discussing || (tools.externalEvents && worker && !anchor && eventRequest(value)) ? 'ask' : mode;
  const preflight = useTurnPreview(
    request,
    props.turnPreview &&
      canRead &&
      !loadingDefault &&
      !props.obscured &&
      !tooLong &&
      !annotationsInvalid &&
      messageText.trim() &&
      (sendMode === 'build' || sendMode === 'work') &&
      activeModel
      ? {
          action: 'turnPreview',
          text: previewText,
          mode: sendMode,
          ...(models.data && {
            binding: {
              revision: models.data.revision,
              ...tuning.selected,
              ...(props.longTurns && tuning.contextWindow && { contextWindow: tuning.contextWindow }),
            },
          }),
        }
      : undefined,
    JSON.stringify([
      tools.project.id,
      tools.project.trust,
      tools.routing && targetWork && !anchor ? targetWork : epoch,
      session,
      snapshot.index,
      buildState,
      snapshot.model?.revision,
    ]),
  );
  const preview = preflight.view;
  const inspect = preview?.kind === 'inspect';
  const showInspection = preflight.layout?.kind === 'inspect';
  const concurrent = !!(
    tools.routing &&
    targetWork &&
    engineeringMode(sendMode) &&
    !anchor &&
    !inspect &&
    models.data
  );
  const followUp =
    concurrent && targetWork && sendMode === 'work'
      ? { target: targetWork, mode: props.defaultFollowUp }
      : undefined;
  const previewBlocked =
    preflight.pending || preview === null || (!!preview && preview.issue !== 'none') || (inspect && !!anchor);
  const buildIssue: BuildPreflightIssue | undefined = engineeringMode(sendMode)
    ? buildPreflightIssue(
        buildCheck.status === 'ready' ? buildCheck.readiness : undefined,
        modelOverride,
        buildCheck.status === 'error',
      )
    : undefined;
  const waitingForBuild = awaitingDefaults || preparing(buildState);
  const starter = buildState === 'starter';
  const autoHint =
    !starter && buildState !== 'ready' && buildState !== 'manual' ? defaultBuildText(buildState, en) : '';
  const buildBlocked =
    canRead &&
    engineeringMode(sendMode) &&
    !concurrent &&
    (previewBlocked ||
      (!inspect &&
        (!!buildIssue ||
          waitingForBuild ||
          buildState === 'failed' ||
          buildState === 'error' ||
          buildState === 'review')));
  return {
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
    starter,
    needsEnvironment,
    showInspection,
    previewBlocked,
    autoHint,
    buildCheck,
    queue,
    batch,
    length,
    turnLimit,
    extraBytes,
  };
}
