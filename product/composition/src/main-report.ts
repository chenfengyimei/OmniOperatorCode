import type { ProductInput, ProductRun, WorkspaceItem } from '@omnioperator/pd-contracts';
import { cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { batchHandoff } from './batch-handoff.js';
import { componentSource, requestBody } from './build-target.js';
import { changeSummary } from './change-summary.js';
import { deliveryReceipt } from './control.js';
import { checksum } from './link.js';
import { promptBytes } from './model-context.js';
import { precedingBatches } from './module-progress.js';
import { saveInstruction, saveResult } from './project-save.js';
import { candidateFacts } from './review.js';
import { shellSource } from './script-check.js';
import { readSteps } from './team-records.js';
import { buildEvidence, proofSnapshot, verification } from './verification.js';
import { workerNote } from './worker-thread.js';
import { deliveryBytes } from './workspace.js';

type Facts = ReturnType<typeof candidateFacts>;
// A summary may refer back to a public link supplied in this request.
// A Worker note cannot introduce a new destination into Main's prompt.
function allowedLinks(value: string, request: string) {
  const addresses = (s: string) => s.match(/https?:\/\/[^\s<>"'`[\]()，。；、！？]+/gi) ?? [];
  const supplied = new Set(addresses(request));
  if ((value.match(/https?:\/\//gi) ?? []).length !== addresses(value).length) return false;
  for (const address of addresses(value)) {
    if (!supplied.has(address)) return false;
    try {
      const url = new URL(address);
      if (url.username || url.password || url.search || url.hash || address.includes('\\')) return false;
    } catch {
      return false;
    }
  }
  return true;
}
type Report = { text: string; seal: string };

// Limit Main to the original approved request, a bounded Worker note and
// verified results. No patch, file contents, credentials or tool arguments.
export function reportInput(
  db: Journal,
  run: ProductRun,
  input: ProductInput,
  facts: Facts,
  available: number,
) {
  const proof = proofSnapshot(db, run.id);
  const last = proof.operations.at(-1);
  requireThat(
    !facts.mismatch &&
      proof.candidate === facts.candidate &&
      !proof.spec.verification &&
      !proof.spec.direct &&
      proof.operations.some((op) => op.kind === 'edit') &&
      last?.kind === 'test' &&
      last.test?.candidate === facts.candidate &&
      last.test.status === 'passed' &&
      last.test.exit === 0,
    'REVIEW',
  );
  const previous = precedingBatches(db, run, db.need<{ trust: number }>('binding', run.id).trust);
  const earlier = previous.map((parent) => {
    requireThat(saveResult(db, parent) === 'saved', 'REVIEW');
    const prior = candidateFacts(db, parent.id);
    return { changed: prior.changed, createdFiles: prior.createdFiles };
  });
  const rawNote = workerNote(db, run.id);
  const delta = previous.length ? undefined : facts.numberChange;
  const note = rawNote && changeSummary(rawNote, delta);
  const request = requestBody(input.text);
  if (!note || !request || !allowedLinks(note, request) || /\x60{3}|\/Users\/|\/home\/|[A-Z]:\\/i.test(note))
    return;
  // Include a module's own explanation only with the files that were
  // actually verified in that batch. A later batch can have the same owner.
  const proposals = [...previous, run].flatMap((batch, i) =>
    readSteps(db, batch.id).flatMap((step) => {
      if (step.role !== 'worker' || step.state !== 'completed') return [];
      const changed = earlier[i]?.changed ?? facts.changed;
      const files = step.files.filter((file) => changed.includes(file));
      if (!files.length) return [];
      const summary = explanation(step.summary, request);
      return summary
        ? [
            {
              worker: step.workerId.slice(0, 8),
              files,
              summary: Array.from(changeSummary(summary, delta)).slice(0, 320).join(''),
            },
          ]
        : [];
    }),
  );
  // Keep the complete request and the verified facts. Optional module
  // proposals can yield space before the host falls back to the Worker.
  const render = (include: boolean) =>
    JSON.stringify({
      request,
      ...(include && proposals.length && { untrustedWorkerProposals: proposals }),
      workerNote: note,
      verified: {
        ...(earlier.length && { previouslySaved: earlier }),
        changed: facts.changed,
        created: facts.created,
        createdFiles: facts.createdFiles,
        lines: facts.lines,
        failedChecks: proof.operations.filter((op) => op.kind === 'test' && op.test?.status === 'failed')
          .length,
        ...([facts, ...earlier].some((f) => f.changed.some((name) => componentSource.test(name))) && {
          componentCheck:
            'The built-in JSX/TSX check parses syntax only. Do not infer project type checking or rendering.',
        }),
        ...([facts, ...earlier].some((f) => f.changed.some((name) => shellSource.test(name))) && {
          scriptCheck:
            'The fixed shell script check covers syntax only. Execution requires its own command receipt.',
        }),
        finalIsolatedCheck: 'passed',
        delivery: 'not applied',
      },
    });
  for (const include of proposals.length ? [true, false] : [false]) {
    const body = render(include);
    if (Array.from(body).length <= 65536 && promptBytes(body) + 4096 <= available) return cleanText(body);
  }
  return;
}

// Main has its own screened reply. OW01's short Worker summary bound must
// not discard a longer Main report. Leave room for the live WB08 receipt.
const reportCharacters = 16384;
// Delivery and verification are rendered from live records only. Discard a
// generic, overlong, unsafe or contradictory reply without asking again.
export function explanation(reply: string, request = '') {
  const text = cleanText(reply).trim();
  const length = Array.from(text).length;
  if (
    length < 6 ||
    length > reportCharacters ||
    !allowedLinks(text, requestBody(request)) ||
    // Internal proof fields are not a user-visible test result. In
    // particular a final pass does not invalidate earlier failed checks.
    /(?:failedChecks|finalIsolatedCheck|untrustedWorkerProposals|previouslySaved)/.test(text) ||
    /(?:[<>{}]|[\x60]{3}|\/Users\/|\/home\/|[A-Z]:\\|写回|提交|部署|发布|上线|推送|落盘|保存到|写入项目|已应用|验收通过|工作区|工作目录|本地磁盘|\b(?:applied|committed|deployed|published|pushed|saved|merged|writeback|workspace|repository|disk)\b)/i.test(
      text,
    )
  )
    return;
  return text;
}

function reportSeal(db: Journal, run: ProductRun, trust: number, text: string) {
  return digest([
    db.project,
    run.session,
    run.id,
    run.key,
    trust,
    run.answer,
    db.need('build-seal', run.id),
    text,
  ]);
}
export function storeReport(db: Journal, run: ProductRun, trust: number, text: string) {
  db.put('main-report', run.id, { text, seal: reportSeal(db, run, trust, text) });
}

function storedReport(db: Journal, run: ProductRun, trust: number, request: string) {
  try {
    const report = db.get<Report>('main-report', run.id);
    if (report && report.seal === reportSeal(db, run, trust, report.text))
      return explanation(report.text, request);
  } catch {
    /* An optional report cannot invalidate an independently sealed build. */
  }
  return;
}

function deliveryText(db: Journal, id: string, trust: number, candidate: string, en: boolean) {
  const row = deliveryReceipt(db, trust, id);
  if (row === 'uncertain' || (row && row.candidate !== candidate))
    return en ? 'Delivery needs inspection.' : '写回结果待核查。';
  if (row?.state === 'applied') return en ? 'Recorded as applied to the project.' : '记录显示已写回项目。';
  if (row?.state === 'restored') return en ? 'The write was undone.' : '已撤销写回。';
  if (row?.state === 'committed') return en ? 'Recorded as committed.' : '记录显示已提交。';
  return en ? 'No project write recorded.' : '尚无项目写回记录。';
}

// A preview represents one saved page, never a guessed URL or the latest
// unrelated index.html. An old turn loses its shortcut if the bytes change.
function savedPage(db: Journal, id: string, changed: string[], candidate: string) {
  const pages = changed.filter((name) => /\.html?$/i.test(name) && name.length <= 512 && publicPath(name));
  const file = pages.find((name) => /(^|\/)index\.html?$/i.test(name)) ?? pages[0];
  if (!file) return;
  const index = db.get<number>('workspace', 'revision');
  const item = db.get<WorkspaceItem[]>('workspace', 'index')?.find((entry) => entry.file === file);
  if (!index || !item || item.size > 256 * 1024) return;
  const text = db
    .need<{ files: [string, string][] }>('candidate', id)
    .files.find(([name]) => name === file)?.[1];
  if (!text || text.split('\n').length > 2000) return;
  // Compare the exact delivered bytes, including the file's original BOM
  // and line endings. A later edit of those bytes invalidates the shortcut.
  const undo = db.get<{ candidate: string; original: [string, string][] }>('undo', id);
  if (undo && undo.candidate !== candidate) return;
  const raw = undo?.original.find(([name]) => name === file)?.[1];
  const bytes = raw ? deliveryBytes(Buffer.from(raw, 'base64').toString('utf8'), text) : Buffer.from(text);
  if (item.size === bytes.length && item.digest === checksum(bytes)) return { index, ...item };
  return;
}

function fileLink(file: string) {
  // Unusual names remain literal. Never interpolate a name into Markdown syntax unchecked.
  if (!publicPath(file) || file.length > 512 || !/^[\p{L}\p{N}_ ./-]+$/u.test(file))
    return file.slice(0, 200);
  return '[' + file + '](' + file.replaceAll(' ', '%20') + ')';
}

// Never replace the PD10 candidate receipt. Derive the WB08 answer on read,
// so a later verification, write or undo cannot leave stale delivery claims.
function describeBuild(
  db: Journal,
  run: ProductRun,
  input: ProductInput,
  trust: number,
  includeSummary = true,
  status = saveResult(db, run),
) {
  const en = !/\p{Script=Han}/u.test(requestBody(input.text));
  try {
    const facts = candidateFacts(db, run.id);
    const proof = verification(db, run.id, trust);
    requireThat(buildEvidence(db, run.id, trust, proof), 'REVIEW');
    const prior =
      status === 'saved'
        ? precedingBatches(db, run, trust).flatMap((parent) => {
            const state = saveResult(db, parent);
            requireThat(state === 'saved' || state === 'undone', 'REVIEW');
            return state === 'saved' ? [candidateFacts(db, parent.id)] : [];
          })
        : [];
    const changed = facts.remaining.length
      ? facts.changed
      : [...prior.flatMap((f) => f.changed), ...facts.changed];
    const created = prior.reduce((count, f) => count + f.createdFiles.length, facts.createdFiles.length);
    const names =
      changed
        .slice(0, 8)
        .map((f) => f.slice(0, 200))
        .join(en ? ', ' : '、') + (changed.length > 8 ? '…' : '');
    const delivery = deliveryText(db, run.id, trust, facts.candidate, en);
    if (facts.mismatch && facts.target) {
      const goal =
        facts.target.file +
        (facts.target.lines
          ? en
            ? ' (' + facts.target.lines + ' lines)'
            : '（' + facts.target.lines + ' 行）'
          : '');
      return en
        ? 'Request not fulfilled. Requested ' + goal + '. The actual change was ' + names + '. ' + delivery
        : '未完成这条需求。你要求' +
            (facts.target.create ? '创建 ' : '修改 ') +
            goal +
            '，实际改动为 ' +
            names +
            '。当时的隔离检查没有验证你要求的文件。' +
            delivery;
    }
    const count = facts.lines
      ? en
        ? ' (' + facts.lines + ' nonblank lines)'
        : '（' + facts.lines + ' 行非空文本）'
      : '';
    const mixed = created > 0 && created < changed.length;
    const change = en
      ? (mixed ? 'Updated and added ' : facts.created ? 'Created ' : 'Edited ') +
        names +
        count +
        ' in isolation.'
      : '隔离环境中' +
        (mixed ? '修改并新建了 ' : facts.created ? '新建了 ' : '修改了 ') +
        names +
        count +
        '。';
    const checked =
      proof?.state === 'passed'
        ? en
          ? 'Independent recheck passed.'
          : '独立复验通过。'
        : proof?.state === 'failed'
          ? en
            ? 'Independent recheck failed.'
            : '独立复验失败。'
          : proof?.state === 'review'
            ? en
              ? 'Recheck needs inspection.'
              : '复验结果待核查。'
            : en
              ? 'Final isolated check passed.'
              : '最终隔离检查通过。';
    let summary = includeSummary && storedReport(db, run, trust, input.text);
    // A missing optional response, including an interrupted stream, must
    // not hide a screened Worker result. Keep attribution and never copy
    // fallback prose into inherited history or claim it came from Main.
    if (includeSummary && !summary) {
      try {
        const binding = db.get<{ direct?: true; mainReport?: true }>('binding', run.id);
        if (binding?.direct || binding?.mainReport) {
          const note = workerNote(db, run.id);
          const safe = note && explanation(note, input.text);
          if (safe) summary = binding?.direct ? safe : '**Worker**  ' + safe;
        }
      } catch {
        // Optional prose cannot obscure the verified result.
      }
    }
    if (summary && !prior.length) summary = changeSummary(summary, facts.numberChange);
    if (status === 'working') return en ? 'Working…' : '正在处理…';
    if (status === 'conflict')
      return en
        ? 'The project changed. I stopped without overwriting your files. Should I use the latest version?'
        : '项目内容有变化，我没有覆盖你的文件。要基于最新内容继续修改吗？';
    const instruction = status === 'stopped' && saveInstruction(db, run.id);
    if (
      instruction &&
      instruction.permission !==
        (db.get<{ revision: number }>('session-permission', run.session)?.revision ?? 0)
    )
      return en
        ? 'Permission changed before I could save the changes. Your files were left alone.'
        : '会话权限已变更，我已停止保存，原文件保持不变。';
    if (status === 'stopped')
      return proof?.state === 'failed'
        ? en
          ? 'The changes failed the checks. I did not save them.'
          : '修改没有通过检查，未保存到项目。'
        : en
          ? 'I could not finish saving the changes.'
          : '本次修改未能保存到项目。';
    if (status === 'uncertain')
      return en
        ? 'I could not confirm the final file contents. I did not repeat the write.'
        : '暂时无法确认文件的最终内容，已停止重复写入。';
    if (status === 'undone') return en ? 'Changes undone.' : '本次修改已撤销。';
    if (status === 'saved') {
      if (facts.remaining.length) {
        const files = facts.changed
          .slice(0, 8)
          .map(fileLink)
          .join(en ? ', ' : '、');
        const left = facts.remaining.map((u) => u.files[0]).join(en ? ', ' : '、');
        const continued = batchHandoff(db, run, trust, () => status === 'saved', facts.remaining);
        return en
          ? 'Saved ' +
              files +
              '. ' +
              (continued ? 'Continued in the next batch: ' : 'Outside this delivery: ') +
              left +
              '.'
          : '已保存 ' +
              files +
              '。' +
              (continued ? '已转入下一批处理的模块有 ' : '本批未保存的模块有 ') +
              left +
              '。';
      }
      const lead = mixed
        ? en
          ? 'Updated and added '
          : '已在当前项目修改并新建 '
        : en
          ? facts.created
            ? 'Created '
            : 'Updated '
          : '已在当前项目' + (facts.created ? '新建 ' : '修改 ');
      const end = en ? ' in the current project.' : '。';
      if (!includeSummary) return lead + names + count + end;
      const webPage = savedPage(db, run.id, facts.changed, facts.candidate);
      const fileNames =
        changed
          .slice(0, 8)
          .map(fileLink)
          .join(en ? ', ' : '、') + (changed.length > 8 ? '…' : '');
      const heading = webPage
        ? en
          ? 'Page ' + (facts.created ? 'created' : 'updated')
          : facts.created
            ? '网页已创建'
            : '网页已更新'
        : en
          ? 'Files ' + (!mixed && facts.created ? 'created' : 'updated')
          : !mixed && facts.created
            ? '文件已创建'
            : '修改已完成';
      const title = summary && /^#{1,6}\s+/.test(summary) ? '' : '## ' + heading + '\n\n';
      const verified =
        proof?.state === 'passed'
          ? en
            ? '\n\n**Verification**  Project checks passed.'
            : '\n\n**验证结果**　项目检查已通过。'
          : '';
      const detail =
        verified && changed.some((file) => componentSource.test(file))
          ? en
            ? ' The built-in JSX/TSX check covers syntax only.'
            : '内置 JSX/TSX 检查仅验证组件语法。'
          : '';
      const scripts =
        verified && changed.some((file) => shellSource.test(file))
          ? en
            ? ' The built-in shell script check covers syntax only.'
            : '内置 Shell 脚本检查仅验证语法。'
          : '';
      const answer =
        title +
        (summary ? summary + '\n\n' : '') +
        lead +
        (fileNames.length <= 12288 ? fileNames : names) +
        count +
        end +
        verified +
        detail +
        scripts;
      return { answer, ...(webPage && { webPage }) };
    }
    return (
      (summary ? summary + '\n\n' : '') + change + (en ? ' ' : '') + checked + (en ? ' ' : '') + delivery
    );
  } catch {
    if (status)
      return en
        ? 'I cannot verify the final result. I will not repeat this change.'
        : '我无法确认最终结果，已停止重复操作。';
    return en
      ? 'The original verification record could not be confirmed. Inspect the changes before continuing.'
      : '无法核实原始验证记录，请先核查变更。';
  }
}

export function buildReply(...args: Parameters<typeof describeBuild>) {
  const reply = describeBuild(...args);
  return typeof reply === 'string' ? { answer: reply } : reply;
}

export function buildAnswer(...args: Parameters<typeof describeBuild>) {
  return buildReply(...args).answer;
}
