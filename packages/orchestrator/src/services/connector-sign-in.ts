import { randomBytes } from 'node:crypto';
import {
  SIGN_IN_NEEDED,
  SignInError,
  beginSignIn,
  finishSignIn,
  isLoopbackHost,
  refreshSignIn,
  type ConnectorAuth,
  type ConnectorSignIn,
  type PendingSignIn,
} from '@ujima/mcp-client';
import { connectorSignInKeyRef } from '@ujima/runtime-core';
import type { McpServer, McpServerPublic } from '@ujima/shared';
import { errorMessage } from '../utils/error-message.js';
import type { ApiRepository } from './repository-reader.js';

/** The web app serves this path: apps/web/src/app/api/connectors/callback/route.ts. */
const CALLBACK_PATH = '/api/connectors/callback';
const PENDING_TTL_MS = 10 * 60_000;
/** Renews a little early, so that a token does not run out on its way to the connector. */
const EXPIRY_MARGIN_MS = 30_000;

type StoredSignIn = ConnectorSignIn & { signedInAt: string };

function readSignIn(repo: ApiRepository, server: McpServer): StoredSignIn | null {
  const raw = repo.readSecret(connectorSignInKeyRef(server.id));
  if (!raw) return null;
  try {
    const signIn = JSON.parse(raw) as StoredSignIn;
    // The tokens were given for one address and must not go to another.
    return signIn.connectorUrl === server.url ? signIn : null;
  } catch {
    return null;
  }
}

export function deleteSignIn(repo: ApiRepository, serverId: string): void {
  repo.deleteSecret(connectorSignInKeyRef(serverId));
}

/** Own headers, such as an access token the owner pasted, take the place of a sign-in. */
function canSignIn(server: McpServer): server is McpServer & { url: string } {
  return server.transport !== 'stdio' && !!server.url && !server.headersKeyRef;
}

export function signInStatus(repo: ApiRepository, server: McpServer): McpServerPublic['signIn'] {
  if (!canSignIn(server)) return undefined;
  if (server.lastTestError?.startsWith(SIGN_IN_NEEDED)) return 'needed';
  return readSignIn(repo, server) ? 'signed_in' : undefined;
}

function markSignInNeeded(repo: ApiRepository, server: McpServer, reason = ''): void {
  const current = repo.getMcpServer(server.organizationId, server.id);
  const lastTestError = `${SIGN_IN_NEEDED}${reason && ` ${reason}`}`;
  if (current && current.lastTestError !== lastTestError) repo.saveMcpServer({ ...current, lastTestError });
}

/** What a connection to this server needs to stay signed in. */
export function connectorAuth(repo: ApiRepository, server: McpServer): ConnectorAuth | undefined {
  if (!canSignIn(server)) return undefined;
  return {
    id: readSignIn(repo, server)?.signedInAt,
    async token() {
      const signIn = readSignIn(repo, server);
      if (!signIn?.expiresAt || signIn.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return signIn?.accessToken;
      return (await renew(repo, server, signIn)) ?? signIn.accessToken;
    },
    async renew(refused) {
      const signIn = readSignIn(repo, server);
      if (!signIn) {
        markSignInNeeded(repo, server);
        return undefined;
      }
      // Another request may have renewed it already.
      return signIn.accessToken === refused ? renew(repo, server, signIn) : signIn.accessToken;
    },
  };
}

const renewals = new Map<string, Promise<string | undefined>>();

/** One at a time per connector: a provider may end the sign-in when a refresh token is used twice. */
function renew(repo: ApiRepository, server: McpServer, signIn: StoredSignIn): Promise<string | undefined> {
  const running = renewals.get(server.id);
  if (running) return running;
  const renewal = refreshSignIn(signIn)
    .then((renewed) => {
      // The owner may have signed out, or in again, in the meantime. That stands.
      const current = readSignIn(repo, server);
      if (current?.signedInAt !== signIn.signedInAt) return current?.accessToken;
      if (!renewed) {
        deleteSignIn(repo, server.id);
        markSignInNeeded(repo, server);
        return undefined;
      }
      repo.writeSecret(JSON.stringify({ ...renewed, signedInAt: signIn.signedInAt }), connectorSignInKeyRef(server.id));
      return renewed.accessToken;
    })
    .catch((error: unknown) => {
      // Keeps the sign-in: the provider may only be down for a moment.
      console.warn(`[connector-sign-in] could not renew the sign-in of "${server.id}": ${errorMessage(error)}`);
      return undefined;
    })
    .finally(() => renewals.delete(server.id));
  renewals.set(server.id, renewal);
  return renewal;
}

interface SignInOwner {
  organizationId: string;
  memberId: string;
}

/** The part of a sign-in that the owner takes in the browser. */
export class ConnectorSignIns {
  /** By `state`. In memory: a restart only means that the owner starts again. */
  private readonly pending = new Map<
    string,
    SignInOwner & { serverId: string; expiresAt: number; request: PendingSignIn }
  >();

  constructor(
    private readonly repo: ApiRepository,
    private readonly test: (organizationId: string, serverId: string) => Promise<unknown>,
  ) {}

  /** Returns the provider's page. `origin` is where the owner has the dashboard open. */
  async start(input: SignInOwner & { serverId: string; origin: string }): Promise<{ authorizationUrl: string }> {
    const server = this.requireServer(input.organizationId, input.serverId);
    if (!canSignIn(server)) {
      throw new SignInError('Only a remote connector without its own headers can use sign-in.');
    }
    const { protocol, hostname, origin } = new URL(input.origin);
    if (!/^https?:$/.test(protocol) || !isLoopbackHost(hostname)) {
      throw new SignInError('Open the dashboard on this computer, at http://localhost, to sign in to a connector.');
    }

    const state = randomBytes(32).toString('base64url');
    const { authorizationUrl, pending } = await beginSignIn({
      connectorUrl: server.url,
      redirectUrl: `${origin}${CALLBACK_PATH}`,
      state,
    });
    for (const [key, { expiresAt }] of this.pending) {
      if (expiresAt < Date.now()) this.pending.delete(key);
    }
    this.pending.set(state, {
      organizationId: input.organizationId,
      memberId: input.memberId,
      serverId: server.id,
      expiresAt: Date.now() + PENDING_TTL_MS,
      request: pending,
    });
    return { authorizationUrl };
  }

  /** Takes what the provider sent back to the callback address. */
  async finish(
    input: SignInOwner & { state: string; code?: string; error?: string; iss?: string },
  ): Promise<void> {
    const pending = this.pending.get(input.state);
    // Single use, whatever comes of it.
    this.pending.delete(input.state);
    if (
      !pending ||
      pending.expiresAt < Date.now() ||
      pending.organizationId !== input.organizationId ||
      pending.memberId !== input.memberId
    ) {
      throw new SignInError('This sign-in is not known here, or took too long. Start it again.');
    }
    const { organizationId, serverId, request } = pending;

    let signIn: ConnectorSignIn;
    try {
      if (input.error || !input.code) throw new SignInError('The provider did not grant access.');
      signIn = await finishSignIn(request, { code: input.code, issuer: input.iss });
    } catch (error) {
      const server = this.repo.getMcpServer(organizationId, serverId);
      if (server) markSignInNeeded(this.repo, server, errorMessage(error));
      throw error;
    }

    const server = this.requireServer(organizationId, serverId);
    if (!canSignIn(server) || server.url !== signIn.connectorUrl) {
      throw new SignInError('The connector changed during the sign-in. Start it again.');
    }
    const signedInAt = new Date().toISOString();
    this.repo.writeSecret(JSON.stringify({ ...signIn, signedInAt }), connectorSignInKeyRef(serverId));
    // Loads the tools, and clears the note that sign-in is needed.
    await this.test(organizationId, serverId);
  }

  signOut(organizationId: string, serverId: string): void {
    const server = this.requireServer(organizationId, serverId);
    if (!readSignIn(this.repo, server)) return;
    deleteSignIn(this.repo, serverId);
    markSignInNeeded(this.repo, server);
  }

  private requireServer(organizationId: string, serverId: string): McpServer {
    const server = this.repo.getMcpServer(organizationId, serverId);
    if (!server) throw new Error(`MCP server not found: ${serverId}`);
    return server;
  }
}
