# N04 本机补充实验 · 订阅与插件反复创建和释放

2026-12-12 · 代码提交 `63830028a5a9440e8d250f466304154e2560f885` · macOS 27.2.1 ARM64 · Node.js 24.16.0 · pnpm 11.25.0 · SQLite 3.53.0

每种驱动使用新实例和临时目录，订阅额度限制为 1。每轮激活同一插件并同时发起 8 次卸载，100 轮都只清理一次。此后不发送事件，连续申请 1,000 份有效期为 1 ms 的观察授权，逐次推进手动时钟，检查旧句柄已关闭且等待数回到 0。最后核对运行中和阻塞计数、关闭结果与残留资源。

| 驱动 | 卸载请求 | 工厂清理 | 正常关闭的到期订阅 | 计时等待峰值 / 最终值 | 关闭残留 |
| --- | --- | --- | --- | --- | --- |
| 内存 | 800 | 100 | 1,000 | 1 / 0 | 空 |
| SQLite | 800 | 100 | 1,000 | 1 / 0 | 空 |

本实验在本地独立运行，不计入自动化用例总数。计时等待数来自注入的测试时钟，不能据此推断常驻进程内存上限、真实休眠唤醒或长时间磁盘表现。

## 复现

根目录执行 `pnpm run build` 后，将下方代码作为标准输入交给 `node --input-type=module`。全程使用受信测试工厂与可控时钟，SQLite 文件在退出时自动清理。

```js
import assert from 'node:assert/strict';
import { createKernel } from '@omnioperator/composition';
import {
  ManualClock,
  TestBackend,
  counterPlugin,
  testOptions,
  testClient,
  unwrap,
  withTempDirectory,
  fixtures,
  nextTurn,
} from '@omnioperator/testing';
for (const kind of ['memory', 'sqlite'])
  await withTempDirectory(async (directory) => {
    const clock = new ManualClock(),
      backend = new TestBackend();
    const plugin = counterPlugin(backend.counter);
    const options = testOptions(backend, clock);
    const host = createKernel({
      ...options,
      storage: { kind, directory },
      definitions: [],
      instance: { maxSubscriptions: 1 },
      plugins: [{ ...plugin, spaceId: 'lab', validators: [backend.counter.validator] }],
    });
    unwrap(await host.start());
    let timers = 0,
      peak = 0;
    const wait = clock.waitUntil.bind(clock);
    clock.waitUntil = async (...args) => {
      timers++;
      peak = Math.max(peak, timers);
      try {
        return await wait(...args);
      } finally {
        timers--;
      }
    };
    const api = unwrap(host.management()),
      client = await testClient(api);
    const p = unwrap(api.admin('plugin', 'lab')),
      g = unwrap(api.admin('grants', 'lab'));
    const id = plugin.manifest.id;
    let expired = 0,
      concurrent = 0;
    try {
      for (let j = 0; j < 100; j++) {
        unwrap(await api.activate(p, plugin.manifest, plugin.factory));
        const results = await Promise.all(Array.from({ length: 8 }, () => api.unload(p, id)));
        for (const r of results) assert.equal(unwrap(r).state, 'absent');
        assert.equal(plugin.calls.cleanup, ++concurrent);
      }
      for (let i = 0; i < 1000; i++) {
        const grant = unwrap(
          await api.grant(g, {
            action: 'observe',
            subject: fixtures().Subject,
            targetId: 'execution',
            approval: false,
            until: clock.sample().wallMs + 1,
          }),
        );
        const sub = unwrap(client.subscribe(grant.id, 'execution', () => {}));
        clock.advance(1);
        await nextTurn();
        assert.equal(sub.state, 'closed');
        assert.equal(timers, 0);
        expired++;
      }
      const health = unwrap(host.health());
      assert.equal(health.active, 0);
      assert.equal(health.blocked, 0);
      assert.equal(peak, 1);
    } finally {
      const end = unwrap(await host.close());
      assert.equal(end.complete, true);
      assert.deepEqual(end.residual, []);
      assert.equal(timers, 0);
      console.log(
        JSON.stringify({ kind, expired, concurrent, cleanup: plugin.calls.cleanup, peak, timers, end }),
      );
    }
  });
```
