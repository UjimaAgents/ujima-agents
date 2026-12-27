import type { AuthState } from './auth.js';
import type { BootstrapSnapshot } from '@ujima/runtime-core';
import type { ApiRepository } from './repository-reader.js';
import type { SkillInstall } from '@ujima/shared';
import type { TeamStore } from './team-store.js';
import type { TeamSummary } from './team.js';
import type { AuthService } from './auth.js';
import { ConfigSyncService } from './config-sync.js';
import { getDirectMessageThreadId } from '@ujima/shared';
import { canReadThread } from './thread-readers.js';
import {
  listProviderStatuses,
  summarizeTeam,
} from './team.js';

export interface BootstrapResponse {
  serviceReady: true;
  onboardingStatus: 'pending' | 'ready';
  organization: { id: string; name: string } | null;
  organizations: { id: string; name: string }[];
  team: TeamSummary | null;
  providers: { name: string; hasKey: boolean }[];
  members: BootstrapSnapshot['members'];
  channels: BootstrapSnapshot['channels'];
  pendingApprovals: BootstrapSnapshot['pendingApprovals'];
  activeRuns: BootstrapSnapshot['activeRuns'];
  skills: SkillInstall[];
  conversationUnreadCounts: Record<string, number>;
  lastMessages: Record<string, { senderId: string; text: string }>;
  auth: AuthState;
}

export class BootstrapService {
  constructor(
    private readonly repo: ApiRepository,
    private readonly teamStore: TeamStore,
    private readonly auth: AuthService,
    private readonly logTeamLoadFailure: (message: string, context: Record<string, unknown>) => void = () => {
      /* optional; wired by API logger in production */
    },
  ) {}

  getBootstrap(input: { sessionToken?: string | null } = {}): BootstrapResponse {
    const authState = this.auth.getAuthState(input.sessionToken);
    const organizationId = authState.authenticated && authState.user
      ? authState.user.organizationId
      : this.repo.getLatestOrganization()?.id;

    if (organizationId) {
      try {
        new ConfigSyncService(this.repo, this.teamStore).loadFromStoredConfig(organizationId);
      } catch (error) {
        // Invalid stored team config must not take down /api/bootstrap (web UI polls it on load).
        this.logTeamLoadFailure(
          error instanceof Error ? error.message : String(error),
          { organizationId },
        );
      }
    }

    const snapshot = this.repo.getBootstrapSnapshot(organizationId);
    const team = this.teamStore.getTeam(organizationId);
    const member = snapshot.organization ? authState.member : undefined;

    const mayRead = ({ threadId }: { threadId?: string }) =>
      !!member && canReadThread(this.repo, member.organizationId, threadId, member.id);

    const accessibleOrgs = authState.authenticated
      ? this.auth.listAccessibleOrganizations(input.sessionToken)
      : this.repo.listOrganizationsWithSignIn();

    return {
      serviceReady: true,
      onboardingStatus: snapshot.organization ? 'ready' : 'pending',
      organization: snapshot.organization
        ? { id: snapshot.organization.id, name: snapshot.organization.name }
        : null,
      organizations: accessibleOrgs,
      team: team ? summarizeTeam(team) : null,
      providers: team ? listProviderStatuses(team, snapshot.providerCredentials) : [],
      members: snapshot.members,
      channels: snapshot.channels,
      // Both can quote a conversation, so leave out the ones this person may not read.
      pendingApprovals: snapshot.pendingApprovals.filter(mayRead),
      activeRuns: snapshot.activeRuns.filter(mayRead),
      skills: organizationId ? (this.repo.listOrganizationSkillInstalls?.(organizationId) ?? []) : [],
      conversationUnreadCounts: member
        ? this.buildConversationUnreadCounts(snapshot, member.id)
        : {},
      lastMessages: member ? this.buildLastMessages(snapshot, member.id) : {},
      auth: authState,
    };
  }

  private buildLastMessages(snapshot: BootstrapSnapshot, memberId: string): BootstrapResponse['lastMessages'] {
    if (!snapshot.organization) return {};
    const agentByThread = new Map(
      snapshot.members
        .filter((peer) => peer.kind === 'agent' && peer.id !== memberId)
        .map((peer) => [getDirectMessageThreadId(memberId, peer.id), peer.id]),
    );
    const last = this.repo.lastMessageByThread(snapshot.organization.id, [...agentByThread.keys()]);
    return Object.fromEntries(
      [...last].map(([threadId, { senderId, content }]) => [
        agentByThread.get(threadId),
        { senderId, text: content.slice(0, 300) },
      ]),
    );
  }

  private buildConversationUnreadCounts(snapshot: BootstrapSnapshot, memberId: string): Record<string, number> {
    if (!snapshot.organization) return {};
    const organizationId = snapshot.organization.id;
    const keys = new Map<string, string>();
    for (const channel of snapshot.channels) {
      if (channel.kind !== 'self' && channel.kind !== 'dm') keys.set(channel.id, channel.id);
    }
    // The sidebar keys direct messages by peer, while read cursors use thread ids.
    for (const peer of snapshot.members) {
      if (peer.kind === 'agent' && peer.id !== memberId) {
        keys.set(getDirectMessageThreadId(memberId, peer.id), peer.id);
      }
    }
    const unread = this.repo.countUnreadByThread(organizationId, memberId, [...keys.keys()]);
    const counts: Record<string, number> = {};
    for (const [threadId, key] of keys) {
      const count = unread.get(threadId) ?? 0;
      if (count > 0) counts[key] = count;
    }
    return counts;
  }
}
