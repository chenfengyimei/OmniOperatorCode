import type { BuildOptions, Readiness, WebCommand } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultBuildText, preparing, starterScope } from './build-preflight.js';
import { key, type Project, type Request, type Snapshot } from './channel.js';
import type { ProfileControls } from './preferences.js';
import { describe, Icon } from './ui.js';

type Props = {
  project: Project;
  request: Request;
  en: boolean;
  setup: boolean;
  terminalSettings: boolean;
  controls: ProfileControls;
  model: Snapshot['model'];
  ready: boolean;
  providers: () => void;
  refresh: () => void;
};
type Entry = { file: string; size: number; id: number };
type Config = Extract<WebCommand, { action: 'configureBuild' }>;
type Data = {
  options?: BuildOptions;
  status: Readiness;
  entries: Entry[];
  next: number | null;
  total: number;
};
const platforms = {
  linux: 'Linux · Docker / Bash',
  vz: 'macOS · VZ / Bash',
  wsl2: 'Windows · WSL2 / Bash',
  windows: 'Windows · PowerShell',
  other: '—',
} as const;
const testEntry = /(?:^|[/.])(?:check|test|spec)\.[cm]?[jt]s$/i;
const protectedTest = /(?:^|[/.])(?:check|test|spec)\.(?:[jt]sx|sh|bash|zsh|ps1|psm1)$/i;
const scriptFile = /\.(?:sh|bash|zsh|ps1|psm1)$/i;
function supportedScript(file: string, platform: BuildOptions['platform'] | undefined) {
  if (!scriptFile.test(file)) return true;
  return /\.(?:ps1|psm1)$/i.test(file)
    ? platform === 'windows'
    : platform === 'linux' || platform === 'wsl2' || platform === 'vz';
}
const readOnlyTest = (file: string) =>
  testEntry.test(file) ||
  protectedTest.test(file) ||
  /(?:^|\/)test_[^/]+\.py$|[^/]_test\.(?:py|go|rs|c|cc|cpp|cxx)$|[^/]Test\.java$/.test(file);
const checkable = (file: string, platform: BuildOptions['platform'] | undefined) =>
  !protectedTest.test(file) &&
  !(platform === 'windows' && /\.(?:py|java|c|cc|cpp|cxx|go|rs)$/i.test(file)) &&
  (scriptFile.test(file)
    ? supportedScript(file, platform)
    : /\.(?:[cm]?[jt]s|[jt]sx|py|c|cc|cpp|cxx|go|rs|java|html|css)$|^[a-z0-9\p{Script=Han}][a-z0-9_\p{Script=Han}.-]{0,62}\.txt$/iu.test(
        file,
      ));
function verificationLabel(file: string, en: boolean) {
  if (testEntry.test(file)) return en ? 'Run test' : '运行测试';
  if (/\.[jt]sx$/i.test(file) || scriptFile.test(file)) return en ? 'Check syntax' : '检查语法';
  return en ? 'Check' : '检查';
}
declare const __CANDIDATE__: { files: number; fileBytes: number; bytes: number };
const maxFileMiB = __CANDIDATE__.fileBytes / 1048576;
const maxTotalMiB = __CANDIDATE__.bytes / 1048576;
const usable = (item: Entry) =>
  item.size <= __CANDIDATE__.fileBytes && (item.size > 0 || !readOnlyTest(item.file));
const sizes = (list: Entry[]) => list.reduce((n, item) => n + item.size, 0);

async function files(request: Request, index: number, after: number) {
  const batch = await request<{ items: Omit<Entry, 'id'>[]; next: number | null; total: number }>({
    action: 'files',
    index,
    after,
  });
  return {
    entries: batch.items.map((item, i) => ({ ...item, id: after + i })),
    next: batch.next,
    total: batch.total,
  };
}
function recommend(entries: Entry[], platform: BuildOptions['platform'] | undefined) {
  const source = entries.filter((item) => usable(item) && checkable(item.file, platform));
  const test = source.find((item) => testEntry.test(item.file));
  const code = source
    .filter((item) => !readOnlyTest(item.file))
    .sort(
      (a, b) =>
        Number(a.size === 0) - Number(b.size === 0) ||
        Number(scriptFile.test(a.file)) - Number(scriptFile.test(b.file)) ||
        Number(/\.txt$/i.test(a.file)) - Number(/\.txt$/i.test(b.file)) ||
        Number(b.file.startsWith('src/')) - Number(a.file.startsWith('src/')),
    );
  const first = code[0];
  return {
    files: [...(first ? [first.id] : []), ...(test ? [test.id] : [])],
    writable: first ? [first.id] : [],
    check: test?.id ?? first?.id ?? -1,
  };
}

export function EnvironmentSettings({
  project,
  en,
  request,
  setup,
  terminalSettings,
  controls,
  model,
  ready,
  providers,
  refresh,
}: Props) {
  const [data, set] = useState<Data>();
  const [selection, select] = useState<{ files: number[]; writable: number[]; check: number }>({
    files: [],
    writable: [],
    check: -1,
  });
  const [terminal, setTerminal] = useState(false);
  const [duration, period] = useState<Config['duration']>('day');
  const [query, filter] = useState('');
  const [busy, work] = useState('');
  const [message, report] = useState('');
  const [problem, warn] = useState('');
  const auto = controls.build.state;
  const preparingDefaults = preparing(auto);
  const sequence = useRef(0);
  const dialog = useRef<AbortController | undefined>(undefined);
  const read = useCallback(
    async (keep?: { index: number; entries: Entry[]; platform: BuildOptions['platform'] }) => {
      const n = ++sequence.current;
      const [status, options] = await Promise.all([
        request<Readiness>({ action: 'readiness' }),
        setup
          ? request<BuildOptions>({
              action: 'buildOptions',
              ...(terminalSettings && { includeTerminal: true as const }),
            })
          : undefined,
      ]);
      let batch: { entries: Entry[]; next: number | null; total: number } = {
        entries: [],
        next: null,
        total: 0,
      };
      if (options?.index && (options.source === 'none' || options.source === 'managed')) {
        batch = await files(request, options.index, 0);
        const maximum = Math.max(
          keep?.index === options.index ? keep.entries.length - 1 : -1,
          ...options.files,
        );
        while (batch.next !== null && batch.next <= maximum && n === sequence.current) {
          const extra = await files(request, options.index, batch.next);
          batch = { ...extra, entries: [...batch.entries, ...extra.entries] };
        }
      }
      if (n !== sequence.current) return;
      set({ status, ...(options && { options }), ...batch });
      if (keep && keep.index === options?.index && keep.platform === options.platform) return;
      setTerminal(options?.terminal === true);
      period(options?.duration ?? 'day');
      select(
        options?.source === 'managed'
          ? {
              files: options.files,
              writable: options.writable.filter((id) => {
                const row = batch.entries[id];
                return row && supportedScript(row.file, options.platform);
              }),
              check: options.check ?? -1,
            }
          : recommend(batch.entries, options?.platform),
      );
      filter('');
    },
    [request, setup, terminalSettings],
  );
  useEffect(() => {
    if (auto === 'prepare') return;
    work('read');
    void read()
      .catch(() => warn('UNAVAILABLE'))
      .finally(() => work(''));
    return () => {
      sequence.current++;
      dialog.current?.abort();
    };
  }, [read, auto]);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (data?.status.state !== 'declared') return;
    const id = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [data]);
  const options = data?.options;
  const starter = options && starterScope(options);
  const status = data?.status;
  const state =
    status?.state === 'declared' && status.expires <= now + 15000
      ? status.expires <= now
        ? 'expired'
        : 'expiring'
      : status?.state;
  const registered = options?.engine === 'registered';
  const windows = terminalSettings && (options?.platform === 'windows' || options?.platform === 'wsl2');
  const engineBusy = !!busy || preparingDefaults || options?.engine === 'unsupported' || !!options?.busy;
  const external = options?.source === 'external';
  const blocked = options?.source === 'invalid' || external;
  const entries = data?.entries ?? [];
  const selected = entries.filter((item) => selection.files.includes(item.id));
  const checks = selected.filter((item) => checkable(item.file, options?.platform));
  const check = checks.find((item) => item.id === selection.check);
  const chosen = entries.filter((item) => item.file.toLowerCase().includes(query.toLowerCase()));
  const missing = preparingDefaults
    ? defaultBuildText(auto, en)
    : !registered
      ? en
        ? 'Select an isolation engine first.'
        : '请先选择隔离引擎。'
      : !model || !ready
        ? en
          ? 'Connect a model to continue.'
          : '请先连接可用的构建模型。'
        : !selection.writable.length
          ? en
            ? 'Choose at least one editable source file.'
            : '请至少勾选一个可写的源文件。'
          : !check
            ? en
              ? 'Choose a file to check.'
              : '请指定验证入口。'
            : !selected.every(usable) ||
                selected.length > __CANDIDATE__.files ||
                sizes(selected) > __CANDIDATE__.bytes
              ? en
                ? 'Reduce the file scope or size.'
                : '请缩小范围，核对单文件和总大小。'
              : '';
  const usablePlan = !missing && !blocked && !options?.busy;
  const labels = {
    absent: ['未配置', 'Not configured'],
    invalid: ['需检查', 'Check setup'],
    expired: ['已到期', 'Expired'],
    expiring: ['即将到期', 'Expiring'],
    declared: ['已配置', 'Configured'],
  };
  const summary = state ? labels[state][Number(en)] : en ? 'Checking…' : '读取中…';
  function toggle(id: number, write: boolean) {
    const field = write ? 'writable' : 'files';
    const keep = selection[field].includes(id);
    const values = keep ? selection[field].filter((i) => i !== id) : [...selection[field], id];
    const next = { ...selection, [field]: values };
    if (write && !keep && !next.files.includes(id)) next.files = [...next.files, id];
    if (!write && keep) next.writable = next.writable.filter((i) => i !== id);
    if (!next.files.includes(next.check))
      next.check =
        entries.find((item) => next.files.includes(item.id) && checkable(item.file, options?.platform))?.id ??
        -1;
    select(next);
    report('');
  }
  async function run(action: 'read' | 'choose' | 'scan' | 'save' | 'more', target?: 'windows' | 'wsl2') {
    if (busy) return;
    work(action);
    report('');
    warn('');
    try {
      if (action === 'choose') {
        const controller = new AbortController();
        dialog.current = controller;
        const response = await request<{ registered?: boolean; cancelled?: boolean }>(
          { action: 'chooseEngine', ...(target && { target }) },
          controller.signal,
        );
        if (response.cancelled) {
          report(en ? 'Selection cancelled.' : '已取消选择。');
          return;
        }
        if (!response.registered) throw Error('REVIEW');
        // A first manual selection may still be editing its file list.
        // Only an existing managed declaration needs a new engine binding.
        if (options?.source === 'managed') {
          controls.build.check();
          refresh();
        }
      }
      if (action === 'scan') {
        await controls.write({ action: 'scan', key: key() });
        refresh();
      }
      if (action === 'more' && options && data && data.next !== null) {
        const batch = await files(request, options.index, data.next);
        set({ ...data, ...batch, entries: [...entries, ...batch.entries] });
        return;
      }
      if (action === 'save' && options && usablePlan) {
        await controls.write({
          action: 'configureBuild',
          key: key(),
          duration,
          stamp: options.stamp,
          ...(terminalSettings && terminal && { terminal: true as const }),
          ...selection,
        });
        refresh();
      }
      if (action === 'read' || action === 'save') controls.build.check();
      await read(
        action === 'choose' && options
          ? { index: options.index, entries, platform: options.platform }
          : undefined,
      );
      tick(Date.now());
      if (action === 'save')
        report(
          en
            ? 'Saved. Return to Super or Work to send your message.'
            : '配置已保存。回到会话，选择 Super 或 Work 后发送。',
        );
    } catch (error) {
      warn(
        action === 'choose' &&
          error instanceof Error &&
          ['INVALID', 'DENIED', 'UNAVAILABLE'].includes(error.message)
          ? 'ENGINE'
          : error instanceof Error
            ? error.message
            : 'REVIEW',
      );
    } finally {
      work('');
    }
  }
  const stateHint =
    options?.engine === 'invalid'
      ? en
        ? 'Installation changed. Select the verified folder again.'
        : '环境文件已变更或不可读，请重新选择已核验的目录。'
      : options?.engine === 'unsupported'
        ? en
          ? 'This platform is unsupported.'
          : '当前平台不支持隔离构建。'
        : registered
          ? en
            ? 'Registered for this profile. The host verifies the engine on each build.'
            : '本机已登记，所有项目可复用。每次构建仍会核验实际隔离能力。'
          : en
            ? 'Select a private, dedicated installation once to use it across projects.'
            : '可选择已有的专用环境目录，所有项目可复用。';
  return (
    <div className="settings-section environment-settings">
      <div className="settings-section-head">
        <div>
          <h2>{en ? 'Build environment' : '构建环境'}</h2>
          <p>
            {project.name} ·{' '}
            {en
              ? 'A Worker edits a copy and runs checks. Review changes before applying.'
              : 'Worker 在隔离副本里修改、测试。新任务按会话权限保存到当前项目。'}
          </p>
        </div>
        <button type="button" className="outline" disabled={!!busy} onClick={() => void run('read')}>
          <Icon name="refresh" size={14} />
          {en ? 'Refresh' : '重新核对'}
        </button>
      </div>
      <div className="settings-card environment-summary">
        <div>
          <small>{en ? 'Project scope' : '当前项目'}</small>
          <h3>{preparingDefaults ? (en ? 'Preparing…' : '自动准备中') : summary}</h3>
          {auto && auto !== 'manual' && <p role="status">{defaultBuildText(auto, en)}</p>}
          {status?.state === 'declared' && !starter && (
            <p>
              {status.files} {en ? 'files' : '个文件'} · {status.writable} {en ? 'writable' : '个可写'} ·{' '}
              {en ? 'Expires' : '到期'} {new Date(status.expires).toLocaleString(en ? 'en' : 'zh-CN')}
            </p>
          )}
          {options?.changed && (
            <p>
              {en
                ? 'Review the updated project or engine before saving.'
                : '索引、授权或引擎已变化，请复核下方范围后保存。'}
            </p>
          )}
          {blocked && (
            <p>
              {external
                ? en
                  ? 'This custom declaration is managed outside the workbench.'
                  : '已有本机自定义配置，工作台会保留其扩展、测试和授权范围。'
                : en
                  ? 'The private declaration is invalid. Repair it in the local profile.'
                  : '原配置格式或访问权限无效。请在本机档案中核对项目的 environment.json。'}
            </p>
          )}
        </div>
        <span
          className="status"
          data-state={
            state === 'declared' && status?.state === 'declared' && status.model === 'matched'
              ? 'active'
              : 'pending'
          }
        >
          {state === 'declared' && status?.state === 'declared' && status.model === 'incompatible'
            ? en
              ? 'Rebind model'
              : '需重新绑定模型'
            : en
              ? 'Isolated builds'
              : '隔离构建'}
        </span>
      </div>
      {setup && options ? (
        <div className="settings-card setup-steps">
          <section>
            <header>
              <Icon name="box" />
              <h3>{en ? 'Isolation engine' : '隔离引擎'}</h3>
              <span className="spacer" />
              <small>{platforms[options.platform]}</small>
            </header>
            {!external && (
              <>
                {!preparingDefaults && <p>{stateHint}</p>}
                <div className="wrap">
                  {windows ? (
                    <>
                      <button
                        type="button"
                        className={registered && options.platform === 'windows' ? 'primary' : 'outline'}
                        aria-pressed={registered && options.platform === 'windows'}
                        disabled={engineBusy || (registered && options.platform === 'windows')}
                        onClick={() => void run('choose', 'windows')}
                      >
                        {en ? 'PowerShell · built in' : 'PowerShell · 内置'}
                      </button>
                      <button
                        type="button"
                        className={registered && options.platform === 'wsl2' ? 'primary' : 'outline'}
                        aria-pressed={registered && options.platform === 'wsl2'}
                        disabled={engineBusy}
                        onClick={() => void run('choose', 'wsl2')}
                      >
                        WSL2 · Bash
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={engineBusy}
                      className={registered ? 'outline' : 'primary'}
                      onClick={() => void run('choose')}
                    >
                      <Icon name="folder" size={15} />
                      {registered
                        ? en
                          ? 'Change installation'
                          : '更换环境目录'
                        : en
                          ? 'Select installation'
                          : '选择环境目录'}
                    </button>
                  )}
                </div>
                {windows && (
                  <small>
                    {en
                      ? 'PowerShell works without WSL. For Bash, select a paired WSL2 installation. Applies to all projects.'
                      : 'PowerShell 可直接使用。切换到 Bash 时请选择已配对的专用 WSL2 目录。切换对所有项目生效。'}
                  </small>
                )}
                <details className="engine-guide">
                  <summary>
                    {registered
                      ? en
                        ? 'Installation and rebinding'
                        : '安装与重新绑定'
                      : en
                        ? 'How do I prepare the first installation?'
                        : '高级选项 · 手动安装与绑定'}
                  </summary>
                  <p>
                    {options.platform === 'linux'
                      ? en
                        ? 'Prepare a dedicated Linux Docker engine and an offline toolchain. Select the private directory containing fixture.json with the image and executable digests.'
                        : '在专用 Linux Docker 引擎上准备离线工具链。选择包含 fixture.json 的私有目录，清单须绑定镜像和执行程序摘要。'
                      : options.platform === 'windows'
                        ? en
                          ? 'Windows uses the built-in PowerShell host and a private AppContainer automatically. WSL2 is optional and is only used when you explicitly register a WSL2 engine.'
                          : 'Windows 默认使用系统 PowerShell 和专用 AppContainer 自动准备环境。WSL2 是可选引擎，只有你手动登记时才会使用。'
                        : en
                          ? 'Use a matching Linux package and its verified checksum. From the desktop package root, run the installer below. Select the resulting private folder containing fixture.json, bridge.json and bridge.key.'
                          : '准备同版本 Linux 安装包和核验过的 SHA-256。在桌面安装包根目录运行下方命令。选择生成的私有目录，其中应包含 fixture.json、bridge.json 和 bridge.key。'}
                  </p>
                  {options.platform !== 'linux' && options.platform !== 'windows' && (
                    <code>
                      {options.platform === 'wsl2'
                        ? '.\\bin\\node.exe .\\environment\\product-environment.mjs install "$Private\\guest" $LinuxKit $TrustedSha256'
                        : './bin/node environment/product-environment.mjs install "$PRIVATE/guest" "$LINUX_KIT" "$TRUSTED_SHA256"'}
                    </code>
                  )}
                  {options.platform !== 'linux' &&
                    options.platform !== 'windows' &&
                    options.platform !== 'other' && (
                      <>
                        <p>
                          {en
                            ? 'From a source checkout, use the following command. Supply a new private folder, a matching Linux archive and its independently verified SHA-256.'
                            : '使用源码版时，在仓库根目录运行下方命令。依次替换为新的私有安装目录、同版 Linux 压缩包的绝对路径和独立核实的 SHA-256。'}
                        </p>
                        <code>
                          {options.platform === 'wsl2'
                            ? 'node scripts/product-environment.mjs install "$Private\\guest" $LinuxKit $TrustedSha256'
                            : 'node scripts/product-environment.mjs install "$PRIVATE/guest" "$LINUX_KIT" "$TRUSTED_SHA256"'}
                        </code>
                        <p>
                          {options.platform === 'wsl2'
                            ? en
                              ? 'Requires Linux x64, WSL2 and systemd.'
                              : '需要 Linux x64 包，先启用 WSL2 与 systemd。'
                            : en
                              ? 'Requires Linux ARM64 and macOS virtualization.'
                              : '需要 Linux ARM64 包和 macOS 虚拟化支持。'}{' '}
                          {en
                            ? 'The installer downloads dependencies and creates a dedicated guest. After a guest reboot, run product-pair.mjs and select the new binding.'
                            : '安装器将下载依赖并创建专用虚拟机。虚拟机重启后，用 product-pair.mjs 复核并选择新的绑定目录。'}
                        </p>
                      </>
                    )}
                  {options.platform === 'windows' && (
                    <p>
                      {en
                        ? 'The bundled runtime is prepared on first launch. No Bash, WSL2, Docker or manual command is required.'
                        : '首次启动会自动准备随包运行时，不需要 Bash、WSL2、Docker 或手动执行命令。'}
                    </p>
                  )}
                  <p>
                    {en
                      ? 'Keep installation files outside your projects. Only choose a trusted installation.'
                      : '安装目录必须在项目之外。仅选择可信安装，系统窗口会再次确认。'}
                  </p>
                </details>
              </>
            )}
            {external && <p>{en ? 'Uses your existing local installation.' : '使用已有的本机配置。'}</p>}
          </section>
          <section>
            <header>
              <Icon name="key" />
              <h3>{en ? 'Build model' : '构建模型'}</h3>
              <span className="spacer" />
              <button type="button" className="outline" onClick={providers}>
                {en ? 'Manage' : '管理模型'}
              </button>
            </header>
            <p>
              {ready && model
                ? model.model +
                  ' · ' +
                  (model.provider === 'local'
                    ? en
                      ? 'Local service'
                      : '本机服务'
                    : en
                      ? 'The approved scope can be sent to this provider.'
                      : '批准后，外部供应商可接收所选范围内的内容。')
                : en
                  ? 'Connect a model and set it as the global default.'
                  : '请先连接可用模型并设为全局默认。'}
            </p>
          </section>
          {!blocked && (
            <section>
              <header>
                <Icon name="code" />
                <h3>
                  {starter ? (en ? 'First file' : '新项目首个文件') : en ? 'Files and checks' : '文件与验证'}
                </h3>
                <span className="spacer" />
                <button
                  type="button"
                  className="outline"
                  disabled={!!busy || preparingDefaults || controls.busy || options.busy}
                  onClick={() => void run('scan')}
                >
                  {options.index ? (en ? 'Rescan' : '重新扫描') : en ? 'Scan and suggest' : '扫描并推荐范围'}
                </button>
              </header>
              {starter ? (
                <>
                  <p>
                    {en
                      ? 'In Super or Work, describe a webpage or name a language such as JavaScript, TypeScript, JSX or TSX. Other languages depend on the active environment. You can also name a root-level .txt file and specify its line count.'
                      : '在 Super 或 Work 里描述需要的网页，或指定 JavaScript、TypeScript、JSX、TSX 等。其他语言取决于当前构建环境。也可指定根目录下的一个 .txt 文件和行数。'}
                  </p>
                  <small>
                    {en
                      ? 'Saved files are indexed automatically. Rescan after adding files outside the workbench.'
                      : '保存后自动将新文件纳入项目。自行添加文件后可重新扫描。'}
                  </small>
                </>
              ) : !options.index ? (
                <p>
                  {en
                    ? 'Scan locally to find source and test files. No files are sent.'
                    : '扫描只在本机建立索引，自动推荐源文件和验证入口，不向模型发送内容。'}
                </p>
              ) : (
                <>
                  <p>
                    {en
                      ? 'Choose up to ' +
                        __CANDIDATE__.files +
                        ' files, each up to ' +
                        maxFileMiB +
                        ' MiB. The encoded snapshot must fit within ' +
                        maxTotalMiB +
                        ' MiB. Empty sources can be edited. Tests stay read-only.'
                      : '最多选择 ' +
                        __CANDIDATE__.files +
                        ' 个文件，单文件不超过 ' +
                        maxFileMiB +
                        ' MiB，编码后快照合计不超过 ' +
                        maxTotalMiB +
                        ' MiB。空源文件可编辑，测试入口保持只读。'}
                  </p>
                  <input
                    autoComplete="off"
                    type="search"
                    aria-label={en ? 'Filter files' : '筛选文件'}
                    placeholder={en ? 'Filter loaded files' : '筛选已加载的文件'}
                    value={query}
                    onChange={(e) => filter(e.target.value)}
                  />
                  <div className="scope-files">
                    <div className="scope-row">
                      <b>{en ? 'File' : '项目文件'}</b>
                      <span>{en ? 'Read' : '读取'}</span>
                      <span>{en ? 'Edit' : '可写'}</span>
                    </div>
                    {chosen.slice(0, 200).map((item) => (
                      <div className="scope-row" key={item.id}>
                        <span title={item.file}>
                          {item.file} <small>{item.size} B</small>
                        </span>
                        <input
                          autoComplete="off"
                          type="checkbox"
                          checked={selection.files.includes(item.id)}
                          disabled={!usable(item) || !!busy}
                          aria-label={(en ? 'Read ' : '读取 ') + item.file}
                          onChange={() => toggle(item.id, false)}
                        />
                        <input
                          autoComplete="off"
                          type="checkbox"
                          checked={selection.writable.includes(item.id)}
                          disabled={
                            !usable(item) ||
                            readOnlyTest(item.file) ||
                            !supportedScript(item.file, options.platform) ||
                            !!busy
                          }
                          aria-label={(en ? 'Edit ' : '可写 ') + item.file}
                          onChange={() => toggle(item.id, true)}
                        />
                      </div>
                    ))}
                    {!chosen.length && <p>{en ? 'No matching files' : '没有匹配文件'}</p>}
                    {chosen.length > 200 && (
                      <small>
                        {en ? 'Narrow the filter to see more.' : '只展示前 200 项，请缩小筛选范围。'}
                      </small>
                    )}
                    {data?.next !== null && (
                      <button type="button" disabled={!!busy} onClick={() => void run('more')}>
                        {en ? 'Load more' : '加载更多'} · {entries.length}/{data?.total}
                      </button>
                    )}
                  </div>
                  <div className="setup-selects">
                    <label>
                      {en ? 'Verification' : '验证入口'}
                      <select
                        autoComplete="off"
                        value={selection.check}
                        disabled={!!busy}
                        onChange={(e) => select({ ...selection, check: Number(e.target.value) })}
                      >
                        <option value={-1}>{en ? 'Select a source or test' : '选择源文件或测试'}</option>
                        {checks.map((item) => (
                          <option key={item.id} value={item.id}>
                            {verificationLabel(item.file, en) + ' · ' + item.file}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {en ? 'Valid for' : '有效期'}
                      <select
                        autoComplete="off"
                        disabled={!!busy}
                        value={duration}
                        onChange={(e) => period(e.target.value as Config['duration'])}
                      >
                        <option value="hour">{en ? '1 hour' : '1 小时'}</option>
                        {options.duration !== undefined && (
                          <option value="hourTask">
                            {en
                              ? 'Approve within 1 hour · finish within 24 hours'
                              : '1 小时内批准，已批准任务可执行至第 24 小时'}
                          </option>
                        )}
                        <option value="day">{en ? '24 hours' : '24 小时'}</option>
                        <option value="week">{en ? '7 days' : '7 天'}</option>
                      </select>
                    </label>
                  </div>
                  {terminalSettings && (
                    <label className="wrap">
                      <input
                        type="checkbox"
                        autoComplete="off"
                        disabled={!!busy || options.busy}
                        checked={terminal}
                        onChange={(e) => setTerminal(e.currentTarget.checked)}
                      />
                      {en
                        ? 'Allow Worker commands in an offline copy of the selected files'
                        : '允许 Worker 在所选文件的离线副本中运行终端命令'}
                    </label>
                  )}
                  <p>
                    {selected.length} {en ? 'selected' : '个已选'} · {selection.writable.length}{' '}
                    {en ? 'writable' : '个可写'} · {sizes(selected).toLocaleString()} B
                  </p>
                  {!check && (
                    <small>
                      {en
                        ? 'Select HTML, JS, TS, Python, C/C++, Rust, Java, Go or a root-level .txt file for a fixed check.'
                        : '勾选 HTML、JS、TS、Python、C/C++、Rust、Java、Go 或根目录下的 .txt 文件作为固定检查入口。'}
                    </small>
                  )}
                </>
              )}
              {options.busy && (
                <p>
                  {en
                    ? 'Resolve the existing build before changing scope.'
                    : '请先处理正在运行或待核查的构建。'}
                </p>
              )}
              {!!options.index && !starter && (
                <div className="setup-save wrap">
                  <button
                    type="button"
                    className="primary"
                    disabled={!!busy || controls.busy || !usablePlan}
                    onClick={() => void run('save')}
                  >
                    {options.source === 'managed'
                      ? en
                        ? 'Confirm and renew'
                        : '确认并续期'
                      : en
                        ? 'Save build settings'
                        : '保存构建配置'}
                  </button>
                  {missing && <small>{missing}</small>}
                </div>
              )}
            </section>
          )}
        </div>
      ) : !setup ? (
        <p>{en ? 'Use a full local workbench to configure builds.' : '请从本机启动完整工作台配置构建。'}</p>
      ) : null}
      <div role="status" className="setup-status">
        {problem ? (
          <div className="settings-form-error">
            {problem === 'ENGINE'
              ? en
                ? 'Select a private installation with a valid manifest and bridge.'
                : '请通过系统窗口选择项目外的专用安装目录，检查清单、桥接文件和私有权限。'
              : describe(problem, en)}
          </div>
        ) : busy ? (
          busy === 'choose' ? (
            en ? (
              'Continue in the system dialog…'
            ) : (
              '请在系统窗口中确认…'
            )
          ) : en ? (
            'Checking…'
          ) : (
            '正在核对…'
          )
        ) : (
          message
        )}
      </div>
    </div>
  );
}
