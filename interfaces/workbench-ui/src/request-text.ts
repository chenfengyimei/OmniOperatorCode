import { uuid } from './channel.ts';

export function eventRequest(text: string) {
  const value = text.trim();
  if (/^\/events?(?:\s|$)/i.test(value)) return true;
  return (
    !/(?:写代码|改代码|开发|重构|修复|部署|提交代码|修改文件|实现|搭建|\b(?:implement|refactor|deploy|code|fix)\b)/i.test(
      value,
    ) &&
    /(?:外部委托|外部事件|事件订阅|接收事件|(?:创建|新建|暂停|恢复|删除|查看|运行|更新|生成|每天|定时).{0,32}(?:日报|定时报告)|事件记录|事件源|信息源|接收渠道|日报渠道|(?:订阅|取消订阅|接收|查看|关注).{0,32}(?:外部消息|事件|渠道|日报|issue|pull request|\bpr\b|飞书|qq|留言板|网站更新|网址|https:\/\/)|订阅.{0,24}消息|webhook|event sources?|external events?|subscribe to|daily (?:digest|report))/i.test(
      value,
    )
  );
}

// Only unambiguous discussion in a Super conversation can bypass the
// build lane. Mixed instructions stay in the ordinary approval flow.
export function discussion(text: string) {
  const ask = text.trim();
  // A past-tense tool lookup can contain an execution verb. Match the
  // whole question so a request to run something still enters development.
  if (
    /^(?:请问[，, ]*)?(?:(?:前端|后端|可视化|测试|开发)?\s*(?:worker|工作会话|子代理)(?:[ :：]+[a-z0-9_-]+)?\s*)?(?:刚才|刚刚|最近|这次|已经)?(?:(?:运行|执行|调用|使用|用|跑)了(?:哪些|什么)(?:工具|命令|测试)(?:[，, ]*测试通过了吗)?|测试(?:通过了吗|结果如何|成功了吗|失败了吗|结果怎么样))[?？。!！]*$/i.test(
      ask,
    ) ||
    /^(?:what (?:tools|commands|tests) did (?:the )?(?:[\w-]+ )?worker (?:use|run|call)|did (?:the )?tests pass)\??$/i.test(
      ask,
    )
  )
    return true;
  // A status subject can name the action being monitored. Keep the
  // whole clause anchored so an added instruction still goes to build.
  const question = ask.replace(/[ \t]/g, '');
  if (
    /^(?:请问[，,]?)?(?:现在|目前|当前|这次|本次|上次|前端|后端|可视化|系统|代码|工程|项目|模块|任务|测试|开发|页面|应用|网站|worker|main|super|agent|的|修复|重构|优化|运行|执行|部署|更新)+(?:(?:进度|进展)(?:如何|怎么样|到哪了)|到哪一步了|还(?:需|需要|要)多久)[?？。!！]*$/i.test(
      question,
    ) ||
    /^(?:请问[，,]?)?(?:为什么|为何)(?:这(?:个|次的?)|当前)?(?:任务|开发|项目|运行|工作|worker|会话)?(?:不能|无法|没有|没法)继续(?:了|下去)?[?？。!！]*$/i.test(
      question,
    )
  )
    return true;
  // A topic can name a change. Look for a separate instruction before
  // treating an explicit invitation to discuss it as a question.
  const invitation =
    /^(?:请问[，,]?)?(?:我们|你|我)?(?:可以|能否|能|要不要|想)?请?(?:只|先|再)?(?:继续(?:讨论|聊)|讨论(?!区|组)|聊一?聊)(?:一下|下)?/.exec(
      question,
    )?.[0];
  if (invitation) {
    const topic = question.slice(invitation.length);
    if (
      /(?:[，,、。？！；;!?]|然后|之后|接着|顺便|并且?|完|再|后)(?:再|直接|请|帮我|开始|把|继续){0,3}(?:改|修改|修复|重构|优化|开发|编码|运行|启动|安装|测试一下|跑|做|写|提交|推送|实现|执行|更新|部署|创建|新增|删除)/.test(
        topic,
      )
    )
      return false;
    const single = /^[^，,、。？！；;!?\n\r]*[?？。!！]*$/.test(topic);
    if (
      single &&
      !/顺便|请把|继续/.test(topic) &&
      (invitation.includes('只讨论') ||
        /^(?:如何|怎么|怎样|为什么|为何)/.test(topic) ||
        /(?:方案|策略|原理|思路|架构|计划)(?:吗|吧|呢)?[?？。!！]*$/.test(topic))
    )
      return true;
  }
  if (
    !ask ||
    /[\n\r]|(?:继续(?![ \t]*(?:讨论|聊))|顺便|请把|帮我|需要你|改成|改为|更换|新增|增加|添加|修复|重做|调整|重试|重构|合并|优化|实现|创建|删除|运行|执行命令|部署|更新|写入|取消|停止)|\b(?:change|fix|edit|run|add|remove|update|implement|deploy|retry|stop|cancel)\b/i.test(
      ask,
    )
  )
    return false;
  if (/^(?:你好|您好|嗨|在吗|早上好|谢谢|测试消息\s*\d*|hello|hi|hey|thanks)[！!。.？?]*$/i.test(ask))
    return true;
  if (/^(?:只回答|只问一下|先不改|先别改|just discuss|question only)/i.test(ask)) return true;
  if (
    /修改|改一下|改下|改代码|执行一下|开发一下|做一个|做一下|写一个|写一下|补充|加上|替换|保存|提交|推送|再跑/.test(
      ask,
    )
  )
    return false;
  // Resume a conversation without treating a bare “继续” or a mixed
  // instruction such as “继续讨论，然后修改” as a discussion.
  if (/继续[ \t]*(?:讨论|聊)|\bcontinue (?:discussing|chatting|the discussion)\b/i.test(ask)) {
    return (
      !/开发|执行|重启|安装|测试一下|再跑|\b(?:build|install|write|commit|push|merge|restart)\b/i.test(ask) &&
      /^(?:请问|(?:我们|你)?(?:可以|能否|能|要不要)?(?:请|先|再)?继续[ \t]*(?:讨论|聊)|(?:can we |let['’]s |please )?continue (?:discussing|chatting|the discussion)\b)/i.test(
        ask,
      )
    );
  }
  if (invitation || ask.startsWith('我想聊')) return true;
  return (
    /^(?:请问|为什么|为何|情况怎么样|进展|目前情况|现在怎么样|完成了没|你是谁|解释一下|能否解释|现在进度|进度|目前进度|做到哪|现在做到哪|还要多久|还需多久|当前进度|怎么样了|你觉得|你认为|what(?:'s|\s)|how\s|why\s|explain\s|status\b)/i.test(
      ask,
    ) ||
    /(?:到哪一步了|进展如何|进度如何|还要多久|是怎么回事|是什么意思|怎么样了|完成了吗|在做什么|有什么区别|what is the status)[?？。!！]*$/i.test(
      ask,
    )
  );
}

// Keep user prose and quoted lines intact. Only translate the two fixed build
// messages and a recognized WB15 or WB16 reference header.
export function requestText(text: string, en: boolean) {
  if (/^Verify fixed candidate [0-9a-f]{64}$/.test(text))
    return en ? 'Recheck these changes' : '再次检查这份修改';
  if (/^Verified isolated candidate [0-9a-f]{64}$/.test(text))
    return en ? 'Isolated checks passed' : '隔离检查通过';
  return text.replace(
    /(^|\n\n)\[(Source|Diff) reference (\{[^\n]*\})\](?=\n|$)/g,
    (raw, space, kind, meta) => {
      try {
        const value = JSON.parse(meta);
        const { file, line, end, side, digest, run, candidate, base, workerId } = value;
        const hash = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
        if (
          typeof file !== 'string' ||
          !file ||
          /[\r\n]/.test(file) ||
          !Number.isSafeInteger(line) ||
          !Number.isSafeInteger(end) ||
          line < 1 ||
          end < line ||
          end - line >= 32 ||
          !hash(digest)
        )
          return raw;
        if (
          kind === 'Source'
            ? Object.keys(value).length !== 4
            : Object.keys(value).length !== (workerId === undefined ? 8 : 9) ||
              (workerId !== undefined && (typeof workerId !== 'string' || !uuid.test(workerId))) ||
              typeof run !== 'string' ||
              !run ||
              !hash(base) ||
              !hash(candidate) ||
              !['base', 'candidate'].includes(side)
        )
          return raw;
        const type =
          kind === 'Source'
            ? en
              ? 'Source'
              : '源码'
            : side === 'base'
              ? en
                ? 'Before'
                : '修改前'
              : en
                ? 'After'
                : '修改后';
        return space + '[' + type + ' · ' + file + ' · L' + line + (end > line ? '–' + end : '') + ']';
      } catch {
        return raw;
      }
    },
  );
}

// Display the fixed, trailing file lists on a recorded assignment only.
// This text has no bearing on the approved scope of any request.
export function assignmentText(objective: string, en: boolean) {
  const marker = '\nScope: ';
  const start = objective.lastIndexOf(marker);
  if (start < 1) return objective;
  const parts = objective.slice(start + marker.length).split('; editable: ');
  if (parts.length !== 2) return objective;
  try {
    const [all, editable] = parts.map((part) => JSON.parse(part));
    const paths = (v: unknown): v is string[] =>
      Array.isArray(v) && v.every((p) => typeof p === 'string' && p && !/[\p{Cc}\p{Cf}]/u.test(p));
    if (!paths(all) || !paths(editable) || !all.length || !editable.every((p) => all.includes(p)))
      return objective;
    const readOnly = all.filter((p) => !editable.includes(p));
    const separator = en ? ', ' : '、';
    return [
      objective.slice(0, start),
      ...(editable.length ? [(en ? 'Editable · ' : '可编辑 · ') + editable.join(separator)] : []),
      ...(readOnly.length ? [(en ? 'Read only · ' : '只读 · ') + readOnly.join(separator)] : []),
    ].join('\n');
  } catch {
    return objective;
  }
}

// An older trust grant can leave a masked history entry. Don't carry the
// host's opaque suffix into headings, searches or new branch titles.
export function conversationName(row: { id: string; title: string; created: number }, en: boolean) {
  if (row.title === '… ' + row.id.slice(0, 8))
    return (
      (en ? 'Previous conversation' : '历史会话') +
      ' · ' +
      new Date(row.created).toLocaleString(en ? 'en' : 'zh-CN')
    );
  return row.title.trim() || (en ? 'Untitled conversation' : '未命名会话');
}
