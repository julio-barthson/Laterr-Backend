import { randomBytes } from 'node:crypto';

import { CalendarAuthError } from './calendar-provider';
import { CalendarService } from './calendar.service';
import { decryptToken } from './token-crypto';

const KEY = randomBytes(32);
const KEY_B64 = KEY.toString('base64');
const USER = '11111111-1111-4111-8111-111111111111';

const ENV: Record<string, unknown> = {
  TOKEN_ENCRYPTION_KEY: KEY_B64,
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_CALENDAR_CALLBACK_URL:
    'http://localhost:8000/api/calendar/google/callback',
  JWT_ACCESS_SECRET: 'access-secret',
  // Used to build the reconnect link in the disconnection warning.
  FRONTEND_URL: 'http://localhost:3000',
};

/**
 * Nth argument of a mock's first call, typed.
 *
 * `mock.calls` is `any[][]`, which trips no-unsafe-member-access on every
 * assertion below. One cast here beats one per expectation.
 */
function argOf<T>(mock: jest.Mock, index = 0): T {
  return (mock.mock.calls[0] as unknown[])[index] as T;
}

const at = (iso: string) => new Date(iso);
const FROM = at('2026-09-01T00:00:00Z');
const TO = at('2026-09-02T00:00:00Z');

function makeService(
  overrides: {
    connections?: unknown[];
    google?: Partial<Record<string, jest.Mock>>;
    env?: Record<string, unknown>;
  } = {},
) {
  const connections = overrides.connections ?? [];

  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];

  const prisma = {
    calendarConnection: {
      findMany: jest.fn().mockResolvedValue(connections),
      findUnique: jest.fn().mockResolvedValue(connections[0] ?? null),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          updates.push({ id: where.id, data });
          return Promise.resolve({ id: where.id });
        },
      ),
      // recordError writes the first failure through updateMany, scoped to
      // `syncError: null`, so the update itself detects the healthy -> broken
      // transition and only that transition emails the host. Captured into the
      // same list as `update`, since both are the same observable write.
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          updates.push({ id: where.id, data });
          return Promise.resolve({ count: 1 });
        },
      ),
      upsert: jest
        .fn()
        .mockResolvedValue({ id: 'conn-1', accountEmail: 'a@b.com' }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const google = {
    fetchBusy: jest.fn().mockResolvedValue([]),
    createEventWithMeet: jest.fn().mockResolvedValue({
      eventId: 'evt-1',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    }),
    updateEventTime: jest.fn().mockResolvedValue(undefined),
    deleteEvent: jest.fn().mockResolvedValue(undefined),
    refresh: jest.fn(),
    exchangeCode: jest.fn(),
    fetchAccountEmail: jest.fn(),
    buildAuthUrl: jest
      .fn()
      .mockReturnValue('https://accounts.google.com/consent'),
    ...overrides.google,
  };

  const env = { ...ENV, ...overrides.env };
  const config = { get: jest.fn((key: string) => env[key]) };

  const jwt = {
    sign: jest.fn().mockReturnValue('signed-state'),
    verify: jest
      .fn()
      .mockReturnValue({ sub: USER, purpose: 'calendar-connect' }),
  };

  // Resolves rather than rejects, matching MailService: a send failure must
  // never surface as an error on the public booking page that triggered it.
  const mail = {
    send: jest.fn().mockResolvedValue(true),
    supportEmail: 'support@example.test',
  };

  const service = new CalendarService(
    prisma as never,
    config as never,
    google as never,
    jwt as never,
    mail as never,
  );

  return { service, prisma, google, jwt, updates, mail };
}

/** A stored connection whose access token is still valid. */
function connection(overrides: Record<string, unknown> = {}) {
  const { service } = makeService();
  const encrypt = (value: string) =>
    // Round-trips through the real crypto so the test exercises it too.
    (service as unknown as { encrypt(v: string): string }).encrypt(value);

  return {
    id: 'conn-1',
    provider: 'google',
    accountEmail: 'host@example.test',
    accessToken: encrypt('live-access-token'),
    refreshToken: encrypt('the-refresh-token'),
    expiresAt: new Date(Date.now() + 3_600_000),
    calendarIds: [],
    // Read back by notifyDisconnected to address the warning. Prisma returns
    // the relation because the select asks for it; the fixture has to as well.
    user: {
      email: 'host@example.test',
      profile: { displayName: 'Ada Lovelace' },
    },
    scopes: [
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/calendar.events',
    ],
    ...overrides,
  };
}

describe('CalendarService — configuration', () => {
  it('is configured when the key and Google credentials are present', () => {
    expect(makeService().service.configured).toBe(true);
  });

  it('is unconfigured without an encryption key', () => {
    const { service } = makeService({
      env: { TOKEN_ENCRYPTION_KEY: undefined },
    });

    expect(service.configured).toBe(false);
  });

  it('refuses to build a consent URL when unconfigured', () => {
    const { service } = makeService({ env: { GOOGLE_CLIENT_ID: undefined } });

    expect(() => service.authorizeUrl(USER)).toThrow(/not configured/i);
  });

  it('returns no busy time at all without a key, rather than throwing', () => {
    // A deployment with no key must still serve booking pages.
    const { service } = makeService({
      env: { TOKEN_ENCRYPTION_KEY: undefined },
    });

    return expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual([]);
  });
});

describe('CalendarService — connecting', () => {
  it('stores tokens encrypted, never in plaintext', async () => {
    const { service, prisma } = makeService({
      google: {
        exchangeCode: jest.fn().mockResolvedValue({
          accessToken: 'plain-access',
          refreshToken: 'plain-refresh',
          expiresAt: new Date(Date.now() + 3_600_000),
        }),
        fetchAccountEmail: jest.fn().mockResolvedValue('host@example.com'),
      },
    });

    await service.completeGoogleConnect('the-code', 'signed-state');

    const { create } = argOf<{
      create: { accessToken: string; refreshToken: string };
    }>(prisma.calendarConnection.upsert);

    expect(create.accessToken).not.toBe('plain-access');
    expect(create.refreshToken).not.toBe('plain-refresh');
    // …and is genuinely recoverable, not merely mangled.
    expect(decryptToken(create.accessToken, KEY)).toBe('plain-access');
    expect(decryptToken(create.refreshToken, KEY)).toBe('plain-refresh');
  });

  it('rejects a state signed for a different purpose', async () => {
    const { service, jwt } = makeService();
    jwt.verify.mockReturnValue({ sub: USER, purpose: 'password-reset' });

    await expect(
      service.completeGoogleConnect('code', 'borrowed-token'),
    ).rejects.toThrow(/expired or was tampered/i);
  });

  it('rejects an unverifiable state', async () => {
    const { service, jwt } = makeService();
    jwt.verify.mockImplementation(() => {
      throw new Error('invalid signature');
    });

    await expect(
      service.completeGoogleConnect('code', 'forged'),
    ).rejects.toThrow(/expired or was tampered/i);
  });
});

describe('CalendarService — busy lookup', () => {
  const busy = [
    { start: at('2026-09-01T10:00:00Z'), end: at('2026-09-01T11:00:00Z') },
  ];

  it('returns the provider’s intervals', async () => {
    const { service } = makeService({
      connections: [connection()],
      google: { fetchBusy: jest.fn().mockResolvedValue(busy) },
    });

    await expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual(busy);
  });

  it('decrypts the access token before calling the provider', async () => {
    const fetchBusy = jest.fn().mockResolvedValue([]);
    const { service } = makeService({
      connections: [connection()],
      google: { fetchBusy },
    });

    await service.busyForHost(USER, FROM, TO);

    expect(argOf<{ accessToken: string }>(fetchBusy).accessToken).toBe(
      'live-access-token',
    );
  });

  it('merges overlapping intervals across two connections', async () => {
    const { service } = makeService({
      connections: [connection(), connection({ id: 'conn-2' })],
      google: {
        fetchBusy: jest
          .fn()
          .mockResolvedValueOnce([
            {
              start: at('2026-09-01T09:00:00Z'),
              end: at('2026-09-01T10:00:00Z'),
            },
          ])
          .mockResolvedValueOnce([
            {
              start: at('2026-09-01T09:30:00Z'),
              end: at('2026-09-01T11:00:00Z'),
            },
          ]),
      },
    });

    await expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual([
      { start: at('2026-09-01T09:00:00Z'), end: at('2026-09-01T11:00:00Z') },
    ]);
  });

  it('caches, so paging through months does not re-hit the provider', async () => {
    const fetchBusy = jest.fn().mockResolvedValue(busy);
    const { service } = makeService({
      connections: [connection()],
      google: { fetchBusy },
    });

    await service.busyForHost(USER, FROM, TO);
    await service.busyForHost(USER, FROM, TO);

    expect(fetchBusy).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a cached window for a different range', async () => {
    const fetchBusy = jest.fn().mockResolvedValue(busy);
    const { service } = makeService({
      connections: [connection()],
      google: { fetchBusy },
    });

    await service.busyForHost(USER, FROM, TO);
    await service.busyForHost(USER, TO, at('2026-09-03T00:00:00Z'));

    expect(fetchBusy).toHaveBeenCalledTimes(2);
  });
});

describe('CalendarService — token refresh', () => {
  it('refreshes an expired access token and stores the new one encrypted', async () => {
    const refresh = jest.fn().mockResolvedValue({
      accessToken: 'fresh-access',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const fetchBusy = jest.fn().mockResolvedValue([]);

    const { service, updates } = makeService({
      connections: [connection({ expiresAt: new Date(Date.now() - 60_000) })],
      google: { refresh, fetchBusy },
    });

    await service.busyForHost(USER, FROM, TO);

    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'the-refresh-token' }),
    );
    expect(argOf<{ accessToken: string }>(fetchBusy).accessToken).toBe(
      'fresh-access',
    );

    const stored = updates.find((u) => 'accessToken' in u.data);
    expect(decryptToken(stored!.data.accessToken as string, KEY)).toBe(
      'fresh-access',
    );
  });

  it('keeps the existing refresh token when Google omits a new one', async () => {
    // Google usually returns no refresh_token on renewal; nulling it would
    // break the connection permanently.
    const { service, updates } = makeService({
      connections: [connection({ expiresAt: new Date(Date.now() - 60_000) })],
      google: {
        refresh: jest.fn().mockResolvedValue({
          accessToken: 'fresh-access',
          expiresAt: new Date(Date.now() + 3_600_000),
        }),
      },
    });

    await service.busyForHost(USER, FROM, TO);

    const stored = updates.find((u) => 'accessToken' in u.data);
    expect(stored!.data).not.toHaveProperty('refreshToken');
  });

  it('reports a connection with no refresh token instead of hanging on it', async () => {
    const { service, updates } = makeService({
      connections: [
        connection({
          expiresAt: new Date(Date.now() - 60_000),
          refreshToken: null,
        }),
      ],
    });

    await expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual([]);
    expect(updates.some((u) => u.data.syncError)).toBe(true);
  });
});

describe('CalendarService — failure handling', () => {
  it('fails open when the provider errors, so the booking page still works', async () => {
    const { service } = makeService({
      connections: [connection()],
      google: {
        fetchBusy: jest.fn().mockRejectedValue(new Error('network down')),
      },
    });

    await expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual([]);
  });

  it('records the failure so the host can see the connection is broken', async () => {
    const { service, updates } = makeService({
      connections: [connection()],
      google: {
        fetchBusy: jest
          .fn()
          .mockRejectedValue(new CalendarAuthError('credential revoked')),
      },
    });

    await service.busyForHost(USER, FROM, TO);

    expect(updates.some((u) => u.data.syncError === 'credential revoked')).toBe(
      true,
    );
  });

  it('warns the host the first time a connection breaks', async () => {
    // Busy lookups fail open, so a revoked token silently stops protecting the
    // host and their booking page starts offering times they are not free.
    // This email is the only signal they get.
    const { service, mail } = makeService({
      connections: [connection()],
      google: {
        fetchBusy: jest
          .fn()
          .mockRejectedValue(new CalendarAuthError('credential revoked')),
      },
    });

    await service.busyForHost(USER, FROM, TO);

    expect(mail.send).toHaveBeenCalledTimes(1);

    const sent = (mail.send.mock.calls as unknown[][])[0][0] as {
      campaign: string;
    };
    expect(sent.campaign).toBe('calendar-disconnected');
  });

  it('does not warn again while the connection stays broken', async () => {
    // busyForHost runs on every view of a public booking page. Without the
    // transition guard, one broken connection would email the host once per
    // visitor for as long as it stayed broken.
    const { service, prisma, mail } = makeService({
      connections: [connection()],
      google: {
        fetchBusy: jest
          .fn()
          .mockRejectedValue(new CalendarAuthError('credential revoked')),
      },
    });

    // Already flagged: the guarded update matches nothing.
    prisma.calendarConnection.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 }) as never;

    await service.busyForHost(USER, FROM, TO);
    await service.busyForHost(USER, FROM, TO);

    expect(mail.send).not.toHaveBeenCalled();
  });

  it('still returns busy time from a healthy connection when another fails', async () => {
    const good = [
      { start: at('2026-09-01T09:00:00Z'), end: at('2026-09-01T10:00:00Z') },
    ];

    const { service } = makeService({
      connections: [connection(), connection({ id: 'conn-2' })],
      google: {
        fetchBusy: jest
          .fn()
          .mockRejectedValueOnce(new Error('one calendar is down'))
          .mockResolvedValueOnce(good),
      },
    });

    await expect(service.busyForHost(USER, FROM, TO)).resolves.toEqual(good);
  });
});

describe('CalendarService — Meet links', () => {
  const meetInput = {
    hostId: USER,
    bookingId: 'bk-1',
    summary: 'Intro call with Zara',
    startsAt: at('2026-09-01T10:00:00Z'),
    endsAt: at('2026-09-01T10:30:00Z'),
    attendeeEmails: ['zara@example.com'],
    timezone: 'Africa/Lagos',
  };

  it('creates a conference and returns the link', async () => {
    const { service } = makeService({ connections: [connection()] });

    await expect(service.createMeetLink(meetInput)).resolves.toEqual({
      connectionId: 'conn-1',
      eventId: 'evt-1',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    });
  });

  it('keys the request id on the booking, so a retry cannot mint two', async () => {
    const createEventWithMeet = jest
      .fn()
      .mockResolvedValue({ eventId: 'evt-1', meetingUrl: 'u' });

    const { service } = makeService({
      connections: [connection()],
      google: { createEventWithMeet },
    });

    await service.createMeetLink(meetInput);

    expect(argOf<string>(createEventWithMeet, 2)).toBe('laterr-bk-1');
  });

  it('returns null when the host has no calendar connected', async () => {
    const { service } = makeService({ connections: [] });

    await expect(service.createMeetLink(meetInput)).resolves.toBeNull();
  });

  it('returns null for a connection granted only the read scope', async () => {
    // Connections made before Meet links existed. Writing would 403, so this is
    // detected up front and surfaces in settings as "reconnect".
    const { service } = makeService({
      connections: [
        connection({
          scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
        }),
      ],
    });

    await expect(service.createMeetLink(meetInput)).resolves.toBeNull();
  });

  it('returns null rather than throwing when Google refuses', async () => {
    // The booking is already committed — it must survive a failed conference.
    const { service, updates } = makeService({
      connections: [connection()],
      google: {
        createEventWithMeet: jest
          .fn()
          .mockRejectedValue(new CalendarAuthError('insufficient scope')),
      },
    });

    await expect(service.createMeetLink(meetInput)).resolves.toBeNull();
    expect(updates.some((u) => u.data.syncError === 'insufficient scope')).toBe(
      true,
    );
  });

  it('handles an event created without a conference', async () => {
    const { service } = makeService({
      connections: [connection()],
      google: {
        createEventWithMeet: jest
          .fn()
          .mockResolvedValue({ eventId: 'evt-1', meetingUrl: null }),
      },
    });

    await expect(service.createMeetLink(meetInput)).resolves.toMatchObject({
      meetingUrl: null,
    });
  });

  it('patches the event on reschedule rather than recreating it', async () => {
    // Patching is what keeps the Meet link stable across a reschedule.
    const updateEventTime = jest.fn().mockResolvedValue(undefined);
    const { service } = makeService({
      connections: [connection()],
      google: { updateEventTime },
    });

    await service.moveMeetEvent({
      connectionId: 'conn-1',
      eventId: 'evt-1',
      startsAt: at('2026-09-02T10:00:00Z'),
      endsAt: at('2026-09-02T10:30:00Z'),
      timezone: 'UTC',
    });

    expect(updateEventTime).toHaveBeenCalledWith(
      'live-access-token',
      'evt-1',
      at('2026-09-02T10:00:00Z'),
      at('2026-09-02T10:30:00Z'),
      'UTC',
    );
  });

  it('deletes the event on cancellation', async () => {
    const deleteEvent = jest.fn().mockResolvedValue(undefined);
    const { service } = makeService({
      connections: [connection()],
      google: { deleteEvent },
    });

    await service.removeMeetEvent('conn-1', 'evt-1');

    expect(deleteEvent).toHaveBeenCalledWith('live-access-token', 'evt-1');
  });

  it('swallows a failed delete, so cancelling still succeeds', async () => {
    const { service } = makeService({
      connections: [connection()],
      google: {
        deleteEvent: jest.fn().mockRejectedValue(new Error('Google is down')),
      },
    });

    await expect(
      service.removeMeetEvent('conn-1', 'evt-1'),
    ).resolves.toBeUndefined();
  });

  it('does nothing when the connection was removed after the booking', async () => {
    const { service, google } = makeService({ connections: [] });

    await expect(
      service.removeMeetEvent('gone', 'evt-1'),
    ).resolves.toBeUndefined();
    expect(google.deleteEvent).not.toHaveBeenCalled();
  });
});
