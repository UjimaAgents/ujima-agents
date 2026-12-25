// Sign-in for remote connectors: OAuth 2.1 with PKCE, on top of the MCP SDK.
//
// The transport does not get the SDK's own `authProvider`. With that, a failed
// refresh starts a whole new sign-in in the middle of a run, and requests that
// run side by side each spend the same refresh token, which providers that
// rotate it treat as theft. The caller owns the tokens instead (`ConnectorAuth`).

import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  InvalidClientError,
  InvalidGrantError,
  OAuthError,
  UnauthorizedClientError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationFull,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { checkResourceAllowed } from '@modelcontextprotocol/sdk/shared/auth-utils.js';

const PROVIDER_TIMEOUT_MS = 15_000;

/** What a run, a Test and the settings page say about a connector that answers 401. */
export const SIGN_IN_NEEDED =
  'This connector needs sign-in. The owner can sign in under Settings > MCPs > Servers.';

/** Safe to show: never holds an answer from the provider, which could contain a token. */
export class SignInError extends Error {}

/** Everything a token request needs, fixed when the sign-in starts, so that tokens only ever go where it began. */
interface SignInProvider {
  connectorUrl: string;
  authorizationServerUrl: string;
  metadata: AuthorizationServerMetadata;
  client: OAuthClientInformationFull;
  resource?: string;
}

export interface PendingSignIn extends SignInProvider {
  redirectUrl: string;
  codeVerifier: string;
}

export interface ConnectorSignIn extends SignInProvider {
  accessToken: string;
  refreshToken?: string;
  /** Milliseconds since the epoch. Absent when the provider does not say. */
  expiresAt?: number;
}

/** Gives a connection its access token. The connection never sees the refresh token. */
export interface ConnectorAuth {
  /** Differs for every sign-in, so that a connection is not reused for another account. */
  id: string | undefined;
  token(): Promise<string | undefined>;
  /** The connector refused this token, or asked for one. Undefined when only a new sign-in helps. */
  renew(refused: string | undefined): Promise<string | undefined>;
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** Finds the connector's provider, registers Ujima there, and returns the page the owner must open. */
export async function beginSignIn(input: {
  connectorUrl: string;
  redirectUrl: string;
  state: string;
}): Promise<{ authorizationUrl: string; pending: PendingSignIn }> {
  const { connectorUrl, redirectUrl, state } = input;
  const fetchFn = providerFetch(connectorUrl);
  return asSignInError(async () => {
    const { authorizationServerUrl, authorizationServerMetadata: metadata, resourceMetadata } =
      await discoverOAuthServerInfo(connectorUrl, { fetchFn });
    if (!metadata) throw new SignInError('This connector does not offer sign-in.');
    if (!metadata.registration_endpoint) {
      throw new SignInError('The provider does not let apps register themselves. Use an access token in the headers instead.');
    }
    if (!metadata.code_challenge_methods_supported?.includes('S256')) {
      throw new SignInError('The provider does not support PKCE, which keeps a sign-in from being stolen.');
    }
    const resource = resourceMetadata?.resource;
    if (resource && !checkResourceAllowed({ requestedResource: connectorUrl, configuredResource: resource })) {
      throw new SignInError('The connector describes a sign-in for another address.');
    }
    assertProviderUrl(metadata.authorization_endpoint, connectorUrl);

    const scope = resourceMetadata?.scopes_supported?.join(' ') || undefined;
    const client = await registerClient(authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: 'Ujima',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      scope,
      fetchFn,
    });
    const { authorizationUrl, codeVerifier } = await startAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation: client,
      redirectUrl,
      scope,
      state,
      resource: resource ? new URL(resource) : undefined,
    });
    return {
      authorizationUrl: authorizationUrl.href,
      pending: { connectorUrl, authorizationServerUrl, metadata, client, resource, redirectUrl, codeVerifier },
    };
  });
}

/** Trades the code from the callback for tokens. `issuer` is the callback's `iss`, when it has one. */
export async function finishSignIn(
  { redirectUrl, codeVerifier, ...provider }: PendingSignIn,
  callback: { code: string; issuer?: string },
): Promise<ConnectorSignIn> {
  // A code from another provider must not reach this one (RFC 9207).
  if (callback.issuer !== undefined && callback.issuer !== provider.metadata.issuer) {
    throw new SignInError('The answer came from another provider than the one we asked.');
  }
  return asSignInError(async () =>
    withTokens(
      provider,
      await exchangeAuthorization(provider.authorizationServerUrl, {
        ...tokenRequest(provider),
        authorizationCode: callback.code,
        codeVerifier,
        redirectUri: redirectUrl,
      }),
    ),
  );
}

/** Null when the provider no longer accepts this sign-in. Throws when it could not be asked. */
export async function refreshSignIn(signIn: ConnectorSignIn): Promise<ConnectorSignIn | null> {
  const { refreshToken } = signIn;
  if (!refreshToken) return null;
  return asSignInError(async () => {
    try {
      const tokens = await refreshAuthorization(signIn.authorizationServerUrl, { ...tokenRequest(signIn), refreshToken });
      return withTokens(signIn, tokens);
    } catch (error) {
      if (
        error instanceof InvalidGrantError ||
        error instanceof InvalidClientError ||
        error instanceof UnauthorizedClientError
      ) {
        return null;
      }
      throw error;
    }
  });
}

/** Sends the access token with every request to the connector, and once more with a new one after a 401. */
export function signedInFetch(connectorUrl: string, auth: ConnectorAuth) {
  const { origin } = new URL(connectorUrl);
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    if (new URL(input).origin !== origin) return fetch(input, init);
    const send = (token: string | undefined) => {
      const headers = new Headers(init?.headers);
      if (token) headers.set('authorization', `Bearer ${token}`);
      return fetch(input, { ...init, headers });
    };
    const token = await auth.token();
    const response = await send(token);
    if (response.status !== 401) return response;
    const renewed = await auth.renew(token);
    if (!renewed) return response;
    await response.body?.cancel();
    return send(renewed);
  };
}

function withTokens(provider: SignInProvider, tokens: OAuthTokens): ConnectorSignIn {
  return {
    ...provider,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000,
  };
}

function tokenRequest({ connectorUrl, metadata, client, resource }: SignInProvider) {
  return {
    metadata,
    clientInformation: client,
    resource: resource ? new URL(resource) : undefined,
    fetchFn: providerFetch(connectorUrl),
  };
}

/** Discovery lets a connector name any address. Only a connector on this machine may name one on this machine. */
function assertProviderUrl(address: string | URL, connectorUrl: string): void {
  const { protocol, hostname, origin } = new URL(address);
  const allowed = isLoopbackHost(hostname)
    ? isLoopbackHost(new URL(connectorUrl).hostname)
    : protocol === 'https:';
  if (!allowed) throw new SignInError(`Sign-in through ${origin} is not safe, so it was not started.`);
}

function providerFetch(connectorUrl: string) {
  return async (address: string | URL, init?: RequestInit): Promise<Response> => {
    assertProviderUrl(address, connectorUrl);
    // A redirect would leave the address that was just checked.
    return fetch(address, { ...init, redirect: 'error', signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  };
}

/** The SDK quotes a malformed answer in its errors, and that may hold a token. */
async function asSignInError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SignInError) throw error;
    throw new SignInError(
      error instanceof OAuthError
        ? `The provider refused the sign-in (${error.errorCode}).`
        : 'The provider did not answer as expected. Try again later.',
    );
  }
}
