import type { WebCommand } from '@omnioperator/wb-contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { type PermissionMode, rememberSubmission } from './chat-approval.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import type { SessionModel } from './model-config.js';
import type { ChatProps, Submission } from './conversation-types.js';
import type { DraftEditor } from './composer-draft.js';

export type ComposerModel = ReturnType<typeof useComposerModel>;

export function useComposerModel(
  props: Pick<
    ChatProps,
    | 'tools'
    | 'session'
    | 'snapshot'
    | 'defaultPermission'
    | 'models'
    | 'tuning'
    | 'direct'
    | 'permissions'
    | 'setModelSelection'
  >,
  { openSession, unavailable }: Pick<DraftEditor, 'openSession' | 'unavailable'>,
) {
  const { session, snapshot, tools } = props;
  const { error } = tools;
  const [newPermission, setNewPermission] = useState<PermissionMode>(props.defaultPermission);
  const newPermissionTouched = useRef(false);
  useLayoutEffect(() => {
    if (session) {
      newPermissionTouched.current = false;
      return;
    }
    if (!newPermissionTouched.current) setNewPermission(props.defaultPermission);
  }, [session, props.defaultPermission]);
  const [, permissionChanged] = useState(0);
  const { models, tuning } = props;
  const { activeModel, selectedModel } = tuning;
  // A send may wait for the visible default's matching directory. An open
  // session must still resolve its own binding, tuning and permission before
  // the command can leave this editor. A display-only directory grants nothing.
  const loadingDefault = !!(
    (!session || openSession) &&
    models.enabled &&
    !models.data &&
    (!models.display || openSession) &&
    !models.error &&
    !models.busy &&
    !models.pending &&
    !tuning.selected &&
    snapshot.model &&
    activeModel?.provider === snapshot.model.provider &&
    activeModel.model === snapshot.model.model
  );
  const hasModelMenu = !!(models.data ?? models.display)?.items.length;
  const modelOverride =
    !!props.tuning.selected &&
    !!snapshot.model &&
    (activeModel?.provider !== snapshot.model.provider || activeModel?.model !== snapshot.model.model);
  const ready =
    !!activeModel &&
    (!models.enabled ||
      (!!models.data && (selectedModel?.ready ?? models.data.ready) && !models.pending && !models.busy));
  const needsSetup = models.enabled && !!models.data && !ready && !models.pending && !models.busy;
  const { permissions } = props;
  const chosen = permissions.get(session);
  const connection = props.tuning.selected?.connection ?? (models.data ?? models.display)?.current ?? null;
  const saved = models.data?.permission;
  const savingPermission = models.savingPermission || models.permissionPending;
  const pickerDisabled =
    unavailable ||
    !models.enabled ||
    models.busy ||
    savingPermission ||
    ((!!session || hasModelMenu) && !models.data);
  const bound =
    saved?.session === session &&
    saved.revision > 0 &&
    saved.mode !== 'ask' &&
    saved.model === activeModel?.model &&
    saved.provider === activeModel?.provider &&
    (saved.connection ?? null) === connection;
  const displayGrant =
    chosen &&
    chosen.connection === connection &&
    chosen.model === activeModel?.model &&
    chosen.provider === activeModel.provider &&
    chosen.revision === snapshot.model?.revision &&
    (!session ||
      !models.data ||
      (bound && chosen.permissionRevision === saved.revision && chosen.mode === saved.mode))
      ? chosen
      : undefined;
  const grant =
    props.direct && models.remember && ready && !savingPermission && (!session || bound)
      ? displayGrant
      : undefined;
  // Only the mode survives a reload. Keep the submission maps if and only
  // if this window already owns the very same permission revision.
  useLayoutEffect(() => {
    if (!session || !models.data || !saved || savingPermission || !ready) return;
    if (bound && activeModel && saved.mode !== 'ask') {
      if (displayGrant) return;
      permissions.set(session, {
        mode: saved.mode,
        connection,
        provider: activeModel.provider,
        model: activeModel.model,
        revision: models.data.revision,
        permissionRevision: saved.revision,
        runs: new Map(),
      });
    } else if (!permissions.delete(session)) return;
    permissionChanged((n) => n + 1);
  }, [
    session,
    models.data,
    saved,
    savingPermission,
    ready,
    bound,
    activeModel,
    displayGrant,
    permissions,
    connection,
  ]);
  // A profile default applies only to the blank composer. Keep it in the
  // same in-memory grant used by the first submission, without persisting a
  // permission for a session that does not exist yet.
  useLayoutEffect(() => {
    if (
      session ||
      !props.direct ||
      !models.remember ||
      !ready ||
      !activeModel ||
      !models.data ||
      savingPermission
    )
      return;
    const existing = permissions.get('');
    const matches =
      existing &&
      existing.mode === newPermission &&
      existing.connection === connection &&
      existing.provider === activeModel.provider &&
      existing.model === activeModel.model &&
      existing.revision === snapshot.model?.revision;
    if (newPermission === 'ask') {
      if (existing) {
        permissions.delete('');
        permissionChanged((n) => n + 1);
      }
      return;
    }
    if (matches) return;
    permissions.set('', {
      mode: newPermission,
      provider: activeModel.provider,
      model: activeModel.model,
      connection,
      revision: models.data.revision,
      runs: new Map(),
    });
    permissionChanged((n) => n + 1);
  }, [
    session,
    props.direct,
    models.remember,
    models.data,
    ready,
    activeModel,
    savingPermission,
    newPermission,
    connection,
    snapshot.model?.revision,
    permissions,
  ]);
  function changePermission(next: PermissionMode) {
    if (
      !props.direct ||
      !models.remember ||
      !tools.allow('work') ||
      !activeModel ||
      !models.data ||
      !ready ||
      savingPermission
    )
      return;
    if (!session) {
      newPermissionTouched.current = true;
      setNewPermission(next);
    }
    if (session) {
      void models
        .savePermission({
          mode: next,
          binding: { revision: models.data.revision, ...props.tuning.selected },
        })
        .catch(error);
      return;
    }
    if (next === 'ask') permissions.delete('');
    else
      permissions.set('', {
        mode: next,
        provider: activeModel.provider,
        model: activeModel.model,
        connection,
        revision: models.data.revision,
        runs: new Map(),
      });
    permissionChanged((n) => n + 1);
  }
  function changeModel(next: SessionModel | undefined) {
    if (
      savingPermission ||
      (props.tuning.selected?.connection === next?.connection && props.tuning.selected?.model === next?.model)
    )
      return;
    if (session && models.data && saved && saved.mode !== 'ask')
      void models
        .savePermission({ mode: 'ask', binding: { revision: models.data.revision, ...next } })
        .catch(error);
    else if (!session) {
      newPermissionTouched.current = true;
      setNewPermission('ask');
    }
    props.setModelSelection(next);
  }
  // Carry only the grant used for this exact accepted message to the new session.
  function submitted(
    command: Submission,
    message: Extract<WebCommand, { action: 'submit' | 'feedback' }>,
    result: Record<string, unknown>,
  ) {
    if (!grant || permissions.get(session) !== grant) return;
    if (!session) {
      permissions.delete('');
      grant.permissionRevision = 1;
      if (!permissions.has(command.target)) permissions.set(command.target, grant);
    }
    if (
      message.saveToProject === undefined &&
      permissions.get(command.target) === grant &&
      typeof result['id'] === 'string' &&
      (grant.provider !== 'local' || engineeringMode(message.mode))
    ) {
      rememberSubmission(grant, message, result['id'], command.binding);
      permissionChanged((n) => n + 1);
    }
  }
  return {
    saved,
    loadingDefault,
    activeModel,
    models,
    tuning,
    modelOverride,
    hasModelMenu,
    grant,
    newPermission,
    ready,
    savingPermission,
    needsSetup,
    connection,
    displayGrant,
    changePermission,
    selectedModel,
    pickerDisabled,
    changeModel,
    submitted,
  };
}
