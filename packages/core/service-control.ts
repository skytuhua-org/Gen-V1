import { isDeepStrictEqual } from 'node:util';
import { HarnessError, type Thread } from '../contracts/index.ts';
import type { ToolOwner } from '../contracts/tool-effects.ts';
import { controlModeSchema, type ControlDriverRegistrationV1 } from '../contracts/interactive-control.ts';
import { ownerFor } from './tool-effects.ts';
import { hostControlDriverRegistry, type BrowserConsentHost } from './browser-consent.ts';
import type { ControlRuntime } from './control-runtime.ts';
import type { ControlDriverOperations } from './desktop-control.ts';

export function controlThreadOwner(thread: Thread): ToolOwner {
  return { ...ownerFor(thread), runId: null };
}

interface ServiceControlFacadeDeps {
  isClosed: () => boolean;
  thread: (threadId: string) => Thread;
  controlRuntime: ControlRuntime;
  controlConsent: BrowserConsentHost;
}

/** Service-facing interactive-control boundary. The consent host remains the
 * sole grant authority; this facade owns only service-open validation, target
 * offer revalidation, and delegation to the approved runtime. */
export class ServiceControlFacade {
  constructor(private readonly deps: ServiceControlFacadeDeps) {}

  /** M16 C3/C4: the single approved driver attaches through host composition
   * (the private desktop sidecar channel), never through a command or tool. */
  attachDriver(driver: ControlDriverOperations, registrations: readonly ControlDriverRegistrationV1[]): void {
    this.assertOpen();
    for (const registration of registrations) {
      try { hostControlDriverRegistry.register(registration); }
      catch (error) {
        if (error instanceof HarnessError && error.code === 'REGISTRY_CONFLICT') continue;
        throw error;
      }
    }
    this.deps.controlRuntime.attachDriver(driver);
  }
  detachDriver(): void { this.deps.controlRuntime.detachDriver(); }

  private assertOpen(): void {
    if (this.deps.isClosed()) throw new HarnessError('CANCELLED_RUN', 'The workspace has closed.');
  }

  /** S02/U02: approved-driver candidate targets for a pending consent. */
  async targets(threadId: string, mode: unknown) {
    this.assertOpen();
    const parsed = controlModeSchema.parse(mode);
    const owner = controlThreadOwner(this.deps.thread(threadId));
    const pending = this.deps.controlConsent.surfaceModel(threadId).pendingConsent;
    if (pending?.state !== 'PENDING' || pending.mode !== parsed || !isDeepStrictEqual(pending.owner, owner)) {
      throw new HarnessError('CAPABILITY_DENIED', 'Target selection requires a pending consent for this mode.');
    }
    const offer = await this.deps.controlRuntime.targets(parsed, threadId, pending.consentId);
    try {
      this.assertOpen();
      const currentOwner = controlThreadOwner(this.deps.thread(threadId));
      const control = this.deps.controlConsent.surfaceModel(threadId);
      if (control.state !== 'consent' || control.pendingConsent?.consentId !== pending.consentId ||
          !isDeepStrictEqual(pending.owner, currentOwner)) {
        throw new HarnessError('CAPABILITY_DENIED', 'The consent changed while selecting targets.');
      }
      this.deps.controlRuntime.recordTargetOffer(threadId, offer);
      return { candidates: offer.candidates, control };
    } catch (error) {
      void this.deps.controlRuntime.discardTargetOffer(threadId, offer.offer);
      throw error;
    }
  }

  /** S05: a consented observation only — bytes stay under the host artifact
   * root and the store keeps the digest (S08). */
  async capture(threadId: string) {
    this.assertOpen();
    this.deps.thread(threadId);
    return this.deps.controlRuntime.capture(threadId);
  }

  /** Fresh observation straight from the driver for pre-dispatch binding. */
  async observe(threadId: string) {
    this.assertOpen();
    this.deps.thread(threadId);
    const { observation } = await this.deps.controlRuntime.observe(threadId);
    return { observation };
  }

  /** One consent-admitted input action through the serialized dispatcher;
   * the durable 'controlAction' record lands after settle (D05/M02). The
   * observation is re-taken from the driver here — client-supplied
   * observations are never dispatch authority (S06). */
  async action(threadId: string, input: { action?: unknown; parameters?: unknown }) {
    this.assertOpen();
    const thread = this.deps.thread(threadId);
    const owner = controlThreadOwner(thread);
    const { grantId, observation } = await this.deps.controlRuntime.observe(threadId);
    return this.deps.controlRuntime.action(threadId, owner, {
      grantId,
      action: String(input.action ?? ''),
      parameters: input.parameters && typeof input.parameters === 'object' && !Array.isArray(input.parameters) ? input.parameters as Record<string, unknown> : {},
      observation,
    });
  }
}
