import type { HostConfig, RuntimeConfig } from '@omnioperator/rt-composition';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { hash, ensure } from '@omnioperator/rt-contracts';
import type { Budget, ExecutionContract } from '@omnioperator/ow-contracts';
import type { Client } from '@omnioperator/sdk';
import type { Subject } from '@omnioperator/protocols';
import { capacities, workerLimits, summaryRoom } from './capacity.js';
import { routes } from './channel-binding.js';
import { dispatchFor } from '@omnioperator/rt-composition/dispatch-v1';
export { bindKernel } from '@omnioperator/rt-adapters';
export type { HostConfig };
export interface MainRequest {
  projectId: string;
  id: string;
  objective: string;
  deadline: number;
  budget: Budget;
}
export function runtimeAdapter(
  options: RuntimeConfig,
  resolve: (id: string, profile: string, workspace: string) => HostConfig,
) {
  const host = createManagedRuntime(options);
  const dispatch = dispatchFor(host);
  function open(c: ExecutionContract, profile: string) {
    const input = resolve(c.assignmentId, profile, c.workspace);
    ensure(input.config.definition.model === c.model, 'DENIED');
    const limits = input.config.limits;
    const budget = {
      tokens: Math.min(c.budget.tokens, limits.tokens),
      costMicros: Math.min(c.budget.costMicros, limits.costMicros),
      steps: Math.min(c.budget.steps, limits.steps),
      tools: Math.min(c.budget.tools, limits.tools),
    };
    const handle = host.openDormant(
      { ...input, id: c.assignmentId },
      {
        assignmentId: c.assignmentId,
        agentDefinitionId: input.config.definition.id,
        modelBinding: c.model,
        workspaceBinding: c.workspace,
        allowedCapabilities: c.capabilities,
        objective: c.objective,
        acceptanceCriteria: c.criteria,
        inputReferences: c.inputs,
        deadline: c.deadline,
        outputContract: 'json',
        budget: { ...limits, ...budget },
      },
    );
    // RT10 bounds one segment. Only a tool-capable Worker explicitly
    // configured for settled continuation can use the assignment's full
    // step/tool reservation. Money and tokens never roll between segments.
    const renewable =
      'continueOnLimit' in input.config &&
      input.config.continueOnLimit === true &&
      budget.tools > 0 &&
      c.capabilities.length > 0;
    capacities.set(handle, renewable ? { ...budget, steps: c.budget.steps, tools: c.budget.tools } : budget);
    return handle;
  }
  const mainWorkspace = (project: string) => hash(['main', project]);
  async function main(r: MainRequest) {
    const workspace = mainWorkspace(r.projectId),
      input = resolve(r.id, 'main', workspace);
    const { definition, limits } = input.config;
    ensure(!input.bindings.length && !definition.tools.length, 'DENIED');
    const handle = dispatch.openMain(
      { ...input, id: r.id },
      {
        assignmentId: r.id,
        agentDefinitionId: definition.id,
        objective: r.objective,
        inputReferences: [],
        workspaceBinding: workspace,
        allowedCapabilities: [],
        modelBinding: definition.model,
        budget: {
          ...limits,
          tools: 0,
          steps: 1,
          tokens: Math.min(limits.tokens, r.budget.tokens),
          costMicros: Math.min(limits.costMicros, r.budget.costMicros),
          retries: 0,
        },
        deadline: r.deadline,
        acceptanceCriteria: 'Respond only to the request.',
        outputContract: 'text',
      },
      summaryRoom.get(r),
    );
    try {
      const old = handle.observe();
      if (!old) handle.activate();
      const status = old ?? (await handle.idle());
      ensure(status && ['completed', 'failed', 'cancelled'].includes(status.state), 'CONFLICT');
      await handle.release();
      return status;
    } finally {
      await handle.drain();
    }
  }
  workerLimits.set(open, (requested, project, sent) =>
    dispatch.bindWorkers(requested, { workspace: mainWorkspace(project), sent }),
  );
  return Object.freeze({ open, main, close: host.close });
}
export type RuntimeAdapter = ReturnType<typeof runtimeAdapter>;
export type Handle = ReturnType<RuntimeAdapter['open']>;
export type Observation = NonNullable<ReturnType<Handle['observe']>>;
export function channel(
  sender: Client,
  receiver: Client,
  sendGrant: string,
  receiveGrant: string,
  recipient: Subject,
  name: string,
) {
  const peer = structuredClone(recipient);
  const scope = hash(['owa.p09.v1', sendGrant, receiveGrant, peer, name]);
  const port = {
    async send(id: string, ttl: number) {
      const sent = await sender.send(sendGrant, id, peer, name, { reference: id }, ttl);
      ensure(sent.ok, 'DENIED');
      return sent.value;
    },
    async receive() {
      const packet = await receiver.receive(receiveGrant, name);
      ensure(packet.ok, 'DENIED');
      const d = packet.value;
      if (!d) return;
      const ack = await receiver.consume(d);
      ensure(ack.ok, 'DENIED');
      return {
        delivery: d,
        ack: async () => {
          const ok = await receiver.ack(ack.value);
          ensure(ok.ok, 'CONFLICT');
        },
      };
    },
  };
  routes.set(port.send, scope);
  routes.set(port.receive, scope);
  return port;
}
