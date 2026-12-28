import type { OfflineProject } from '@omnioperator/workbench-client';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Text } from './markdown.js';
import { Icon, Mark, when } from './ui.js';

type Props = {
  view: OfflineProject | null;
  saved: number;
  persistent: boolean;
  build: string;
  platform: string;
  reconnect: () => Promise<void>;
};
const pages: Record<string, string> = {
  chat: '主会话',
  worker: 'Worker 会话',
  changes: '变更',
  files: '项目源码',
  board: '工作台',
  activity: '活动',
  web: '预览',
  settings: '设置',
  tasks: '任务',
  approval: '待处理',
};
function Offline({ view, saved, persistent, build, platform, reconnect }: Props) {
  const [selected, select] = useState(0);
  const [busy, setBusy] = useState(false);
  const current = view?.threads[selected];
  return (
    <div className="offline-workspace">
      <aside>
        <div className="bar">
          <Mark />
          <strong>OmniOperatorCode</strong>
        </div>
        <h3>{view?.name ?? '工作台'}</h3>
        {view?.threads.map((row, index) => (
          <button
            key={row.id}
            type="button"
            aria-current={selected === index ? 'page' : undefined}
            className={'nav ' + (selected === index ? 'selected' : '')}
            onClick={() => select(index)}
          >
            <Icon name="chat" />
            <span>{row.title}</span>
          </button>
        ))}
        <details open>
          <summary>上次的工作区布局</summary>
          {view?.groups.map((group, index) => (
            <p key={String(index)}>
              分屏 {index + 1} · {group.map((page) => pages[page] ?? page).join(' / ')}
            </p>
          ))}
          {!view?.groups.length && <p>暂无布局记录</p>}
        </details>
        <details>
          <summary>连接诊断</summary>
          <p>本机网关不可用。重新连接后才能发送消息和修改项目。</p>
          <p>
            {platform} · {build.slice(0, 12)} · {persistent ? '本机加密缓存' : '仅本次运行'}
          </p>
        </details>
      </aside>
      <main>
        <header>
          <span className="offline-state" role="status">
            离线只读
          </span>
          <span className="muted">{saved ? when(saved) : ''}</span>
          <span className="spacer" />
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void reconnect().finally(() => setBusy(false));
            }}
          >
            重新连接
          </button>
        </header>
        <section>
          {current ? (
            current.turns.toReversed().map((row) => (
              <article key={row.id}>
                <div className="offline-question">{row.input}</div>
                <Text value={row.answer} />
                <small>{when(row.created)}</small>
              </article>
            ))
          ) : (
            <div className="offline-empty">
              <Mark size={44} />
              <h2>暂时无法连接本机工作台</h2>
              <p>没有可查看的离线会话。连接后可以继续工作。</p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
export function mountOffline(root: HTMLElement, props: Props) {
  createRoot(root).render(<Offline {...props} />);
}
