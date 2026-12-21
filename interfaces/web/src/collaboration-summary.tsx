import { useEffect, useState } from 'react';
import type { Request, Snapshot } from './channel.js';
import { conversationName } from './request-text.js';
import { Detail, when } from './ui.js';

type Registry = { id: string; action: string }[];
export type Message = { id: string; topic: string; recipient: string; deadline: number };
export function syncMessage(value: unknown): Message | undefined {
  if (!record(value)) return;
  const { id, topic, recipient, deadline } = value;
  if (
    typeof id === 'string' &&
    typeof topic === 'string' &&
    typeof recipient === 'string' &&
    typeof deadline === 'number' &&
    Number.isSafeInteger(deadline)
  )
    return { id, topic, recipient, deadline };
  return undefined;
}
type Option = { value: string; name: string; revision?: number; fingerprint?: string };
type Options = Record<string, Option[]>;
type Dictionary = Record<string, unknown>;
function record(value: unknown): value is Dictionary {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const hidden = new Set([
  'action',
  'id',
  'project',
  'projectId',
  'trust',
  'owner',
  'key',
  'revision',
  'generation',
  'digest',
  'base',
  'fingerprint',
  'declaration',
  'signature',
  'author',
  'changeId',
  'relationshipId',
]);
const fields: Record<string, string> = {
  session: '会话',
  kinds: '协助方式',
  kind: '类型',
  state: '状态',
  subject: '协作方',
  source: '发起方',
  target: '接收方',
  types: '协作内容',
  topics: '主题',
  direction: '方向',
  relationship: '关系',
  relation: '关系',
  contracts: '契约',
  change: '变更',
  contract: '契约',
  version: '版本',
  candidate: '拟议内容',
  checks: '检查',
  recipient: '接收方',
  participants: '参与方',
  reason: '原因',
  agreement: '约定',
  result: '结论',
  until: '有效至',
  deadline: '截止时间',
  decision: '意见',
  input: '输入',
  output: '输出',
  impact: '涉及范围',
  members: '成员',
  total: '共计',
  items: '登记内容',
  paths: '路径',
  complete: '已完整读取',
  more: '还有后续记录',
  obligations: '义务',
  accepted: '已接受',
  cleared: '已取消安排',
};
export function readableName(text: string, en: boolean) {
  return /^(?:(?:[\w.-]+[.-])?(?:[\da-f]{8}-[\da-f-]{27}|[\da-f]{24,})|(?:task|edge|worker|run|goal|assignment|session|msg|sync|plan)[-._]\d+)$/i.test(
    text,
  )
    ? en
      ? 'Registered item'
      : '已登记项目'
    : text;
}
function present(value: unknown, en: boolean, options: Options, field = '', depth = 0): unknown {
  if (depth > 7) return '…';
  if (Array.isArray(value)) return value.slice(0, 128).map((v) => present(v, en, options, field, depth + 1));
  if (record(value)) {
    const entries = Object.entries(value)
      .filter(([k]) => !hidden.has(k))
      .map(([k, v]) => [en ? k : (fields[k] ?? k), present(v, en, options, k, depth + 1)]);
    if (typeof value['id'] === 'string') {
      const id = value['id'];
      const found = Object.values(options)
        .flat()
        .find((row) => row.value === id);
      const name = found?.name ?? readableName(id, en);
      if (found || name === id) entries.unshift([en ? 'Name' : '名称', name]);
    }
    return Object.fromEntries(entries);
  }
  if (typeof value === 'boolean') return value ? (en ? 'Yes' : '是') : en ? 'No' : '否';
  if (typeof value === 'number' && ['until', 'deadline'].includes(field)) return when(value);
  if (typeof value !== 'string') return value;
  const option = options[field]?.find((row) => row.value === value);
  if (option) return option.name;
  return readableName(value, en);
}
export function CollaborationSummary({
  data,
  en,
  options = {},
}: {
  data: unknown;
  en: boolean;
  options?: Options;
}) {
  if (data === null || (Array.isArray(data) && !data.length))
    return <p>{en ? 'No matching records.' : '暂无相关记录。'}</p>;
  return <Detail data={present(data, en, options)} />;
}

// Resolve only references required by the current form. Selecting a name
// carries the host version from that read into the ordinary review step.
export function useReferences(
  action: string,
  session: string,
  rows: Registry | undefined,
  request: Request,
  en: boolean,
  messages: Message[],
) {
  const [state, put] = useState<{ key: string; options: Options; failed?: boolean }>();
  const relationField = ['history', 'relationship', 'activate', 'suspend', 'resume', 'close'].includes(action)
    ? 'id'
    : action === 'intervene'
      ? 'relation'
      : ['dependency', 'sync', 'obligation'].includes(action)
        ? 'relationship'
        : '';
  const changeField = action === 'vote' ? 'change' : ['approve', 'publish'].includes(action) ? 'id' : '';
  const conversations = action === 'intervene' || action === 'pending';
  const ids = relationField
    ? JSON.stringify(rows?.filter((row) => row.action === 'propose').map((row) => row.id))
    : '';
  const key = JSON.stringify([action, session, ids, en]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const options: Options = {};
      if (conversations) {
        const snapshot = await request<Snapshot>({ action: 'snapshot', after: 0, watermark: 0 }, signal);
        const choices = snapshot.items
          .filter((item) => item.state === 'open')
          .map((item) => ({ value: item.id, name: conversationName(item, en) + ' · ' + when(item.created) }));
        if (session && !snapshot.items.some((s) => s.id === session)) {
          const { current } = await request<{ current: Snapshot['items'][number] }>(
            { action: 'thread', session, after: 0, watermark: 0 },
            signal,
          );
          if (current.id === session && current.state === 'open')
            choices.unshift({ value: session, name: conversationName(current, en) });
        }
        options['session'] = choices;
      }
      if (changeField) {
        const { value } = await request<{ value: unknown[] }>({ action: 'ar.changes' }, signal);
        options[changeField] = value.flatMap((v) => {
          if (
            !record(v) ||
            typeof v['id'] !== 'string' ||
            typeof v['fingerprint'] !== 'string' ||
            !/^[a-f0-9]{64}$/.test(v['fingerprint'])
          )
            return [];
          const next = v['candidate'];
          if (!record(next) || typeof next['contract'] !== 'string' || typeof next['version'] !== 'string')
            return [];
          return [
            {
              value: v['id'],
              name:
                readableName(next['contract'], en) +
                ' · ' +
                next['version'] +
                (typeof v['until'] === 'number' ? ' · ' + when(v['until']) : ''),
              fingerprint: v['fingerprint'],
            },
          ];
        });
      }
      if (relationField && ids) {
        const choices: Option[] = [];
        const pending: string[] = JSON.parse(ids);
        for (let i = 0; i < pending.length; i += 4) {
          if (signal.aborted) return;
          const batch = await Promise.all(
            pending.slice(i, i + 4).map(async (id) => {
              const { value: v } = await request<{ value: unknown }>(
                { action: 'ar.relationship', id },
                signal,
              );
              if (
                !record(v) ||
                v['id'] !== id ||
                typeof v['source'] !== 'string' ||
                typeof v['target'] !== 'string' ||
                typeof v['revision'] !== 'number' ||
                !Number.isSafeInteger(v['revision'])
              )
                throw Error('CONFLICT');
              const name =
                readableName(v['source'], en) +
                (v['direction'] === 'both' ? ' ↔ ' : ' → ') +
                readableName(v['target'], en);
              return {
                value: id,
                name: name + (typeof v['until'] === 'number' ? ' · ' + when(v['until']) : ''),
                revision: v['revision'],
              };
            }),
          );
          choices.push(...batch);
        }
        options[relationField] = choices;
      }
      if (!signal.aborted) put({ key, options });
    }
    void read().catch(() => {
      if (!signal.aborted) put({ key, options: {}, failed: true });
    });
    return () => controller.abort();
  }, [request, key, relationField, changeField, session, ids, en, conversations]);
  const current = state?.key === key ? state : undefined;
  // The registry has keys only. Offer a named choice only after seeing the
  // actual synchronization receipt. Never guess from a row's position.
  if (action === 'ack') {
    const choices = messages.map((m) => ({
      value: m.id,
      name: readableName(m.topic, en) + ' → ' + readableName(m.recipient, en) + ' · ' + when(m.deadline),
    }));
    return { options: { id: choices } as Options, names: ['id'], busy: false, failed: false };
  }
  const names = [relationField, changeField, conversations ? 'session' : ''].filter(Boolean);
  return {
    options: current?.options ?? {},
    names,
    busy: names.length > 0 && (!current || (relationField !== '' && !ids)),
    failed: current?.failed,
  };
}

export function ReferencePicker({
  choices,
  name,
  required,
  en,
  id,
  initial,
  bindRevision,
  message,
}: {
  message: boolean;
  choices: Option[];
  name: string;
  required: boolean;
  en: boolean;
  id: string;
  initial: string;
  bindRevision: boolean;
}) {
  const [chosen, choose] = useState(initial);
  const selected = choices.find((item) => item.value === chosen);
  const [older, manual] = useState(false);
  const [imported, setImported] = useState<string>();
  if (message)
    return (
      <fieldset>
        <legend>{en ? 'Message to acknowledge' : '待确认的同步消息'}</legend>
        {!older &&
          (choices.length ? (
            <label htmlFor={id}>
              {en ? 'Topic, recipient and deadline' : '主题、接收方和截止时间'}
              <select
                id={id}
                name={name}
                autoComplete="off"
                required
                value={selected?.value ?? ''}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">{en ? 'Select…' : '请选择'}</option>
                {choices.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>{en ? 'No messages sent from this view yet.' : '这里还没有可核对的同步消息。'}</p>
          ))}
        <label>
          <input
            autoComplete="off"
            type="checkbox"
            checked={older}
            onChange={(e) => {
              manual(e.target.checked);
              setImported(undefined);
            }}
          />
          {en ? 'Use an earlier receipt' : '使用之前的回执'}
        </label>
        {older && (
          <label htmlFor={id}>
            {en
              ? 'Check the original receipt, then paste its message reference here.'
              : '核对原回执后，粘贴其中的消息引用。'}
            <input
              autoComplete="off"
              type="text"
              id={id}
              placeholder={
                imported
                  ? en
                    ? 'Reference received. Paste again to replace.'
                    : '已导入引用。再次粘贴可替换。'
                  : en
                    ? 'Paste from receipt'
                    : '从回执粘贴'
              }
              value=""
              onChange={() => setImported('')}
              onPaste={(e) => {
                // The old registry supplies no topic. Accept a complete pasted
                // reference only, without displaying it or guessing a name.
                e.preventDefault();
                const value = e.clipboardData.getData('text/plain').trim();
                setImported(/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ? value : '');
              }}
            />
            <input autoComplete="off" type="hidden" name={name} value={imported ?? ''} />
            {imported === '' && (
              <small role="alert">
                {en ? 'Check the reference in your receipt.' : '请核对回执中的消息引用。'}
              </small>
            )}
            {imported && (
              <small role="status">
                {choices.find((option) => option.value === imported)?.name ??
                  (en
                    ? 'Topic unavailable. Check the original before confirming.'
                    : '无法从旧登记读取主题，确认前请核对原件。')}
              </small>
            )}
          </label>
        )}
        {!older && !choices.length && <input autoComplete="off" type="hidden" name={name} value="" />}
      </fieldset>
    );
  return (
    <label htmlFor={id}>
      {name === 'session'
        ? en
          ? 'Conversation'
          : '会话'
        : choices.some((item) => item.fingerprint) || name === 'change'
          ? en
            ? 'Contract change'
            : '契约变更'
          : en
            ? 'Relationship'
            : '协作关系'}
      {required && ' *'}
      <select
        autoComplete="off"
        id={id}
        name={name}
        required={required}
        value={selected?.value ?? ''}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">
          {required ? (en ? 'Select…' : '请选择') : en ? 'No relationship required' : '不指定协作关系'}
        </option>
        {choices.map((option) => (
          <option key={option.value} value={option.value}>
            {option.name}
          </option>
        ))}
      </select>
      {selected?.fingerprint && (
        <input autoComplete="off" type="hidden" name="fingerprint" value={selected.fingerprint} />
      )}
      {bindRevision && selected?.revision && (
        <input autoComplete="off" type="hidden" name="revision" value={selected.revision} />
      )}
      {required && !choices.length && (
        <small>
          {en
            ? 'No matches. Check the registry or open a conversation.'
            : '暂无可选记录，请检查登记范围或先创建会话。'}
        </small>
      )}
    </label>
  );
}
