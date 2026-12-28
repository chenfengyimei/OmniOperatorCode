import { useLayoutEffect, useRef, useState } from 'react';
import { type Access, type Channel, NotSent, type Project, type Request, type Snapshot } from './channel.js';
import type { Page } from './navigation.js';
import { describe, format, Icon } from './ui.js';

type Props = {
  access: Access;
  channel: Channel;
  request: Request;
  project: Project;
  snapshot: Snapshot | undefined;
  en: boolean;
  edited: () => boolean;
  route: (page: Page) => void;
  settings: () => void;
  update: (list: Project[]) => void;
  select: (next: Project) => void;
};

const modes: Record<string, [string, string]> = {
  work: ['完整工作台', 'Full access'],
  read: ['只读', 'Read only'],
  chat: ['对话', 'Chat'],
  approval: ['审批', 'Approvals'],
  delivery: ['交付', 'Delivery'],
  git: ['Git', 'Git'],
  collab: ['协作', 'Collaboration'],
};
function issue(error: unknown, en: boolean) {
  if (!(error instanceof NotSent))
    return en
      ? 'Result unknown. Reopen the project list to check before continuing.'
      : '结果未确认，请重新打开项目列表核对。';
  switch (error.message) {
    case 'BUDGET':
      return en ? 'Finish the other folder dialog first.' : '请先处理已打开的目录窗口。';
    case 'INTERRUPTED':
      return en ? 'The folder dialog expired. Check your projects.' : '目录窗口已超时，请核对项目列表。';
    case 'CONFLICT':
      return en
        ? 'Check for a moved folder or a folder inside another project.'
        : '请检查目录是否已移动，或与已登记项目存在包含关系。';
    case 'UNAVAILABLE':
      return en
        ? 'Open the workbench on a local desktop with a system folder picker.'
        : '系统目录窗口不可用，请在有图形界面的本机桌面启动工作台。';
    default:
      return describe(error, en);
  }
}
export function WorkingFolder({ name, en, show }: { name: string; en: boolean; show: () => void }) {
  return (
    <button
      type="button"
      className="working-folder"
      aria-haspopup="dialog"
      title={en ? 'Open or switch projects' : '打开或切换项目'}
      onClick={show}
    >
      <Icon name="folder" size={16} />
      <span>{en ? 'Folder' : '工作目录'}</span>
      <bdi>{name}</bdi>
      <Icon name="down" size={14} />
    </button>
  );
}

// The gateway returns only folder names. Distinguish same-name entries by
// their order in this page's trusted list, never by a truncated project key.
export function projectLabel(project: Project, projects: Project[], en: boolean) {
  const same = projects.filter((p) => p.name === project.name);
  if (same.length < 2) return project.name;
  const index = same.findIndex((p) => p.id === project.id);
  return index < 0 ? project.name : project.name + (en ? ' · Folder ' : ' · 同名目录 ') + (index + 1);
}

export function Projects({
  access,
  channel,
  request,
  project,
  snapshot,
  en,
  edited,
  route,
  settings,
  update,
  select,
}: Props) {
  const [busy, setBusy] = useState<'add' | 'show'>();
  const [message, report] = useState('');
  const [destination, confirm] = useState<Project>();
  const [filter, search] = useState('');
  const controller = useRef<AbortController | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const direct = channel.direct;
  const full = direct && access.projects.length >= 16;
  const peers = access.projects.filter((p) => p.id !== project.id);
  const matches = peers.filter((p) => p.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const mode = modes[access.mode]?.[en ? 1 : 0] ?? access.mode;
  useLayoutEffect(() => {
    const op = new AbortController();
    controller.current = op;
    setBusy(undefined);
    // Reconcile an earlier lost reply by reading only the signed page's list.
    if (direct)
      void channel
        .projects()
        .then((list) => {
          if (!op.signal.aborted) update(list);
        })
        .catch((e) => {
          if (!op.signal.aborted) report(describe(e, en));
        });
    return () => op.abort();
  }, [channel, direct, update, en]);
  useLayoutEffect(() => {
    if (destination) stay.current?.focus();
  }, [destination]);
  function open(next: Project) {
    if (next.id === project.id)
      report(en ? 'You already have this folder open.' : '当前工作目录已是所选文件夹。');
    else if (edited()) confirm(next);
    else select(next);
  }
  async function run(action: 'add' | 'show') {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || busy) return;
    const at = location.hash;
    setBusy(action);
    report('');
    try {
      if (!direct) {
        const result = await request<{ notified: true }>({ action: 'chooseProject' });
        if (result.notified !== true) throw Error('REVIEW');
        report(en ? 'Sent to your launch terminal.' : '已通知本机终端。');
      } else if (action === 'show') {
        const result = await request<{ shown: true }>({ action: 'showDirectory' }, signal);
        if (result.shown !== true) throw Error('REVIEW');
      } else {
        const result = await request<{ cancelled: true } | { project: Project }>(
          { action: 'addLocalProject' },
          signal,
        );
        if (signal.aborted) return;
        if ('cancelled' in result && result.cancelled === true) {
          report(en ? 'Cancelled. Your project is unchanged.' : '已取消，仍在当前项目。');
          return;
        }
        // A selection reply alone cannot change the route. Match the scope
        // returned by the gateway to the signed list for this very page.
        const list = await channel.projects();
        const next = list.find(
          (p) => 'project' in result && p.id === result.project?.id && p.trust === result.project.trust,
        );
        if (!next) throw Error('REVIEW');
        if (signal.aborted || document.hidden || at !== location.hash) return;
        update(list);
        search('');
        open(next);
      }
    } catch (e) {
      if (!signal.aborted) report(direct ? issue(e, en) : describe(e, en));
    } finally {
      if (!signal.aborted) setBusy(undefined);
    }
  }
  if (destination)
    return (
      <div className="project-switch">
        <h3 className="break">
          {en ? 'Switch to ' : '切换到 '}
          {projectLabel(destination, access.projects, en)}
          {en ? '?' : '？'}
        </h3>
        <p>
          {en
            ? 'This project has a local draft, reference or pending request. Switching discards unsaved changes and hides pending receipts.'
            : '当前项目有草稿、引用或待核查请求。切换会丢失未保存的内容，待核查提示也会关闭。'}
        </p>
        <footer>
          <button type="button" className="outline" onClick={() => select(destination)}>
            {en ? 'Switch anyway' : '仍然切换'}
          </button>
          <button
            ref={stay}
            type="button"
            className="primary"
            onClick={() => {
              confirm(undefined);
              select(project);
            }}
          >
            {en ? 'Stay here' : '留在当前项目'}
          </button>
        </footer>
      </div>
    );
  return (
    <section className="project-manager">
      <div className="current-folder">
        <div className="bar">
          <span className="cube">
            <Icon name="folder" size={22} />
          </span>
          <div className="folder-title">
            <small>{en ? 'Working folder' : '当前工作目录'}</small>
            <h3 dir="auto">{project.name}</h3>
          </div>
          {direct && (
            <button type="button" className="outline" disabled={!!busy} onClick={() => void run('show')}>
              {en ? 'Show path' : '查看目录'}
              <Icon name="external" size={14} />
            </button>
          )}
        </div>
        <div className="folder-meta wrap">
          <span>
            <Icon name="shield" size={15} />
            {mode}
          </span>
          {peers.some((item) => item.name === project.name) && (
            <small>
              {en
                ? 'Several folders have this name. Check the path before editing.'
                : '有多个同名文件夹，请在编辑前核对目录。'}
            </small>
          )}
        </div>
        <div className="folder-tools">
          <button type="button" disabled={!!busy} onClick={() => route('files')}>
            <Icon name="code" />
            {en ? 'Source' : '项目源码'}
            <small>
              {!snapshot ? '…' : snapshot.index ? (en ? 'Indexed' : '已索引') : en ? 'Not scanned' : '未扫描'}
            </small>
          </button>
          <button type="button" disabled={!!busy} onClick={() => route('approval')}>
            <Icon name="bell" />
            {en ? 'Approvals' : '待审批'}
            <small>{snapshot ? format(snapshot.pending) : '…'}</small>
          </button>
          <button type="button" disabled={!!busy} onClick={settings}>
            <Icon name="shield" />
            {en ? 'Project settings' : '项目设置'}
            <small>
              {!snapshot
                ? '…'
                : snapshot.model
                  ? en
                    ? 'Model set'
                    : '已配置模型'
                  : en
                    ? 'No model'
                    : '未配置模型'}
            </small>
          </button>
        </div>
      </div>
      <div className="folder-head wrap">
        <h3>
          {en ? 'Authorized projects' : '已授权项目'} <small>({access.projects.length})</small>
        </h3>
        <button type="button" className="primary" disabled={!!busy || full} onClick={() => void run('add')}>
          <Icon name="add" />
          {en ? 'Add local project' : '添加本机项目'}
        </button>
      </div>
      <p className="muted" role="status">
        {busy
          ? direct
            ? en
              ? 'Continue in the system dialog…'
              : '请在系统窗口中继续…'
            : en
              ? 'Sending…'
              : '正在通知…'
          : message ||
            (full
              ? en
                ? 'This window has reached its limit of 16 projects.'
                : '当前窗口已达到 16 个项目的上限。'
              : direct
                ? en
                  ? 'Trusted folders reopen automatically. Confirm new folders in the system dialog.'
                  : '启动时自动恢复受信任的工作目录。新增目录请在系统窗口中确认。'
                : en
                  ? 'This page uses manual access. Adding a folder requires the launch terminal.'
                  : '当前页面使用手动授权，添加目录需在启动终端完成。')}
      </p>
      {peers.length > 4 && (
        <input
          autoComplete="off"
          type="search"
          aria-label={en ? 'Filter projects' : '筛选项目'}
          placeholder={en ? 'Find by project name' : '按项目名称查找'}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      )}
      <div className="folder-list">
        <div className="folder-row current" aria-current="true">
          <Icon name="folder" />
          <bdi>{projectLabel(project, access.projects, en)}</bdi>
          <small>{en ? 'Current' : '当前项目'}</small>
        </div>
        {matches.map((p) => (
          <button type="button" className="folder-row" key={p.id} disabled={!!busy} onClick={() => open(p)}>
            <Icon name="folder" />
            <bdi>{projectLabel(p, access.projects, en)}</bdi>

            <Icon name="arrow" size={14} />
          </button>
        ))}
        {filter && !matches.length && (
          <p className="muted">{en ? 'No other projects match' : '没有其他匹配项目'}</p>
        )}
      </div>
    </section>
  );
}
