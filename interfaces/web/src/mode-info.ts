export const modeInfo = {
  ask: ['回答问题、解释代码，不修改文件。', 'Ask questions or explain code without changing files.'],
  plan: [
    '分析需求、给出实施步骤，不执行工具。',
    'Analyze requirements and outline steps without running tools.',
  ],
  build: [
    '委派 Worker 在隔离副本中修改文件、运行检查。确认后才写回项目。',
    'Delegate edits and checks to an isolated Worker. Review before applying changes.',
  ],
} as const;
export const textModes = { ask: ['咨询', 'Ask'], plan: ['规划', 'Plan'], build: ['构建', 'Build'] };
