import { hash, check } from '@omnioperator/rt-contracts';
import { chat, go } from './index.js';
import { sessions } from './session.js';
/** One source per logical conversation, never accept transport options from a model. */
export function goSession(
  scope: { project: string; agent: string; session: string },
  credential: () => string,
  stream = true,
) {
  for (const id of [scope.project, scope.agent, scope.session]) check('Id', id);
  const config = { ...go, credential, stream, timeoutMs: 50000 };
  sessions.set(config, hash(['go-v1', scope.project, scope.agent, scope.session]));
  return chat(config);
}
