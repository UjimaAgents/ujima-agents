import {readFileSync} from "node:fs";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";
import {Server as SocketIOServer, type Socket} from "socket.io";
import type {Repository, RuntimeHost, Logger} from "@ujima/runtime-core";
import type {
  ActiveSpiritRegistry,
  ApprovalService,
  AuthService,
  BootstrapService,
  ConversationService,
  GoalSystemService,
  McpRegistryService,
  TierCurationService,
  GovernanceService,
  PluginRegistryService,
  OnboardingService,
  SchedulerService,
  SettingsService,
  SpiritService,
  TaskSessionService,
  TeamStore,
  WorkspaceService,
  WorkflowEngineService,
} from "@ujima/orchestrator";
import { isTelegramPollingEnabled } from "@ujima/orchestrator";
import type {UjimaEvent} from "@ujima/shared";
import {
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  EventSubscribeQuerySchema,
  HealthResponseSchema,
  type WsFrame,
} from "@ujima/api-schema";
import {z} from "zod";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import multipart from "@fastify/multipart";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import {RealtimeService} from "./realtime.js";
import {apiError} from "./routes/route-errors.js";
import {registerAttachmentRoutes} from "./routes/attachments.js";
import {registerConversationRoutes} from "./routes/conversations.js";
import {registerAuthRoutes} from "./routes/auth.js";
import {registerOnboardingRoutes} from "./routes/onboarding.js";
import {registerRunRoutes} from "./routes/runs.js";
import {registerRoleRoutes} from "./routes/roles.js";
import {registerSettingsRoutes} from "./routes/settings.js";
import {registerTaskRoutes} from "./routes/tasks.js";
import {registerTaskSessionRoutes} from "./routes/task-sessions.js";
import {registerMcpRoutes} from "./routes/mcps.js";
import {registerGovernanceRoutes} from "./routes/governance.js";
import {registerPluginRoutes} from "./routes/plugins.js";
import {registerCultureRoutes} from "./routes/culture.js";
import {registerWorkspaceRoutes} from "./routes/workspaces.js";
import {registerAgentRoutes} from "./routes/agents.js";
import {registerChannelMemberModeRoutes} from "./routes/channel-member-modes.js";
import {registerOauthRoutes} from "./routes/oauth.js";
import {registerScheduleRoutes} from "./routes/schedules.js";
import {registerHeartbeatRoutes} from "./routes/heartbeats.js";
import {registerSelfImprovementRoutes} from "./routes/self-improvement.js";
import {
  registerNotificationRoutes,
  registerTelegramWebhookRoute,
} from "./routes/notifications.js";
import {registerGoalRoutes} from "./routes/goals.js";
import {registerWorkflowRoutes} from "./routes/workflows.js";

const WS_QUEUE_CAP = 256;
const STARTED_AT = Date.now();
const EventHandshakeResponseSchema = z.object({
  status: z.literal("ready"),
  transport: z.literal("socket.io"),
  path: z.literal("/events"),
});

export interface TransportOptions {
  host: RuntimeHost;
  token: string;
  logger: Logger;
  bindHost?: string;
  port?: number;
  tlsCertPath?: string;
  tlsKeyPath?: string;
  apiServices?: {
    repo: Repository;
    buildServices: (realtime: RealtimeService) => {
      conversations: ConversationService;
      runs: SpiritService;
      approvals: ApprovalService;
      auth: AuthService;
      bootstrap: BootstrapService;
      teamStore: TeamStore;
      onboarding: OnboardingService;
      scheduler?: SchedulerService;
      notifications: {
        startPolling(): void;
        stopPolling(): void;
      };
      settings: SettingsService;
      workspaces: WorkspaceService;
      taskSessions: TaskSessionService;
      goals: GoalSystemService;
      spirits: SpiritService;
      activeSpirits: ActiveSpiritRegistry;
      mcpRegistry: McpRegistryService;
      tierCuration: TierCurationService;
      governance: GovernanceService;
      pluginRegistry: PluginRegistryService;
      workflowEngine: WorkflowEngineService;
    };
  };
}

export interface Transport {
  readonly url: string;
  listen(): Promise<void>;
  /** Start scheduler + notification polling. Call only in long-running daemons. */
  startBackgroundServices(): void;
  close(): Promise<void>;
}

export function createTransport(opts: TransportOptions): Transport {
  const {host, token, logger} = opts;
  const bindHost = opts.bindHost ?? DEFAULT_BIND_HOST;
  const port = opts.port ?? DEFAULT_BIND_PORT;
  const useTls = Boolean(opts.tlsCertPath && opts.tlsKeyPath);
  const tlsKeyPath = opts.tlsKeyPath;
  const tlsCertPath = opts.tlsCertPath;

  if (!bindHostIsLoopback(bindHost) && !useTls) {
    throw new Error("non-loopback bind requires TLS");
  }

  const fastify: FastifyInstance = Fastify({
    logger: false,
    forceCloseConnections: true,
    ...(useTls && tlsKeyPath && tlsCertPath
      ? {
          https: {
            key: readFileSync(tlsKeyPath),
            cert: readFileSync(tlsCertPath),
          },
        }
      : {}),
  });

  fastify.setValidatorCompiler(validatorCompiler);
  fastify.setSerializerCompiler(serializerCompiler);
  let notifications: { startPolling(): void; stopPolling(): void } | undefined;

  // Documentation (Public)
  fastify.register(swagger, {
    openapi: {
      info: {
        title: "Ujima Agents API",
        description: "Local control plane for running AI software teams",
        version: "1.0.0",
      },
      tags: [
        {name: "Agents"},
        {name: "Attachments"},
        {name: "Conversations"},
        {name: "Onboarding"},
        {name: "Runs"},
        {name: "Roles"},
        {name: "Schedules"},
        {name: "Settings"},
        {name: "System"},
        {name: "Tasks"},
        {name: "Workspaces"},
      ],
      servers: [
        {url: `${useTls ? "https" : "http"}://${bindHost}:${port}/api`},
      ],
      components: {
        securitySchemes: {
          bearerAuth: {type: "http", scheme: "bearer"},
        },
      },
      security: [{bearerAuth: []}],
    },
    transform: jsonSchemaTransform,
  });

  fastify.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig: {docExpansion: "list", deepLinking: false},
  });

  // Health Check (Public)
  fastify.get(
    "/health",
    {
      schema: {
        description: "Check system health and uptime",
        tags: ["System"],
        response: {200: HealthResponseSchema},
      },
    },
    async () => {
      return {
        status: "ok",
        version: "v1",
        uptimeMs: Date.now() - STARTED_AT,
        pid: process.pid,
      };
    }
  );

  // Socket.IO Handshake
  const io = new SocketIOServer(fastify.server, {
    path: "/events",
    cors: {origin: false},
  });
  let scheduler: SchedulerService | undefined;

  fastify.get(
    "/events",
    {
      schema: {
        description: "Realtime event stream (Socket.IO)",
        tags: ["System"],
        response: {
          200: EventHandshakeResponseSchema,
        },
      },
    },
    async () => {
      return {
        status: "ready",
        transport: "socket.io",
        path: "/events",
      };
    }
  );

  io.use((socket, next) => {
    const authHeader =
      socket.handshake.auth?.token ??
      socket.handshake.headers.authorization ??
      "";
    const bearerMatch = /^Bearer\s+(.+)$/.exec(String(authHeader));
    const raw =
      typeof authHeader === "string" && !bearerMatch
        ? authHeader
        : bearerMatch?.[1];
    if (raw !== token) return next(new Error("ERR_UNAUTHORIZED"));
    next();
  });

  io.on("connection", (socket) => onSocketConnection(socket, host));

  let services:
    | ReturnType<NonNullable<TransportOptions["apiServices"]>["buildServices"]>
    | undefined;
  if (opts.apiServices) {
    const realtime = new RealtimeService(io, opts.apiServices.repo);
    services = opts.apiServices.buildServices(realtime);
    scheduler = services.scheduler;
    notifications = services.notifications;
  }

  // Public APIs (No Auth Required)
  fastify.register(
    async (api) => {
      registerOauthRoutes(api);
      if (opts.apiServices && services) {
        registerTelegramWebhookRoute(api, {
          repo: opts.apiServices.repo,
          resolveApproval: async (orgId, approvalId, status) => {
            await services.approvals.resolveApproval({
              organizationId: orgId,
              approvalId,
              status,
            });
          },
        });
      }
    },
    {prefix: "/api"}
  );

  // Data API (Authenticated)
  fastify.register(
    async (api) => {
      api.addHook("onRequest", async (req, reply) => {
        const auth = req.headers.authorization ?? "";
        const match = /^Bearer\s+(.+)$/.exec(auth);
        if (!match || match[1] !== token) {
          return apiError(
            reply,
            401,
            "missing or invalid bearer token",
            "ERR_UNAUTHORIZED"
          );
        }
      });

      registerAgentRoutes(api, host);
      registerRoleRoutes(api);

      if (opts.apiServices && services) {
        registerWorkspaceRoutes(api, {
          host,
          auth: services.auth,
          workspaces: services.workspaces,
          mcpRegistry: services.mcpRegistry,
          repo: opts.apiServices.repo,
        });

        api.register(multipart, {
          limits: {fileSize: 25 * 1024 * 1024},
        });
        registerAttachmentRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });

        registerConversationRoutes(api, {
          repo: opts.apiServices.repo,
          conversations: services.conversations,
          auth: services.auth,
        });
        registerRunRoutes(api, {
          repo: opts.apiServices.repo,
          runs: services.runs,
          approvals: services.approvals,
          auth: services.auth,
        });
        registerAuthRoutes(api, {auth: services.auth});
        registerOnboardingRoutes(api, {
          auth: services.auth,
          bootstrap: services.bootstrap,
          onboarding: services.onboarding,
          repo: opts.apiServices.repo,
          teamStore: services.teamStore,
        });
        registerSettingsRoutes(api, {
          repo: opts.apiServices.repo,
          settings: services.settings,
          auth: services.auth,
        });
        registerTaskRoutes(api, {
          host,
          repo: opts.apiServices.repo,
        });
        registerTaskSessionRoutes(api, {
          taskSessions: services.taskSessions,
          repo: opts.apiServices.repo,
        });
        registerMcpRoutes(api, {
          auth: services.auth,
          mcpRegistry: services.mcpRegistry,
          tierCuration: services.tierCuration,
          repo: opts.apiServices.repo,
        });
        registerGovernanceRoutes(api, {
          auth: services.auth,
          governance: services.governance,
        });
        registerPluginRoutes(api, {
          auth: services.auth,
          pluginRegistry: services.pluginRegistry,
        });
        registerCultureRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerScheduleRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerHeartbeatRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerSelfImprovementRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerNotificationRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerGoalRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
          goals: services.goals,
          conversations: services.conversations,
        });
        registerChannelMemberModeRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
        });
        registerWorkflowRoutes(api, {
          repo: opts.apiServices.repo,
          auth: services.auth,
          workflowEngine: services.workflowEngine,
        });
      }
    },
    {prefix: "/api"}
  );

  fastify.setErrorHandler((err, req, reply) => {
    // Fastify gives a 4xx status to a request it cannot accept: a failed
    // schema, malformed JSON, a body that is too large.
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return apiError(reply, err.statusCode, requestErrorMessage(err));
    }
    logger.error("transport: unhandled error", {
      url: req.url,
      method: req.method,
      error: err.message,
      stack: err.stack,
    });
    return apiError(reply, 500, err.message, "ERR_INTERNAL");
  });

  let readyUrl = "";

  return {
    get url() {
      return readyUrl;
    },
    async listen() {
      await fastify.ready();
      readyUrl = await fastify.listen({host: bindHost, port});
      logger.info("transport: listening", {url: readyUrl});
    },
    startBackgroundServices() {
      scheduler?.start();
      if (isTelegramPollingEnabled()) {
        notifications?.startPolling();
      }
    },
    async close() {
      scheduler?.stop();
      notifications?.stopPolling();
      io.disconnectSockets(true);
      io.close();
      await fastify.close();
    },
  };
}

function requestErrorMessage(err: Error): string {
  // Not instanceof: the schemas may come from another copy of zod.
  const { issues } = err as Partial<z.ZodError>;
  if (!issues) return err.message;
  return issues
    .map((issue) => [issue.path.join("."), issue.message].filter(Boolean).join(": "))
    .join("; ");
}

function bindHostIsLoopback(bindHost: string): boolean {
  return (
    bindHost === "127.0.0.1" || bindHost === "localhost" || bindHost === "::1"
  );
}

function onSocketConnection(socket: Socket, host: RuntimeHost): void {
  const parsed = EventSubscribeQuerySchema.safeParse(socket.handshake.query);
  if (!parsed.success) {
    socket.emit("error", {
      code: "ERR_BAD_REQUEST",
      message: parsed.error.message,
    });
    socket.disconnect(true);
    return;
  }
  const filter = parsed.data;
  const queue: WsFrame[] = [];
  let flushing = false;

  const send = (frame: WsFrame): void => {
    if (queue.length >= WS_QUEUE_CAP) {
      socket.emit("frame", {
        kind: "overflow",
        dropped: queue.length,
        code: 1008,
      });
      socket.disconnect(true);
      return;
    }
    queue.push(frame);
    if (!flushing) flush();
  };

  const flush = (): void => {
    flushing = true;
    queueMicrotask(() => {
      while (socket.connected) {
        const next = queue.shift();
        if (next === undefined) break;
        socket.emit("frame", next);
      }
      flushing = false;
    });
  };

  const subscription = host.subscribeEvents(
    {
      sessionId: filter.session_id,
      taskId: filter.task_id,
      agentId: filter.agent_id,
      channel: filter.channel,
      eventType: filter.event_type,
      replaySinceMs: filter.since_ms,
    },
    (event: UjimaEvent) => send({kind: "event", event})
  );

  socket.on("disconnect", () => subscription.unsubscribe());
  send({kind: "ready", since_ms: filter.since_ms});
}

export type {FastifyRequest};
