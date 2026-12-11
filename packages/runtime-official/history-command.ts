import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { historyReceiptsForThread } from './history-receipts.ts';

const [sessionId, dir, threadId] = process.argv.slice(2);
if (!sessionId || !dir || !threadId) process.exit(1);
const messages = await getSessionMessages(sessionId, { dir });
process.stdout.write(JSON.stringify(historyReceiptsForThread(messages, threadId)));
