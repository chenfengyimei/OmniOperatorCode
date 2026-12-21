export const modeInfo = {
  ask: ['回答问题、解释代码，不修改文件。', 'Ask questions or explain code without changing files.'],
  plan: [
    '分析需求、给出实施步骤，不执行工具。',
    'Analyze requirements and outline steps without running tools.',
  ],
  build: [
    '在隔离环境中创建新项目的首个文件，或修改已有代码并检查。确认后才写回项目。',
    'Create the first file or edit existing code and run checks in isolation. Review before applying changes.',
  ],
} as const;
export const textModes = { ask: ['咨询', 'Ask'], plan: ['规划', 'Plan'], build: ['构建', 'Build'] };
