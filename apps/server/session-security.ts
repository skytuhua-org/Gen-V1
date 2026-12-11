import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { RequestRateLimit, type DesktopRequestBudget } from './request-rate-limit.ts';

export interface DesktopSession { csrf: string; expiresAt: number; budgetKey: string }

// Public assets need launch and reload bursts. Native/provider work gets a smaller per-session budget.
const desktopLimits = {
  models: 30, 'account-status': 30, 'account-signout': 12, preview: 120,
  'widget-worker': 600, 'plugin-runtime': 600, static: 600,
} satisfies Record<DesktopRequestBudget, number>;

function tooManyRequests(reply: FastifyReply, retryAfter: number) {
  return reply.header('Retry-After', retryAfter).header('Cache-Control', 'no-store').code(429)
    .send({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait before retrying.' } });
}

/** Owns local desktop session issuance, host/origin admission, CSRF custody,
 * launch-token validation and the coarse per-budget request gate. Route modules
 * receive only the live-session predicate; they never mutate session custody. */
export function registerDesktopSessionSecurity(app: FastifyInstance, options: { port: number; dev: boolean; launchToken?: string; widgetPort: number }): (request: FastifyRequest) => DesktopSession | undefined {
  const sessions = new Map<string, { csrf: string; expiresAt: number; budgetKey: string }>();
  const sessionReplacements = new Map<string, string>();
  const sessionCookie = (header: string | undefined) => /(?:^|;\s*)harness_session=([a-f0-9]+)/.exec(header ?? "")?.[1];
  const liveSession = (request: FastifyRequest) => {
    const token = sessionCookie(request.headers.cookie), session = token ? sessions.get(token) : undefined;
    return session && session.expiresAt >= Date.now() ? session : undefined;
  };

  const origins = new Set(["http://127.0.0.1:" + options.port, "http://localhost:" + options.port, ...(options.dev ? ["http://127.0.0.1:5173", "http://localhost:5173"] : [])]);
  const hosts = new Set(["127.0.0.1:" + options.port, "localhost:" + options.port]);

  const desktopBudgets = new Map(Object.keys(desktopLimits).map(group => [group, new RequestRateLimit(60_000)]));
  const rejectedRequests = new RequestRateLimit(60_000);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer");
    if(/^\/api\/artifacts\/[^/?]+\/credentials\//.test(request.url))reply.header('Cache-Control','no-store');
    if (!hosts.has(String(request.headers.host))) return reply.code(403).send({ error: { code: "INVALID_HOST", message: "Host is not allowed" } });
    const origin = request.headers.origin;
    if (origin && !origins.has(String(origin))) return reply.code(403).send({ error: { code: "INVALID_ORIGIN", message: "Origin is not allowed" } });
    const group = request.routeOptions.config?.desktopRequestBudget;
    const budget = group ? desktopBudgets.get(group) : undefined;
    const socketKey = request.raw.socket.remoteAddress ?? 'unknown';
    if (!request.url.startsWith("/api/") || request.url.split("?")[0] === "/api/bootstrap") {
      if (group && budget) {
        const retry = budget.retryAfter(socketKey, desktopLimits[group]);
        if (retry !== null) return tooManyRequests(reply, retry);
      }
      return;
    }
    // The production static fallback can match unknown API URLs. It must not
    // turn those requests into authenticated desktop-budget work.
    const protectedGroup = group !== 'static' ? group : undefined;
    const session = liveSession(request);
    if (!session) {
      const retry = protectedGroup ? rejectedRequests.retryAfter(socketKey, 20) : null;
      if (retry !== null) return tooManyRequests(reply, retry);
      return reply.code(401).send({ error: { code: "AUTH_REQUIRED", message: "Reconnect to the local host" } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const csrf = Buffer.from(String(request.headers["x-harness-csrf"] ?? "")), expected = Buffer.from(session.csrf);
      if (csrf.length !== expected.length || !timingSafeEqual(csrf, expected)) {
        const retry = protectedGroup ? rejectedRequests.retryAfter(socketKey, 20) : null;
        if (retry !== null) return tooManyRequests(reply, retry);
        return reply.code(403).send({ error: { code: "CSRF_REQUIRED", message: "Refresh the local session before sending commands" } });
      }
    }
    if (protectedGroup && budget) {
      const retry = budget.retryAfter(session.budgetKey, desktopLimits[protectedGroup]);
      if (retry !== null) return tooManyRequests(reply, retry);
    }
  });
  app.get("/api/bootstrap", async (request, reply) => {
    // Desktop launches share a per-boot secret; without it any local process
    // could mint a session and drive commands and terminals. Production has no
    // unauthenticated fallback: only development hosts may mint without one.
    if (!options.dev && !options.launchToken) return reply.code(503).send({ error: { code: "LAUNCH_TOKEN_UNAVAILABLE", message: "This host was started without a launch token; restart it from the desktop app." } });
    if (options.launchToken) {
      const presented = request.headers["x-harness-launch"];
      const expected = Buffer.from(options.launchToken);
      const supplied = typeof presented === "string" ? Buffer.from(presented) : Buffer.alloc(0);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply.code(403).send({ error: { code: "LAUNCH_TOKEN_REQUIRED", message: "Open Gen V1 from its desktop app to connect to this host." } });
    }
    const existing = sessionCookie(request.headers.cookie);
    let token = existing, session = token ? sessions.get(token) : undefined;
    if ((!session || session.expiresAt < Date.now()) && existing) {
      // A restart can make several in-flight bootstraps present the same lost cookie;
      // they must receive one replacement instead of racing cookies against CSRF tokens.
      token = sessionReplacements.get(existing);
      session = token ? sessions.get(token) : undefined;
    }
    if (!session || session.expiresAt < Date.now()) {
      token = randomBytes(32).toString("hex"); session = { csrf: randomBytes(32).toString("hex"), budgetKey: randomUUID(), expiresAt: Date.now() + 24 * 60 * 60 * 1000 }; sessions.set(token, session);
      if (existing) sessionReplacements.set(existing, token);
    }
    if (sessions.size > 1000) {
      for (const [key, entry] of sessions) if (entry.expiresAt < Date.now()) sessions.delete(key);
      while (sessions.size > 1000) sessions.delete(sessions.keys().next().value!);
    }
    while (sessionReplacements.size > 1000) sessionReplacements.delete(sessionReplacements.keys().next().value!);
    reply.header("Set-Cookie", "harness_session=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400").header("Cache-Control", "no-store");
    return { csrfToken: session.csrf, widgetOrigin: "http://localhost:" + options.widgetPort };
  });

  return liveSession;
}
