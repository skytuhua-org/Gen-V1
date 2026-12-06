import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Service } from '../../packages/core/service.ts';

/** M10 read surface for the task-owned background drawer. Registered beneath
 * the existing local session, origin and CSRF guards; mutations go through
 * /api/commands so every change keeps its command receipt. */
export function registerBackgroundRoutes(app: FastifyInstance, service: Service) {
  app.get('/api/background', async (request, reply) => {
    const query = z.strictObject({ threadId: z.string().min(1).max(200).optional() }).parse(request.query);
    reply.header('Cache-Control', 'no-store');
    const intakeStatus = service.intake.status();
    return {
      sequence: service.store.sequence,
      works: service.backgroundWork.works(query.threadId).map(work => ({
        workId: work.workId, owner: work.owner, kind: work.kind, lifetime: work.lifetime, state: work.state,
        outcome: work.outcome, blockedReason: work.blockedReason, title: work.title,
        command: work.command ? { executable: work.command.executable, argv: work.command.argv, cwd: work.command.cwd } : null,
        processIdentity: work.processIdentity ? { pid: work.processIdentity.pid, creationToken: work.processIdentity.creationToken } : null,
        deadlineMs: work.deadlineMs, startedAtMs: work.startedAtMs, settledAtMs: work.settledAtMs,
        outputRef: work.outputRef, error: work.error, createdAt: work.createdAt, updatedAt: work.updatedAt,
      })),
      schedules: service.backgroundWork.scheduler.schedules().map(schedule => ({
        wakeupId: schedule.wakeupId, taskId: schedule.taskId, state: schedule.state, paused: schedule.paused,
        trigger: schedule.trigger, scheduleTimezone: schedule.scheduleTimezone, nextDueAtMs: schedule.nextDueAtMs,
        lastRunAtMs: schedule.lastRunAtMs, skippedTotal: schedule.skippedTotal,
      })),
      humanSteps: service.backgroundWork.humanSteps(query.threadId),
      idleOptIns: service.backgroundWork.idleOptIns(),
      intake: {
        status: {
          enabled: intakeStatus.enabled,
          available: intakeStatus.available,
          config: intakeStatus.config ? {
            repositoryId: intakeStatus.config.repositoryId,
            enabled: intakeStatus.config.enabled,
            sourceInstallation: intakeStatus.config.sourceInstallation,
          } : null,
          lastPollAt: intakeStatus.lastPollAt,
          lastError: intakeStatus.lastError,
        },
        records: service.intake.records().map(record => ({
          intakeId: record.intakeId, sourceInstallation: record.sourceInstallation, repositoryId: record.repositoryId,
          eventId: record.eventId, receivedAt: record.receivedAt, disposition: record.disposition,
          rejectionReason: record.rejectionReason, proposedTask: record.proposedTask, decision: record.decision,
        })),
      },
      closeSummary: service.backgroundWork.closeSummary(),
    };
  });
  app.get('/api/background/work/:workId/output', async (request, reply) => {
    const params = z.strictObject({ workId: z.string().min(1).max(200) }).parse(request.params);
    const query = z.strictObject({ threadId: z.string().min(1).max(200), cursor: z.coerce.number().int().min(0).optional() }).parse(request.query);
    reply.header('Cache-Control', 'no-store');
    return service.backgroundWork.readOutput(params.workId, query.threadId, query.cursor ?? 0);
  });
}
