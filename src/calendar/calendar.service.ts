import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { mutateOwned } from '../common/ownership';
import { CalendarProvider } from '../generated/prisma/enums';
import { MailService } from '../mail/mail.service';
import { calendarDisconnectedEmail } from '../mail/templates/calendar';
import { PrismaService } from '../prisma/prisma.service';
import type { EnvironmentVariables } from '../config/env.validation';
import {
  CalendarAuthError,
  mergeBusy,
  type BusyInterval,
} from './calendar-provider';
import {
  CALENDAR_WRITE_SCOPE,
  GoogleCalendarProvider,
} from './google-calendar.provider';
import { decryptToken, encryptToken, parseEncryptionKey } from './token-crypto';

/**
 * How long a busy lookup is reused.
 *
 * The public slots endpoint is unauthenticated and hit on every month the
 * visitor pages through, so without this a popular booking page would call
 * Google once per keystroke's worth of navigation and hit the quota. A minute
 * is short enough that a host who blocks out time sees it take effect while
 * they are still looking at the page.
 */
const BUSY_CACHE_TTL_MS = 60_000;

/** OAuth `state` lifetime. Long enough to consent, short enough to be useless later. */
const STATE_TTL_SECONDS = 600;

interface CachedBusy {
  expiresAt: number;
  intervals: BusyInterval[];
}

@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);
  private readonly cache = new Map<string, CachedBusy>();
  private readonly encryptionKey: Buffer | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly google: GoogleCalendarProvider,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
  ) {
    const raw = this.config.get('TOKEN_ENCRYPTION_KEY', { infer: true });

    if (!raw) {
      this.encryptionKey = null;
      this.logger.warn(
        'TOKEN_ENCRYPTION_KEY is not set — calendar connections are disabled.',
      );
      return;
    }

    // Deliberately thrown at construction: a malformed key must stop the app
    // rather than surface later as an unreadable token on a live connection.
    this.encryptionKey = parseEncryptionKey(raw);
  }

  /** True when a host can actually connect a calendar on this deployment. */
  get configured(): boolean {
    return Boolean(
      this.encryptionKey &&
      this.config.get('GOOGLE_CLIENT_ID', { infer: true }) &&
      this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }) &&
      this.config.get('GOOGLE_CALENDAR_CALLBACK_URL', { infer: true }),
    );
  }

  // ---------------------------------------------------------------------------
  // Connection lifecycle
  // ---------------------------------------------------------------------------

  /** Connections for the settings page. Never exposes token material. */
  async listConnections(actorId: string) {
    const rows = await this.prisma.calendarConnection.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        provider: true,
        accountEmail: true,
        lastSyncedAt: true,
        syncError: true,
        scopes: true,
        createdAt: true,
      },
    });

    // `canCreateMeetLinks` rather than raw scopes: the settings card needs to
    // prompt a reconnect for connections made before Meet links existed, and
    // that is a product question, not a list of Google URLs for the UI to parse.
    return rows.map(({ scopes, ...row }) => ({
      ...row,
      canCreateMeetLinks:
        Array.isArray(scopes) &&
        (scopes as string[]).includes(CALENDAR_WRITE_SCOPE),
    }));
  }

  /**
   * The Google consent URL for this host.
   *
   * The acting user is carried in a signed, short-lived `state` rather than
   * relying on a cookie surviving the round trip through Google. A forged state
   * cannot be minted without the signing secret, which is what stops someone
   * attaching their own calendar to another account.
   */
  authorizeUrl(actorId: string): string {
    this.assertConfigured();

    const state = this.jwt.sign(
      { sub: actorId, purpose: 'calendar-connect' },
      { secret: this.stateSecret, expiresIn: STATE_TTL_SECONDS },
    );

    return this.google.buildAuthUrl({
      clientId: this.config.get('GOOGLE_CLIENT_ID', { infer: true }),
      redirectUri: this.callbackUrl,
      state,
    });
  }

  /** Complete the consent round trip and store the connection. */
  async completeGoogleConnect(code: string, state: string) {
    this.assertConfigured();

    let actorId: string;

    try {
      const payload = this.jwt.verify<{ sub: string; purpose?: string }>(
        state,
        { secret: this.stateSecret },
      );

      if (payload.purpose !== 'calendar-connect') {
        throw new Error('wrong purpose');
      }

      actorId = payload.sub;
    } catch {
      throw new BadRequestException(
        'That connection link expired or was tampered with. Try connecting again.',
      );
    }

    const tokens = await this.google.exchangeCode({
      code,
      clientId: this.config.get('GOOGLE_CLIENT_ID', { infer: true }),
      clientSecret: this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
      redirectUri: this.callbackUrl,
    });

    const accountEmail = await this.google.fetchAccountEmail(
      tokens.accessToken,
    );

    const encrypted = {
      accessToken: this.encrypt(tokens.accessToken),
      refreshToken: tokens.refreshToken
        ? this.encrypt(tokens.refreshToken)
        : null,
      // Recorded because Google can grant less than was asked for, and a
      // connection made before Meet links existed holds only the read scope.
      scopes: tokens.scopes,
    };

    // Reconnecting the same account refreshes the credential in place, so a
    // host who reconnects does not end up reading the same calendar twice.
    const connection = await this.prisma.calendarConnection.upsert({
      where: {
        userId_provider_accountEmail: {
          userId: actorId,
          provider: CalendarProvider.google,
          accountEmail,
        },
      },
      create: {
        userId: actorId,
        provider: CalendarProvider.google,
        accountEmail,
        ...encrypted,
        expiresAt: tokens.expiresAt,
      },
      update: {
        ...encrypted,
        expiresAt: tokens.expiresAt,
        syncError: null,
      },
      select: { id: true, accountEmail: true },
    });

    this.invalidate(connection.id);

    return connection;
  }

  async disconnect(actorId: string, id: string): Promise<void> {
    await mutateOwned(
      () =>
        this.prisma.calendarConnection.deleteMany({
          where: { id, userId: actorId },
        }),
      'Calendar connection',
    );

    this.invalidate(id);
  }

  // ---------------------------------------------------------------------------
  // Busy lookup
  // ---------------------------------------------------------------------------

  /**
   * External busy intervals for a host over a window.
   *
   * Fails open: if Google is unreachable or a token was revoked, this returns
   * what it has rather than throwing, so a transient outage cannot blank out a
   * public booking page. The cost is that a broken connection stops protecting
   * the host silently, which is why the failure is written to `syncError` and
   * shown in settings. If you would rather lose bookings than risk a
   * double-booking, this is the one place to change.
   */
  async busyForHost(
    hostId: string,
    from: Date,
    to: Date,
  ): Promise<BusyInterval[]> {
    if (!this.encryptionKey) return [];

    const connections = await this.prisma.calendarConnection.findMany({
      where: { userId: hostId },
    });

    if (connections.length === 0) return [];

    const collected: BusyInterval[] = [];

    for (const connection of connections) {
      try {
        collected.push(...(await this.busyForConnection(connection, from, to)));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        this.logger.warn(
          `Busy lookup failed for connection ${connection.id}: ${message}`,
        );

        await this.recordError(connection.id, message);
      }
    }

    return mergeBusy(collected);
  }

  private async busyForConnection(
    connection: {
      id: string;
      provider: CalendarProvider;
      accessToken: string;
      refreshToken: string | null;
      expiresAt: Date;
      calendarIds: unknown;
    },
    from: Date,
    to: Date,
  ): Promise<BusyInterval[]> {
    const key = this.cacheKey(connection.id, from, to);
    const hit = this.cache.get(key);

    if (hit && hit.expiresAt > Date.now()) {
      return hit.intervals;
    }

    const accessToken = await this.usableAccessToken(connection);

    const intervals = await this.google.fetchBusy(
      {
        accessToken,
        calendarIds: Array.isArray(connection.calendarIds)
          ? (connection.calendarIds as string[])
          : [],
      },
      from,
      to,
    );

    this.cache.set(key, {
      expiresAt: Date.now() + BUSY_CACHE_TTL_MS,
      intervals,
    });

    await this.prisma.calendarConnection.update({
      where: { id: connection.id },
      data: { lastSyncedAt: new Date(), syncError: null },
    });

    return intervals;
  }

  /** A live access token, refreshing through the stored refresh token if stale. */
  private async usableAccessToken(connection: {
    id: string;
    accessToken: string;
    refreshToken: string | null;
    expiresAt: Date;
  }): Promise<string> {
    if (connection.expiresAt.getTime() > Date.now()) {
      return this.decrypt(connection.accessToken);
    }

    if (!connection.refreshToken) {
      throw new CalendarAuthError(
        'This calendar has no refresh token stored. Reconnect it.',
      );
    }

    const refreshed = await this.google.refresh({
      refreshToken: this.decrypt(connection.refreshToken),
      clientId: this.config.get('GOOGLE_CLIENT_ID', { infer: true }),
      clientSecret: this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
    });

    await this.prisma.calendarConnection.update({
      where: { id: connection.id },
      data: {
        accessToken: this.encrypt(refreshed.accessToken),
        expiresAt: refreshed.expiresAt,
        // Google usually omits a new refresh token on renewal; keep the old one
        // rather than nulling a credential that still works.
        ...(refreshed.refreshToken
          ? { refreshToken: this.encrypt(refreshed.refreshToken) }
          : {}),
      },
    });

    return refreshed.accessToken;
  }

  // ---------------------------------------------------------------------------
  // Meeting links
  // ---------------------------------------------------------------------------

  /**
   * Mint a Google Meet link for a booking, if the host can supply one.
   *
   * Returns null rather than throwing whenever it cannot: no connected
   * calendar, a connection predating the write scope, or Google refusing. A
   * booking that already succeeded must never be undone because the conference
   * could not be created — the host can still paste a link by hand, which is
   * exactly what they did before this existed.
   */
  async createMeetLink(input: {
    hostId: string;
    bookingId: string;
    summary: string;
    description?: string;
    startsAt: Date;
    endsAt: Date;
    attendeeEmails: string[];
    timezone: string;
  }): Promise<{
    connectionId: string;
    eventId: string;
    meetingUrl: string | null;
  } | null> {
    const connection = await this.writableConnection(input.hostId);

    if (!connection) return null;

    try {
      const accessToken = await this.usableAccessToken(connection);

      const created = await this.google.createEventWithMeet(
        accessToken,
        {
          summary: input.summary,
          description: input.description,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          attendeeEmails: input.attendeeEmails,
          timezone: input.timezone,
        },
        // Keyed on the booking so a retry cannot mint a second conference.
        `laterr-${input.bookingId}`,
      );

      return { connectionId: connection.id, ...created };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.warn(
        `Could not create a Meet link for booking ${input.bookingId}: ${message}`,
      );

      await this.recordError(connection.id, message);

      return null;
    }
  }

  /** Move the host's calendar event after an invitee reschedules. */
  async moveMeetEvent(input: {
    connectionId: string;
    eventId: string;
    startsAt: Date;
    endsAt: Date;
    timezone: string;
  }): Promise<void> {
    await this.withConnection(input.connectionId, (accessToken) =>
      this.google.updateEventTime(
        accessToken,
        input.eventId,
        input.startsAt,
        input.endsAt,
        input.timezone,
      ),
    );
  }

  /** Remove the host's calendar event after a cancellation. */
  async removeMeetEvent(connectionId: string, eventId: string): Promise<void> {
    await this.withConnection(connectionId, (accessToken) =>
      this.google.deleteEvent(accessToken, eventId),
    );
  }

  /**
   * Run an operation against a stored connection, swallowing failure.
   *
   * Every caller is a side effect on an already-committed booking, so a failure
   * here is logged and recorded but never propagated — a cancelled booking must
   * still be cancelled even if Google is unreachable.
   */
  private async withConnection(
    connectionId: string,
    operation: (accessToken: string) => Promise<void>,
  ): Promise<void> {
    if (!this.encryptionKey) return;

    const connection = await this.prisma.calendarConnection.findUnique({
      where: { id: connectionId },
    });

    // Disconnected since the booking was made — nothing left to update.
    if (!connection) return;

    try {
      await operation(await this.usableAccessToken(connection));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.warn(
        `Calendar event update failed for connection ${connectionId}: ${message}`,
      );

      await this.recordError(connectionId, message);
    }
  }

  /** The host's first connection that may actually write events. */
  private async writableConnection(hostId: string) {
    if (!this.encryptionKey) return null;

    const connections = await this.prisma.calendarConnection.findMany({
      where: { userId: hostId, provider: CalendarProvider.google },
      orderBy: { createdAt: 'asc' },
    });

    return (
      connections.find((connection) =>
        Array.isArray(connection.scopes)
          ? (connection.scopes as string[]).includes(CALENDAR_WRITE_SCOPE)
          : false,
      ) ?? null
    );
  }

  // ---------------------------------------------------------------------------

  private get callbackUrl(): string {
    return this.config.get('GOOGLE_CALENDAR_CALLBACK_URL', { infer: true });
  }

  /**
   * Signing secret for the OAuth `state`.
   *
   * Reuses the access-token secret rather than adding another variable. The
   * `purpose` claim is what keeps the two apart: an access token replayed as
   * state fails the purpose check, and a state replayed as an access token has
   * no role or session claims and fails the JWT strategy.
   */
  private get stateSecret(): string {
    return this.config.get('JWT_ACCESS_SECRET', { infer: true });
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Calendar connections are not configured on this deployment.',
      );
    }
  }

  private encrypt(value: string): string {
    return encryptToken(value, this.encryptionKey!);
  }

  private decrypt(value: string): string {
    return decryptToken(value, this.encryptionKey!);
  }

  private cacheKey(connectionId: string, from: Date, to: Date): string {
    return `${connectionId}:${from.getTime()}:${to.getTime()}`;
  }

  private invalidate(connectionId: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${connectionId}:`)) this.cache.delete(key);
    }
  }

  private async recordError(id: string, message: string): Promise<void> {
    try {
      const detail = message.slice(0, 500);

      // Scoped to a connection that was healthy, so the update itself is the
      // transition test. `busyForHost` runs on every view of a public booking
      // page, so an unguarded send would email the host once per visitor for
      // as long as the connection stayed broken.
      const { count } = await this.prisma.calendarConnection.updateMany({
        where: { id, syncError: null },
        data: { syncError: detail },
      });

      if (count === 0) {
        // Already known-broken. Keep the latest detail for the settings page,
        // but say nothing — they have been told.
        await this.prisma.calendarConnection.update({
          where: { id },
          data: { syncError: detail },
        });
        return;
      }

      await this.notifyDisconnected(id);
    } catch {
      // Recording the failure is best-effort — never let it mask the original.
    }
  }

  /**
   * Warn the host that their booking page is no longer protected.
   *
   * Detached and swallowed: this runs inside a free/busy lookup serving a
   * public booking page, and a mail failure must not turn that page into an
   * error for a visitor who has nothing to do with it.
   */
  private async notifyDisconnected(connectionId: string): Promise<void> {
    const connection = await this.prisma.calendarConnection.findUnique({
      where: { id: connectionId },
      select: {
        accountEmail: true,
        provider: true,
        user: {
          select: {
            email: true,
            profile: { select: { displayName: true } },
          },
        },
      },
    });

    if (!connection) return;

    const frontend = this.config
      .get('FRONTEND_URL', { infer: true })
      .replace(/\/$/, '');

    void this.mail
      .send({
        to: connection.user.email,
        toName: connection.user.profile?.displayName ?? undefined,
        retry: true,
        ...calendarDisconnectedEmail({
          accountEmail: connection.accountEmail,
          provider:
            connection.provider === 'google' ? 'Google' : connection.provider,
          settingsUrl: `${frontend}/settings`,
          supportEmail: this.mail.supportEmail,
        }),
      })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        this.logger.error(`Failed to warn host of calendar failure: ${detail}`);
      });
  }
}
