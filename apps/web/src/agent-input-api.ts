import {AgentFollowUpTargetSchema,AgentInputTicketSchema,type AgentFollowUp} from '../../../packages/contracts/agent-input.ts';
import {authenticated, command, read} from './api.ts';

const invalidResponse = () => new Error('The agent input response is invalid.');
const checked = <T,>(schema: {safeParse(value: unknown): {success: true; data: T} | {success: false}}, value: unknown): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
};

export const getAgentFollowUpTarget = (parentThreadId: string, jobId: string, signal?: AbortSignal) => authenticated(() => fetch('/api/agents/follow-up-target?' + new URLSearchParams({parentThreadId, jobId}), {credentials: 'same-origin', cache: 'no-store', signal})).then(read<unknown>).then(value => checked(AgentFollowUpTargetSchema, value));
/** Reuse commandId after uncertain HTTP delivery. A new ID is a new explicit input. */
export const sendAgentFollowUp = (parentThreadId: string, input: AgentFollowUp, commandId: string, isCurrent?: () => boolean) => command('agent.followUp', input, parentThreadId, commandId, isCurrent);
export const getAgentInputTicket = (parentThreadId: string, ticketId: string, signal?: AbortSignal) => authenticated(() => fetch('/api/agents/inputs/' + encodeURIComponent(ticketId) + '?' + new URLSearchParams({parentThreadId}), {credentials: 'same-origin', cache: 'no-store', signal})).then(read<unknown>).then(value => checked(AgentInputTicketSchema, value));
