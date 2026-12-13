import type * as PD from './generated.js';
export interface ParametersByMethod {
  'daemon.status': PD.DaemonStatusParams;
  'daemon.stop': PD.DaemonStopParams;
  'daemon.doctor': PD.DaemonDoctorParams;
  'projects.open': PD.ProjectsOpenParams;
  'projects.list': PD.ProjectsListParams;
  'projects.trust': PD.ProjectsTrustParams;
  'projects.status': PD.ProjectsStatusParams;
  'conversations.create': PD.ConversationsCreateParams;
  'conversations.list': PD.ConversationsListParams;
  'conversations.get': PD.ConversationsGetParams;
  'conversations.change': PD.ConversationsChangeParams;
  'runs.submit': PD.RunsSubmitParams;
  'runs.get': PD.RunsGetParams;
  'runs.list': PD.RunsListParams;
  'runs.control': PD.RunsControlParams;
  'events.list': PD.EventsListParams;
  'approvals.list': PD.ApprovalsListParams;
  'approvals.decide': PD.ApprovalsDecideParams;
  'model.get': PD.ModelGetParams;
  'model.set': PD.ModelSetParams;
  'usage.get': PD.UsageGetParams;
  'workspace.scan': PD.WorkspaceScanParams;
  'workspace.list': PD.WorkspaceListParams;
  'workspace.read': PD.WorkspaceReadParams;
  'api.start': PD.ApiStartParams;
  'api.stop': PD.ApiStopParams;
  'api.status': PD.ApiStatusParams;
  'project.export': PD.ProjectExportParams;
  'project.checkpoint': PD.ProjectCheckpointParams;
  'tasks.list': PD.TasksListParams;
  'workers.list': PD.WorkersListParams;
  'project.inspect': PD.ProjectInspectParams;
  'config.get': PD.ConfigGetParams;
  'config.set': PD.ConfigSetParams;
}
export type Method = keyof ParametersByMethod;
export interface Transport {
  request<T extends Method>(method: T, params: ParametersByMethod[T]): Promise<unknown>;
}
export interface EventPage {
  events: PD.ProductEvent[];
  cursor: number;
  more: boolean;
}
export interface ModelPort {
  complete(input: PD.ProductInput, signal: AbortSignal, onText: (text: string) => void): Promise<string>;
}
