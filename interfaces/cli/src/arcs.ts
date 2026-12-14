import {
  collaborate,
  edits,
  queries,
  caseKinds,
  type Collaboration,
} from '@omnioperator/product-sdk/collaboration-v1';
import type { Project } from '@omnioperator/product-sdk';
import { requireThat } from '@omnioperator/product-core';

export async function editor(p: Project, action = 'list', source = '{}', key: string) {
  if (action === 'help')
    return [
      'ARCS · 在受信项目中操作。CLI 传 JSON 对象或 --stdin，TUI 输入 /arcs 命令和 JSON。',
      '查看  ' + queries.join(' / '),
      '编辑  ' + edits.join(' / '),
      'subject {"id":"a","kind":"workstream"}   先登记 a、b 两个主体',
      'propose {"source":"a","target":"b","types":["review"],"until":4102444800000}',
      'activate / suspend / resume / close  {"id":"关系编号","revision":1}',
      'graph {"subject":"a"}    history {"id":"关系编号"}',
      'change {"agreement":<AR05>,"until":<毫秒时间>}    vote <AR10 不含 author>',
      'approve / publish {"id":"提案编号","fingerprint":"候选指纹"}',
      'group <AR11>   members {"revision":1,"group":<AR11>}   integrate {"revision":1,"delivery":<AR12 不含 accepted>}',
      'intervene {"session":"会话编号","kinds":["assist","review"]}  空数组撤回。下次双 Worker 工程审批生效。',
      '可用介入  ' + caseKinds.join(' / '),
    ].join('\n');
  requireThat([...queries, ...edits].some((x) => x === action));
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(source || '{}');
  } catch {
    throw Error('INVALID');
  }
  const current = await p.status();
  requireThat(current.trusted, 'DENIED');
  const result = await collaborate(p.id, {
    action: action as Collaboration['action'],
    trust: current.revision,
    key,
    data,
  });
  return { action, key, result };
}

// Form fields are presentation hints. Only the bound ARCS port can validate
// references or make a governance decision.
const relation = 'id #revision';
const proposal = 'id fingerprint';
const forms = {
  subject: 'id kind?',
  propose: 'source target +types #until direction? +topics? +contracts? +obligations? scope? policy? #from?',
  activate: relation,
  suspend: relation,
  resume: relation,
  close: relation,
  change: '@agreement #until',
  vote: 'change fingerprint subject decision reason',
  approve: proposal,
  publish: proposal,
  dependency: 'relationship provider consumer object version readiness required mode +alternatives',
  sync: 'relationship topic recipient reference #deadline',
  ack: 'id',
  obligation: 'subject relationship reference state',
  group: 'id +members +order +contracts +checks +milestones #revision',
  members: '#revision @group',
  integrate: '#revision @delivery',
  intervene: 'session +kinds subject? relation? #revision?',
  list: '#offset?',
  relationship: 'id',
  history: 'id',
  graph: 'subject direction? #depth? #limit? #offset?',
  changes: '',
  contract: 'id version?',
  validate: '@agreement',
  impact: '@agreement',
  dependencies: 'subject !final?',
  membership: 'id',
  templates: '',
  pending: 'session',
} satisfies Record<Collaboration['action'], string>;
const labels: Record<string, string> = {
  '#': '整数',
  '+': '用逗号分隔，空集合输入 []',
  '@': 'JSON 对象',
  '!': 'true 或 false',
};
const display = (name: string) => name.replace(/^[#@+!]/, '').replace(/\?$/, '');
function parse(field: string, value: string) {
  switch (field[0]) {
    case '#':
      requireThat(/^\d+$/.test(value) && Number.isSafeInteger(+value));
      return +value;
    case '+':
      return value === '[]' ? [] : value.split(',').map((v) => v.trim());
    case '!':
      requireThat(value === 'true' || value === 'false');
      return value === 'true';
    case '@': {
      let item: unknown;
      try {
        item = JSON.parse(value);
      } catch {
        throw Error('INVALID');
      }
      requireThat(item && typeof item === 'object' && !Array.isArray(item));
      return item;
    }
    default:
      return value;
  }
}

export function panel(p: Project, session: string, show: (value: unknown) => void, key: () => string) {
  let action: Collaboration['action'] | undefined,
    fields: string[] = [],
    i = 0,
    trust = 0;
  let data: Record<string, unknown> = {};
  let nonce = '';
  const reset = () => {
    action = undefined;
    fields = [];
    data = {};
    i = 0;
    nonce = '';
  };
  const menu = () => {
    show('ARCS  ·  选择操作名，/back 放弃本次编辑，/quit 返回会话');
    show('关系   subject  propose  activate  suspend  resume  close  relationship  history  graph');
    show('契约   validate  impact  change  changes  vote  approve  publish  contract');
    show('协作   dependency  dependencies  sync  ack  obligation  group  members  membership  integrate');
    show('项目   list  templates  intervene  pending');
  };
  menu();
  async function input(line: string) {
    if (line === '/quit') return false;
    if (line === '/back') {
      reset();
      menu();
      return true;
    }
    if (!action) {
      requireThat(Object.hasOwn(forms, line));
      const current = await p.status();
      requireThat(current.trusted, 'DENIED');
      trust = current.revision;
      nonce = key();
      action = line as Collaboration['action'];
      fields = forms[action].split(' ').filter(Boolean);
      if (action === 'intervene') show('下一次双 Worker 工程 · ' + caseKinds.join(' / '));
    } else if (i < fields.length) {
      const field = fields[i] as string;
      const name = display(field);
      const value = line || (name === 'session' ? session : '');
      if (value) data[name] = parse(field, value);
      else requireThat(field.endsWith('?'));
      i++;
    } else requireThat(line === 'confirm', 'DENIED');
    if (i < fields.length) {
      const field = fields[i] as string;
      show(
        [
          display(field),
          labels[field.charAt(0)] ?? '文本',
          field.endsWith('?') ? '可跳过' : display(field) === 'session' ? '回车使用当前会话' : '必填',
        ].join(' · '),
      );
      return true;
    }
    if ((edits as readonly string[]).includes(action) && i === fields.length) {
      show({ action, data, key: nonce, trust });
      show('输入 confirm 提交，/back 放弃。');
      i++;
      return true;
    }
    // Retry a lost reply under exactly the same key and trust revision.
    const result = await collaborate(p.id, { action, trust, key: nonce, data });
    show({ action, result });
    reset();
    menu();
    return true;
  }
  return input;
}
