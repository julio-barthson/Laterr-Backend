import { Injectable, Logger } from '@nestjs/common';

import {
  CalendarAuthError,
  mergeBusy,
  type BusyInterval,
  type CalendarBusyProvider,
  type ProviderCredentials,
} from './calendar-provider';

const FREEBUSY_URL = 'https://www.googleapis.com/calendar/v3/freeBusy';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';

export const CALENDAR_READ_SCOPE =
  'https://www.googleapis.com/auth/calendar.readonly';

/**
 * Needed to mint a Meet link.
 *
 * A Meet conference cannot be created on its own — it comes from inserting a
 * calendar event with a `conferenceData.createRequest`. So offering "Google
 * Meet" as a location necessarily means writing one event per booking to the
 * host's calendar. That is the same thing Calendly and Cal.com do, and the host
 * generally wants the event there anyway, but it is a real change from the
 * read-only connection and the settings copy says so.
 */
export const CALENDAR_WRITE_SCOPE =
  'https://www.googleapis.com/auth/calendar.events';

export const GOOGLE_CALENDAR_SCOPES = [
  CALENDAR_READ_SCOPE,
  CALENDAR_WRITE_SCOPE,
  'openid',
  'email',
];

/** Google's freeBusy response, narrowed to what we read. */
interface FreeBusyResponse {
  calendars?: Record<
    string,
    {
      busy?: Array<{ start: string; end: string }>;
      errors?: Array<{ domain: string; reason: string }>;
    }
  >;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

export interface ExchangedTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
  /** What Google actually granted, which can be less than what was asked for. */
  scopes: string[];
}

export interface CreatedEvent {
  eventId: string;
  /** Null when Google created the event but not the conference. */
  meetingUrl: string | null;
}

export interface EventDetails {
  summary: string;
  description?: string;
  startsAt: Date;
  endsAt: Date;
  attendeeEmails: string[];
  /** Needed by Google even though both instants are absolute. */
  timezone: string;
}

/** Google Calendar event, narrowed to what we read back. */
interface EventResponse {
  id: string;
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
}

/**
 * Google Calendar, via the freeBusy endpoint.
 *
 * freeBusy rather than events.list on purpose: it returns only intervals, it
 * already resolves recurring events into concrete occurrences, and it accepts
 * up to 50 calendars in one request. Expanding recurrence rules by hand is a
 * well-known source of subtle bugs, and this avoids the problem entirely.
 */
@Injectable()
export class GoogleCalendarProvider implements CalendarBusyProvider {
  private readonly logger = new Logger(GoogleCalendarProvider.name);

  /** The consent URL to send a host to. */
  buildAuthUrl(input: {
    clientId: string;
    redirectUri: string;
    state: string;
  }): string {
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope: GOOGLE_CALENDAR_SCOPES.join(' '),
      // Without offline access Google returns no refresh token, and the
      // connection would silently stop working an hour later.
      access_type: 'offline',
      // Google only re-issues a refresh token on an explicit consent screen. A
      // host who reconnects after revoking would otherwise get an access token
      // with no way to renew it.
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: input.state,
    });

    return `${AUTH_URL}?${params.toString()}`;
  }

  async exchangeCode(input: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }): Promise<ExchangedTokens> {
    const tokens = await this.postToken({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      grant_type: 'authorization_code',
      redirect_uri: input.redirectUri,
    });

    if (!tokens.refresh_token) {
      throw new CalendarAuthError(
        'Google did not return a refresh token. Remove Laterr from your Google account permissions and connect again.',
      );
    }

    return this.toExchanged(tokens);
  }

  async refresh(input: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
  }): Promise<ExchangedTokens> {
    const tokens = await this.postToken({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      refresh_token: input.refreshToken,
      grant_type: 'refresh_token',
    });

    return this.toExchanged(tokens);
  }

  /** The address of the connected account, for display in settings. */
  async fetchAccountEmail(accessToken: string): Promise<string> {
    const response = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!response.ok) {
      throw new CalendarAuthError(
        `Could not read the Google account (${response.status})`,
      );
    }

    const body = (await response.json()) as { email?: string };

    if (!body.email) {
      throw new CalendarAuthError('Google account has no email address');
    }

    return body.email.toLowerCase();
  }

  async fetchBusy(
    credentials: ProviderCredentials,
    from: Date,
    to: Date,
  ): Promise<BusyInterval[]> {
    const items = (
      credentials.calendarIds.length > 0 ? credentials.calendarIds : ['primary']
    ).map((id) => ({ id }));

    const response = await fetch(FREEBUSY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        items,
      }),
    });

    if (response.status === 401 || response.status === 403) {
      throw new CalendarAuthError(
        'Google rejected the calendar credential. Reconnect the calendar.',
      );
    }

    if (!response.ok) {
      throw new Error(
        `Google freeBusy failed with ${response.status} ${response.statusText}`,
      );
    }

    const body = (await response.json()) as FreeBusyResponse;
    const busy: BusyInterval[] = [];

    for (const [calendarId, calendar] of Object.entries(body.calendars ?? {})) {
      // A single unreadable calendar must not blank out the others: log it and
      // use what did come back.
      if (calendar.errors?.length) {
        this.logger.warn(
          `Google could not read calendar ${calendarId}: ${calendar.errors
            .map((error) => error.reason)
            .join(', ')}`,
        );
        continue;
      }

      for (const slot of calendar.busy ?? []) {
        busy.push({ start: new Date(slot.start), end: new Date(slot.end) });
      }
    }

    return mergeBusy(busy);
  }

  private async postToken(
    form: Record<string, string>,
  ): Promise<TokenResponse> {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });

    const body = (await response.json()) as TokenResponse & {
      error?: string;
      error_description?: string;
    };

    if (!response.ok) {
      throw new CalendarAuthError(
        body.error_description ??
          body.error ??
          `Google token request failed with ${response.status}`,
      );
    }

    return body;
  }

  private toExchanged(tokens: TokenResponse): ExchangedTokens {
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      // 30 seconds of slack so a token does not expire mid-request.
      expiresAt: new Date(Date.now() + (tokens.expires_in - 30) * 1000),
      scopes: tokens.scope ? tokens.scope.split(' ') : [],
    };
  }

  // ---------------------------------------------------------------------------
  // Event writes — only reached for event types whose location is Google Meet
  // ---------------------------------------------------------------------------

  /**
   * Create a calendar event carrying a fresh Meet conference.
   *
   * `conferenceDataVersion=1` is required, and without it Google silently drops
   * the createRequest and returns an event with no conference — the failure mode
   * is a booking with no link rather than an error, so it is easy to miss.
   *
   * The requestId keys Google's idempotency: replaying the same one returns the
   * same conference instead of minting a second.
   */
  async createEventWithMeet(
    accessToken: string,
    details: EventDetails,
    requestId: string,
  ): Promise<CreatedEvent> {
    const response = await fetch(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=none',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          summary: details.summary,
          description: details.description,
          start: {
            dateTime: details.startsAt.toISOString(),
            timeZone: details.timezone,
          },
          end: {
            dateTime: details.endsAt.toISOString(),
            timeZone: details.timezone,
          },
          attendees: details.attendeeEmails.map((email) => ({ email })),
          conferenceData: {
            createRequest: {
              requestId,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }),
      },
    );

    const event = await this.readEvent(response, 'create');

    return {
      eventId: event.id,
      meetingUrl: this.meetLink(event),
    };
  }

  /** Move an existing event. Used when an invitee reschedules. */
  async updateEventTime(
    accessToken: string,
    eventId: string,
    startsAt: Date,
    endsAt: Date,
    timezone: string,
  ): Promise<void> {
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          start: { dateTime: startsAt.toISOString(), timeZone: timezone },
          end: { dateTime: endsAt.toISOString(), timeZone: timezone },
        }),
      },
    );

    await this.readEvent(response, 'update');
  }

  async deleteEvent(accessToken: string, eventId: string): Promise<void> {
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
    );

    // 404/410 mean the host already deleted it by hand. That is the desired end
    // state, so it is a success rather than something to retry or report.
    if (response.status === 404 || response.status === 410) return;

    if (response.status === 401 || response.status === 403) {
      throw new CalendarAuthError(
        'Google rejected the calendar credential. Reconnect the calendar.',
      );
    }

    if (!response.ok && response.status !== 204) {
      throw new Error(
        `Google event delete failed with ${response.status} ${response.statusText}`,
      );
    }
  }

  private async readEvent(
    response: Response,
    action: string,
  ): Promise<EventResponse> {
    if (response.status === 401 || response.status === 403) {
      throw new CalendarAuthError(
        'Google rejected the calendar credential. Reconnect the calendar to allow meeting links.',
      );
    }

    if (!response.ok) {
      throw new Error(
        `Google event ${action} failed with ${response.status} ${response.statusText}`,
      );
    }

    return (await response.json()) as EventResponse;
  }

  /**
   * `hangoutLink` is the documented field, but it is absent while Google is
   * still provisioning the conference, in which case the entry point carries it.
   */
  private meetLink(event: EventResponse): string | null {
    if (event.hangoutLink) return event.hangoutLink;

    const video = event.conferenceData?.entryPoints?.find(
      (entry) => entry.entryPointType === 'video',
    );

    return video?.uri ?? null;
  }
}
