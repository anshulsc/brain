import { ORCH_CHANNELS } from '../../../shared/ipc/orchestration.js';

export const INTEGRATION_CHANNELS = {
  ...ORCH_CHANNELS,
  launchSpec: 'brain:orch:launch-spec',
  closeLspFile: 'brain:orch:close-lsp-file',
  listGitHubIssues: 'brain:orch:list-github-issues',
  compileSpec: ORCH_CHANNELS.compileSpecToRunInput,
  getRepoMap: ORCH_CHANNELS.getWorkspaceRepoMap,
} as const;
