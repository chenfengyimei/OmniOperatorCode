import type { Run } from './channel.js';

// The wire values ask and build keep existing conversations compatible.
// An old plan is a text-only exchange. Never upgrade it to a tool session.
export const modes = ['build', 'work', 'ask'] as const;
export type ActiveMode = (typeof modes)[number];
export function activeMode(mode: Run['mode']): ActiveMode {
  return mode === 'plan' ? 'ask' : mode;
}
export function engineeringMode(mode: string | undefined | null): mode is 'build' | 'work' {
  return mode === 'build' || mode === 'work';
}
export const textModes = { build: 'Super', work: 'Work', ask: 'Chat', plan: 'Chat' } as const;
export const modeInfo = {
  build: [
    '告诉我想做什么。Super 会完成修改、检查并向你汇报结果。',
    'Describe what you need. Super makes the changes, checks them and reports back.',
  ],
  work: [
    '直接修改和检查代码，适合小改动和快速修复。',
    'Edit code and run checks directly in this conversation, without a planning step.',
  ],
  ask: [
    '讨论需求、设计方案或解释代码。只聊天，不派工、不调用工具。',
    'Discuss ideas, plan or explain code. No delegation or tools.',
  ],
} as const;
export function roleName(mode: Run['mode'], en: boolean) {
  if (mode === 'build') return en ? 'Main' : '主会话';
  if (mode === 'work') return en ? 'Work session' : '工作会话';
  return en ? 'Chat' : '聊天';
}
