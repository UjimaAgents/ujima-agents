import type { OrchestratorTool } from './types.js';
import {
  messageReactTool,
  channelListTool,
  channelReadTool,
  channelReplyTool,
  channelSetMemberModeTool,
} from './channel.js';
import { channelRecallTool } from './channel-recall.js';
import { globTool } from './glob.js';
import { grepTool } from './grep.js';
import { goalModeTool, goalStartTool, goalTaskUpdateTool, questionAskTool } from './goal.js';
import { lsTool } from './ls.js';
import { downloadTool, fetchTool } from './web-tools.js';
import { computerTool } from './computer.js';
import { shellTool } from './shell.js';
import { agentDelegateTool } from './agent-delegate.js';
import { agentManageTool } from './agent-manage.js';
import { scheduleTool } from './schedule.js';
import { webSearchTool } from './web-search.js';
import { memoryForgetTool, memoryRecallTool, memoryWriteTool } from './memory.js';
import {
  workflowAdvanceTool,
  workflowListTool,
  workflowRunTool,
  workflowTransitionTool,
  workflowViewTool,
} from './workflow.js';
import {
  selfProcedureAddTool,
  selfProcedureListTool,
  selfProcedureRemoveTool,
  selfProcedureViewTool,
} from './self-procedure.js';
import { procedureTool } from './procedure.js';
import { procedureListTool, procedureViewTool } from './procedure-read.js';
import {
  editTool,
  multieditTool,
  viewTool,
  writeTool,
} from './workspace-tools.js';
import { skillReadTool } from './skill-read.js';

export const ORCHESTRATOR_TOOLS = {
  'channel.reply': channelReplyTool,
  'message.react': messageReactTool,
  'channel.list': channelListTool,
  'channel.read': channelReadTool,
  'channel.set_member_mode': channelSetMemberModeTool,
  view: viewTool,
  write: writeTool,
  edit: editTool,
  multiedit: multieditTool,
  ls: lsTool,
  glob: globTool,
  grep: grepTool,
  shell: shellTool,
  computer: computerTool,
  fetch: fetchTool,
  download: downloadTool,
  web_search: webSearchTool,
  procedure: procedureTool,
  'self.procedure.add': selfProcedureAddTool,
  'self.procedure.remove': selfProcedureRemoveTool,
  'self.procedure.list': selfProcedureListTool,
  'self.procedure.view': selfProcedureViewTool,
  'procedure.list': procedureListTool,
  'procedure.view': procedureViewTool,
  'channel.recall': channelRecallTool,
  'goal.mode': goalModeTool,
  'goal.start': goalStartTool,
  'goal.task.update': goalTaskUpdateTool,
  'question.ask': questionAskTool,
  'memory.write': memoryWriteTool,
  'memory.recall': memoryRecallTool,
  'memory.forget': memoryForgetTool,
  schedule: scheduleTool,
  'agent.delegate': agentDelegateTool,
  'agent.manage': agentManageTool,
  'skill.read': skillReadTool,
  'workflow.run': workflowRunTool,
  'workflow.list': workflowListTool,
  'workflow.view': workflowViewTool,
  'workflow.advance': workflowAdvanceTool,
  'workflow.transition': workflowTransitionTool,
} as unknown as Record<string, OrchestratorTool>;

// Re-export from shared registry — single source of truth.
export {
  ALWAYS_AVAILABLE_AGENT_TOOLS,
  DEPRECATED_TOOL_ALIASES,
  filterDeprecatedToolIds,
  listCustomRoleToolIds,
  listEffectiveAgentToolIds,
  REMOVED_TOOL_IDS,
} from '@ujima/shared';

export { listBackgroundJobs, terminateBackgroundJob, peekBackgroundJob } from './shell.js';
export type { BackgroundJobSnapshot } from './shell.js';
export type { OrchestratorTool, ToolExecutionContext } from './types.js';
