import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NotificationService,
  isTelegramPollingEnabled,
} from './notification.js';

describe('telegram callback delivery', () => {
  const prevPollingEnv = process.env.UJIMA_TELEGRAM_POLLING;

  afterEach(() => {
    if (prevPollingEnv === undefined) delete process.env.UJIMA_TELEGRAM_POLLING;
    else process.env.UJIMA_TELEGRAM_POLLING = prevPollingEnv;
  });

  function enablePollingForTest(): void {
    process.env.UJIMA_TELEGRAM_POLLING = '1';
  }

  it('isTelegramPollingEnabled respects explicit opt-in/out', () => {
    enablePollingForTest();
    expect(isTelegramPollingEnabled()).toBe(true);
    process.env.UJIMA_TELEGRAM_POLLING = '0';
    expect(isTelegramPollingEnabled()).toBe(false);
  });

  it('startPolling does not install an interval when polling is disabled', () => {
    process.env.UJIMA_TELEGRAM_POLLING = '0';
    const setIntervalSpy = vi.spyOn(global, 'setInterval');
    const svc = new NotificationService({
      listOrganizations: () => [{ id: 'org-1' }],
      listNotificationChannels: () => [{
        id: 'ch-1',
        organizationId: 'org-1',
        provider: 'telegram',
        configJson: JSON.stringify({ botToken: 'token', chatId: '1' }),
        enabled: true,
        notifyMessages: true,
        notifyApprovals: true,
      }],
    } as never);
    svc.logErrors = false;
    svc.setApprovalResolver(async () => undefined);
    svc.startPolling();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    svc.stopPolling();
    setIntervalSpy.mockRestore();
  });
});

it('asks on the phone in a full sentence before an important press, with what the window shows', async () => {
  const fetch = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch', fetch);
  const channel = { id: 'c', provider: 'telegram', configJson: JSON.stringify({ botToken: 't', chatId: '1' }), enabled: true, notifyApprovals: true };
  const service = new NotificationService({ listNotificationChannels: () => [channel] } as never);
  service.logErrors = false;
  await service.notifyApproval({
    organizationId: 'o', requesterName: 'Kofi', resourceType: 'app', action: 'execute', resourcePath: 'Parcel Desk', approvalId: 'a',
    computer: { kind: 'press', memberId: 'kofi', bundleId: 'x', name: 'Parcel Desk', label: 'Buy label', shows: ['Total €6.40'] },
  });
  vi.unstubAllGlobals();
  expect(JSON.stringify(fetch.mock.calls)).toMatch(/Kofi asks: Can I press “Buy label” in Parcel Desk\?.*Total €6\.40/);
});
