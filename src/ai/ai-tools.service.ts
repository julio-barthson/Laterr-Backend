import { Injectable, Logger } from '@nestjs/common';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

import { AvailabilityService } from '../availability/availability.service';
import { CreateEventTypeDto } from '../event-types/dto/event-type.dto';
import { BookingsService } from '../booking/bookings.service';
import { EventTypesService } from '../event-types/event-types.service';
import { FollowupsService } from '../schedules/followups.service';
import { ProfilesService } from '../profiles/profiles.service';
import { RolesService } from '../roles/roles.service';
import { SchedulesService } from '../schedules/schedules.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import {
  EventLocationType,
  PersonaType,
  ScheduleCategory,
  ScheduleStatus,
  WorkspaceKind,
  WorkspaceRole,
} from '../generated/prisma/enums';

/**
 * A tool result must reach the model as text, so every payload is serialised.
 *
 * The `{ ok }` envelope is the original's convention, kept: a tool never throws
 * at the model, it returns `{ ok: false, error }` so Claude can explain the
 * problem and offer a next step instead of the turn dying.
 *
 * Dates serialise to ISO strings through JSON.stringify, which is what the model
 * should see anyway.
 */
function toolResult(payload: Record<string, unknown>): string {
  return JSON.stringify(payload);
}

/**
 * The friendly category names the assistant is allowed to use.
 *
 * The source advertised `logistics` and `delivery` and mapped `flight` onto
 * `logistics` — but `schedule_category` is
 * ('meeting','payment','flight','sports','task'), so every one of those three
 * inserts failed against its own database. The names are kept so the assistant
 * still understands "add my delivery", and mapped onto real values below.
 */
const FRIENDLY_CATEGORY = z.enum([
  'meeting',
  'payment',
  'flight',
  'sports',
  'task',
  'logistics',
  'delivery',
]);

const CATEGORY_MAP: Record<
  z.infer<typeof FRIENDLY_CATEGORY>,
  ScheduleCategory
> = {
  meeting: ScheduleCategory.meeting,
  payment: ScheduleCategory.payment,
  flight: ScheduleCategory.flight,
  sports: ScheduleCategory.sports,
  task: ScheduleCategory.task,
  logistics: ScheduleCategory.task,
  delivery: ScheduleCategory.task,
};

/**
 * `set_schedule_status` offered "completed", which is not in `schedule_status`
 * either — the value is `done`. Both spellings are accepted here.
 */
const FRIENDLY_STATUS = z.enum(['upcoming', 'completed', 'done', 'cancelled']);

const STATUS_MAP: Record<z.infer<typeof FRIENDLY_STATUS>, ScheduleStatus> = {
  upcoming: ScheduleStatus.upcoming,
  completed: ScheduleStatus.done,
  done: ScheduleStatus.done,
  cancelled: ScheduleStatus.cancelled,
};

/** Where `open_page` can point. Ported, with Teams renamed off `/workspaces`. */
const PAGES = {
  dashboard: { href: '/app', label: 'Dashboard' },
  schedules: { href: '/schedules', label: 'Schedules' },
  new_schedule: { href: '/schedules/new', label: 'New schedule' },
  event_types: { href: '/event-types', label: 'Event types' },
  availability: { href: '/availability', label: 'Availability' },
  meetings: { href: '/meetings', label: 'Meetings' },
  inbox: { href: '/inbox', label: 'Inbox' },
  workspaces: { href: '/workspaces', label: 'Teams' },
  settings: { href: '/settings', label: 'Profile' },
  roles: { href: '/roles', label: 'Roles' },
  admin: { href: '/admin', label: 'Admin' },
  pricing: { href: '/pricing', label: 'Pricing' },
  chat: { href: '/chat', label: 'Laterr AI' },
} as const;

/**
 * Strips nulls so a partial update never blanks a field the model omitted.
 *
 * The return type removes `null` from every value as well as making it optional
 * — the DTOs accept `string | undefined`, so a `Partial<T>` that still admitted
 * `null` would not assign.
 */
function definedOnly<T extends object>(
  input: T,
): { [K in keyof T]?: Exclude<T[K], null> } {
  return Object.fromEntries(
    Object.entries(input).filter(
      ([, value]) => value !== null && value !== undefined,
    ),
  ) as { [K in keyof T]?: Exclude<T[K], null> };
}

@Injectable()
export class AiToolsService {
  private readonly logger = new Logger(AiToolsService.name);

  constructor(
    private readonly schedules: SchedulesService,
    private readonly followups: FollowupsService,
    private readonly eventTypes: EventTypesService,
    private readonly availability: AvailabilityService,
    private readonly bookings: BookingsService,
    private readonly profiles: ProfilesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly workspaces: WorkspacesService,
    private readonly roles: RolesService,
  ) {}

  /**
   * Runs a service call and converts a thrown HttpException into the
   * `{ ok: false }` shape the model expects.
   *
   * This is the single place errors cross from the domain into the model, which
   * matters for two reasons. First, the assistant gets to recover — a 403 from
   * the plan gate becomes something it can explain. Second, nothing but the
   * message escapes: a stack trace or a Prisma error string in a tool result
   * would be echoed straight back to the user by the model.
   */
  private async attempt(
    label: string,
    operation: () => Promise<Record<string, unknown> | void>,
  ): Promise<string> {
    try {
      const value = await operation();
      return toolResult({ ok: true, ...(value ?? {}) });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Something went wrong.';

      this.logger.warn(`Tool ${label} failed: ${message}`);

      return toolResult({ ok: false, error: message });
    }
  }

  /**
   * Builds the tool set for one user.
   *
   * Binding `actorId` at construction is the whole security model. Every tool
   * closes over it and every service method takes it as its first argument, so
   * a tool has no parameter through which the model could name a different
   * user — not even by hallucinating one. Ownership is enforced once, in the
   * services that already had to enforce it for the REST routes.
   *
   * The source did the opposite: it handed the tools a Supabase client and let
   * Row Level Security scope the queries, and 11 of the 30 tools passed no
   * owner filter at all.
   */
  build(actorId: string) {
    return [
      // ==================== SCHEDULES ====================

      betaZodTool({
        name: 'create_schedule',
        description: "Add a new item to the user's Laterr calendar.",
        inputSchema: z.object({
          category: FRIENDLY_CATEGORY,
          title: z.string(),
          description: z.string().nullable(),
          starts_at: z
            .string()
            .describe('ISO 8601 datetime with timezone offset'),
          ends_at: z.string().nullable(),
          location: z.string().nullable(),
          meeting_url: z.string().nullable(),
          amount: z.number().nullable(),
          currency: z.string().nullable(),
          recipient: z.string().nullable(),
          flight_no: z.string().nullable(),
          team_name: z.string().nullable(),
        }),
        run: (input) =>
          this.attempt('create_schedule', async () => {
            // The freemium quota is enforced by the same service the REST route
            // uses, so the assistant cannot be a way around the 1-schedule
            // trial limit. The original re-implemented this check inline.
            const created = await this.schedules.create(actorId, {
              category: CATEGORY_MAP[input.category],
              title: input.title,
              description: input.description ?? undefined,
              startsAt: input.starts_at,
              endsAt: input.ends_at ?? undefined,
              location: input.location ?? undefined,
              meetingUrl: input.meeting_url ?? undefined,
              amount: input.amount ?? undefined,
              currency: input.currency ?? undefined,
              recipient: input.recipient ?? undefined,
              flightNo: input.flight_no ?? undefined,
              teamName: input.team_name ?? undefined,
              provider:
                input.category === 'flight'
                  ? 'flight'
                  : input.category === 'delivery'
                    ? 'delivery'
                    : undefined,
            });

            return {
              id: created.id,
              title: created.title,
              starts_at: created.startsAt,
              category: created.category,
            };
          }),
      }),

      betaZodTool({
        name: 'list_upcoming',
        description:
          "List the user's upcoming schedules. Optional category filter.",
        inputSchema: z.object({
          category: FRIENDLY_CATEGORY.nullable(),
          limit: z.number().int().min(1).max(50).default(10),
        }),
        run: ({ category, limit }) =>
          this.attempt('list_upcoming', async () => {
            const all = await this.schedules.list(actorId, {
              status: ScheduleStatus.upcoming,
              category: category ? CATEGORY_MAP[category] : undefined,
            });

            const now = Date.now();

            return {
              items: all
                .filter((row) => row.startsAt.getTime() >= now)
                .slice(0, limit)
                .map((row) => ({
                  id: row.id,
                  title: row.title,
                  category: row.category,
                  starts_at: row.startsAt,
                  location: row.location,
                  amount: row.amount,
                  currency: row.currency,
                })),
            };
          }),
      }),

      betaZodTool({
        name: 'search_schedules',
        description:
          "Search the user's schedules by keyword in title or description.",
        inputSchema: z.object({
          query: z.string().min(1),
          limit: z.number().int().min(1).max(50).default(10),
        }),
        run: ({ query, limit }) =>
          this.attempt('search_schedules', async () => ({
            items: await this.schedules.search(actorId, query, limit),
          })),
      }),

      betaZodTool({
        name: 'get_schedule',
        description: 'Get full details of one schedule by id.',
        inputSchema: z.object({ id: z.string().uuid() }),
        run: ({ id }) =>
          this.attempt('get_schedule', async () => ({
            schedule: await this.schedules.findOne(actorId, id),
          })),
      }),

      betaZodTool({
        name: 'update_schedule',
        description:
          'Update fields on an existing schedule. Omitted fields are left alone.',
        inputSchema: z.object({
          id: z.string().uuid(),
          title: z.string().nullable(),
          description: z.string().nullable(),
          starts_at: z.string().nullable(),
          ends_at: z.string().nullable(),
          location: z.string().nullable(),
          meeting_url: z.string().nullable(),
        }),
        run: ({ id, ...rest }) =>
          this.attempt('update_schedule', async () => {
            await this.schedules.update(
              actorId,
              id,
              definedOnly({
                title: rest.title,
                description: rest.description,
                startsAt: rest.starts_at,
                endsAt: rest.ends_at,
                location: rest.location,
                meetingUrl: rest.meeting_url,
              }),
            );

            return { id };
          }),
      }),

      betaZodTool({
        name: 'set_schedule_status',
        description: 'Mark a schedule as done, cancelled, or upcoming.',
        inputSchema: z.object({
          id: z.string().uuid(),
          status: FRIENDLY_STATUS,
        }),
        run: ({ id, status }) =>
          this.attempt('set_schedule_status', async () => {
            await this.schedules.setStatus(actorId, id, STATUS_MAP[status]);
            return { id, status: STATUS_MAP[status] };
          }),
      }),

      betaZodTool({
        name: 'delete_schedule',
        description:
          'Permanently delete a schedule. Confirm with the user before calling this.',
        inputSchema: z.object({ id: z.string().uuid() }),
        run: ({ id }) =>
          this.attempt('delete_schedule', async () => {
            await this.schedules.remove(actorId, id);
            return { id };
          }),
      }),

      // ==================== FOLLOW-UPS ====================
      //
      // Reshaped onto the real table. The source's create/list/mark_sent tools
      // wrote `channel`, `send_at` and `status`, none of which are columns in
      // `followups` — it stores a message, quick replies, the user's reply and
      // an AI reply. `mark_followup_sent` had no possible meaning, so it is
      // `reply_to_followup`, which is the operation the schema and the UI have.

      betaZodTool({
        name: 'draft_followup',
        description:
          'Draft a warm check-in message for a past event. Returns text only — nothing is saved.',
        inputSchema: z.object({
          schedule_title: z.string(),
          context: z.string().nullable(),
          tone: z.enum(['warm', 'professional', 'playful']).default('warm'),
        }),
        // Returns its input for the model to write the copy from, exactly as the
        // original did — the drafting is the model's job, not a service call.
        run: (input) => Promise.resolve(toolResult({ ok: true, ...input })),
      }),

      betaZodTool({
        name: 'create_followup',
        description:
          'Save a warm check-in against a schedule, with up to 4 short quick replies.',
        inputSchema: z.object({
          schedule_id: z.string().uuid(),
          message: z.string(),
          quick_replies: z.array(z.string()).max(4).nullable(),
        }),
        run: (input) =>
          this.attempt('create_followup', async () => {
            const created = await this.followups.create(actorId, {
              scheduleId: input.schedule_id,
              message: input.message,
              quickReplies: input.quick_replies ?? undefined,
            });

            return { id: created.id };
          }),
      }),

      betaZodTool({
        name: 'list_followups',
        description: 'List the most recent follow-ups for the user.',
        inputSchema: z.object({
          limit: z.number().int().min(1).max(50).default(10),
        }),
        run: ({ limit }) =>
          this.attempt('list_followups', async () => ({
            items: await this.followups.list(actorId, limit),
          })),
      }),

      betaZodTool({
        name: 'reply_to_followup',
        description: 'Record what the user said back to a follow-up check-in.',
        inputSchema: z.object({
          id: z.string().uuid(),
          user_reply: z.string(),
        }),
        run: ({ id, user_reply }) =>
          this.attempt('reply_to_followup', async () => ({
            followup: await this.followups.reply(actorId, id, {
              userReply: user_reply,
            }),
          })),
      }),

      // ==================== EVENT TYPES ====================

      betaZodTool({
        name: 'list_event_types',
        description: "List the user's bookable event types.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('list_event_types', async () => ({
            items: (await this.eventTypes.list(actorId)).map((row) => ({
              id: row.id,
              slug: row.slug,
              name: row.name,
              duration_minutes: row.durationMinutes,
              is_active: row.isActive,
              description: row.description,
            })),
          })),
      }),

      betaZodTool({
        name: 'create_event_type',
        description: 'Create a bookable event type template.',
        inputSchema: z.object({
          name: z.string(),
          slug: z.string().describe('URL-safe slug, e.g. 30min'),
          duration_minutes: z.number().int().min(5).max(600).default(30),
          description: z.string().nullable(),
          buffer_before_minutes: z.number().int().min(0).max(240).default(0),
          buffer_after_minutes: z.number().int().min(0).max(240).default(0),
          location_type: z
            .enum(['google_meet', 'zoom', 'phone', 'in_person', 'custom'])
            .default('google_meet'),
        }),
        run: (input) =>
          this.attempt('create_event_type', async () => {
            // Built from a DTO instance so the class's own initialisers supply
            // color, kind, minNoticeMin, rollingDays, slotIncrementMin and the
            // rest. Spelling those defaults out here would duplicate them and
            // let the two drift.
            const dto = Object.assign(new CreateEventTypeDto(), {
              name: input.name,
              slug: input.slug,
              durationMinutes: input.duration_minutes,
              description: input.description ?? undefined,
              locationType: EventLocationType[input.location_type],
              // The source wrote `buffer_before_minutes`; the columns are
              // `buffer_before_min` / `buffer_after_min`, so every call that
              // set a buffer failed.
              bufferBeforeMin: input.buffer_before_minutes,
              bufferAfterMin: input.buffer_after_minutes,
            });

            const created = await this.eventTypes.create(actorId, dto);

            return { id: created.id, slug: created.slug };
          }),
      }),

      betaZodTool({
        name: 'update_event_type',
        description: 'Update an event type. Any subset of fields.',
        inputSchema: z.object({
          id: z.string().uuid(),
          name: z.string().nullable(),
          slug: z.string().nullable(),
          duration_minutes: z.number().int().min(5).max(600).nullable(),
          description: z.string().nullable(),
          is_active: z.boolean().nullable(),
          buffer_before_minutes: z.number().int().min(0).max(240).nullable(),
          buffer_after_minutes: z.number().int().min(0).max(240).nullable(),
        }),
        run: ({ id, ...rest }) =>
          this.attempt('update_event_type', async () => {
            await this.eventTypes.update(
              actorId,
              id,
              definedOnly({
                name: rest.name,
                slug: rest.slug,
                durationMinutes: rest.duration_minutes,
                description: rest.description,
                isActive: rest.is_active,
                bufferBeforeMin: rest.buffer_before_minutes,
                bufferAfterMin: rest.buffer_after_minutes,
              }),
            );

            return { id };
          }),
      }),

      // ==================== AVAILABILITY ====================

      betaZodTool({
        name: 'view_availability',
        description:
          "View the user's weekly availability and any date overrides.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('view_availability', async () => {
            const own = await this.availability.findOwn(actorId);

            return {
              timezone: own.schedule.timezone,
              rules: own.rules.map((rule) => ({
                weekday: rule.weekday,
                start_min: rule.startMin,
                end_min: rule.endMin,
              })),
              overrides: own.overrides.map((override) => ({
                date: override.theDate.toISOString().slice(0, 10),
                is_closed: override.isClosed,
                start_min: override.startMin,
                end_min: override.endMin,
              })),
            };
          }),
      }),

      betaZodTool({
        name: 'add_date_override',
        description:
          'Block a specific date, or give it custom hours. Use is_available=false to block it.',
        inputSchema: z.object({
          date: z.string().describe('YYYY-MM-DD'),
          is_available: z.boolean().default(false),
          start_min: z.number().int().min(0).max(1440).nullable(),
          end_min: z.number().int().min(0).max(1440).nullable(),
        }),
        run: (input) =>
          this.attempt('add_date_override', async () => ({
            override: await this.availability.upsertOverride(actorId, {
              theDate: input.date,
              // The column is `is_closed`; the tool speaks in terms of
              // availability because that is how a person phrases it.
              isClosed: !input.is_available,
              startMin: input.start_min ?? undefined,
              endMin: input.end_min ?? undefined,
            }),
          })),
      }),

      betaZodTool({
        name: 'clear_date_override',
        description:
          'Remove a date override, restoring the normal weekly hours.',
        inputSchema: z.object({ date: z.string().describe('YYYY-MM-DD') }),
        run: ({ date }) =>
          this.attempt('clear_date_override', async () => {
            await this.availability.removeOverride(actorId, date);
            return { date };
          }),
      }),

      // ==================== BOOKINGS ====================

      betaZodTool({
        name: 'list_bookings',
        description: 'List bookings other people made with the user, as host.',
        inputSchema: z.object({
          when: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
          limit: z.number().int().min(1).max(50).default(10),
        }),
        run: ({ when, limit }) =>
          this.attempt('list_bookings', async () => {
            const rows = await this.bookings.list(actorId, { tab: when });

            return {
              items: rows.slice(0, limit).map((row) => ({
                id: row.id,
                invitee_name: row.inviteeName,
                invitee_email: row.inviteeEmail,
                starts_at: row.startsAt,
                ends_at: row.endsAt,
                status: row.status,
              })),
            };
          }),
      }),

      betaZodTool({
        name: 'update_booking',
        description: 'Cancel a booking or mark it as a no-show.',
        inputSchema: z.object({
          id: z.string().uuid(),
          action: z.enum(['cancel', 'no_show']),
          note: z.string().nullable(),
        }),
        run: ({ id, action, note }) =>
          this.attempt('update_booking', async () => {
            const status = action === 'cancel' ? 'cancelled' : 'no_show';

            await this.bookings.setStatus(actorId, id, status);

            if (note) {
              await this.bookings.addNote(actorId, id, note);
            }

            return { id, status };
          }),
      }),

      betaZodTool({
        name: 'list_booking_requests',
        description: "List booking requests waiting in the user's inbox.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('list_booking_requests', async () => ({
            // The source selected requester_name / requester_email /
            // proposed_time; the columns are guest_name / guest_email /
            // preferred_at, so this tool always errored.
            items: (await this.bookings.listRequests(actorId)).map((row) => ({
              id: row.id,
              guest_name: row.guestName,
              guest_email: row.guestEmail,
              message: row.message,
              preferred_at: row.preferredAt,
              status: row.status,
            })),
          })),
      }),

      betaZodTool({
        name: 'respond_booking_request',
        description: 'Accept or decline an incoming booking request.',
        inputSchema: z.object({
          id: z.string().uuid(),
          action: z.enum(['accept', 'decline']),
        }),
        run: ({ id, action }) =>
          this.attempt('respond_booking_request', async () => {
            await this.bookings.respondToRequest(actorId, id, action);
            return {
              id,
              status: action === 'accept' ? 'accepted' : 'declined',
            };
          }),
      }),

      // ==================== PROFILE & PLAN ====================

      betaZodTool({
        name: 'get_profile',
        description: "Get the user's profile, plan, and public booking link.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('get_profile', async () => {
            const [profile, subscription] = await Promise.all([
              this.profiles.findOwn(actorId),
              this.subscriptions.findOwn(actorId),
            ]);

            return {
              profile: {
                display_name: profile.displayName,
                username: profile.username,
                persona: profile.persona,
                timezone: profile.timezone,
              },
              // Nullable: registration creates the row, but an account
              // predating that, or one whose row was removed, has none.
              subscription: subscription
                ? { plan: subscription.plan, status: subscription.status }
                : { plan: 'trial', status: 'inactive' },
              booking_link: profile.username
                ? `/book/${profile.username}`
                : null,
            };
          }),
      }),

      betaZodTool({
        name: 'update_profile',
        description: "Update the user's profile fields. Any subset.",
        inputSchema: z.object({
          display_name: z.string().nullable(),
          username: z.string().nullable(),
          // The source offered "other" (not a persona_type value) and omitted
          // "individual" (the default every account starts on).
          persona: z
            .enum(['individual', 'creator', 'artist', 'family', 'enterprise'])
            .nullable(),
          timezone: z.string().nullable(),
        }),
        run: (input) =>
          this.attempt('update_profile', async () => {
            const patch = definedOnly({
              displayName: input.display_name,
              username: input.username,
              persona: input.persona ? PersonaType[input.persona] : undefined,
              timezone: input.timezone,
            });

            if (Object.keys(patch).length === 0) {
              throw new Error('Nothing to update.');
            }

            const updated = await this.profiles.updateOwn(actorId, patch);

            return { username: updated.username };
          }),
      }),

      betaZodTool({
        name: 'get_subscription',
        description:
          "Get the user's plan, status, and remaining schedule quota.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('get_subscription', async () => ({
            subscription: await this.subscriptions.findOwn(actorId),
            quota: await this.subscriptions.scheduleQuota(actorId),
          })),
      }),

      // ==================== TEAMS ====================

      betaZodTool({
        name: 'list_workspaces',
        description: 'List teams the user belongs to.',
        inputSchema: z.object({}),
        run: () =>
          this.attempt('list_workspaces', async () => ({
            // The source selected and inserted a `type` column; it is `kind`,
            // so both team tools failed.
            items: (await this.workspaces.listMine(actorId)).map((row) => ({
              id: row.id,
              name: row.name,
              kind: row.kind,
              my_role: row.myRole,
              member_count: row.memberCount,
            })),
          })),
      }),

      betaZodTool({
        name: 'create_workspace',
        description:
          'Create a family or enterprise team. Requires a Business plan.',
        inputSchema: z.object({
          name: z.string(),
          kind: z.enum(['family', 'enterprise']).default('family'),
        }),
        run: ({ name, kind }) =>
          this.attempt('create_workspace', async () => {
            const created = await this.workspaces.create(actorId, {
              name,
              kind: WorkspaceKind[kind],
            });

            return { id: created.id, name: created.name };
          }),
      }),

      betaZodTool({
        name: 'invite_to_workspace',
        description:
          'Invite someone to a team by email. Returns the code to pass on — Laterr does not send the email.',
        inputSchema: z.object({
          workspace_id: z.string().uuid(),
          email: z.string().email(),
          role: z.enum(['admin', 'member']).default('member'),
        }),
        run: ({ workspace_id, email, role }) =>
          this.attempt('invite_to_workspace', async () => {
            // Goes through the same guard chain as the REST route: the caller
            // must already be an owner or admin of this team, and the owner
            // role is not offerable here at all.
            const context = await this.workspaces.requireManagerContext(
              actorId,
              workspace_id,
            );

            const invite = await this.workspaces.invite(context, actorId, {
              email,
              role: WorkspaceRole[role],
            });

            return { code: invite.code, expires_at: invite.expiresAt };
          }),
      }),

      // ==================== ROLES ====================

      betaZodTool({
        name: 'get_roles',
        description: "Get the user's current roles and any role requests.",
        inputSchema: z.object({}),
        run: () =>
          this.attempt('get_roles', async () => ({
            roles: (await this.roles.listMyRoles(actorId)).map(
              (row) => row.role,
            ),
            requests: await this.roles.listMyRequests(actorId),
          })),
      }),

      betaZodTool({
        name: 'request_role',
        description:
          'Request a role for the user. An admin must approve it. Requires a Business plan.',
        inputSchema: z.object({
          // The source offered "moderator", which is not an app_role value.
          requested_role: z.enum(['admin', 'member', 'executive_staff']),
          reason: z.string(),
        }),
        run: ({ requested_role, reason }) =>
          this.attempt('request_role', async () => {
            const created = await this.roles.create(actorId, {
              requestedRole: requested_role,
              reason,
            });

            return { id: created.id, status: created.status };
          }),
      }),

      // ==================== NAVIGATION ====================

      betaZodTool({
        name: 'open_page',
        description:
          'Point the user at a page in the app when the UI is the fastest path.',
        inputSchema: z.object({
          page: z.enum(
            Object.keys(PAGES) as [
              keyof typeof PAGES,
              ...(keyof typeof PAGES)[],
            ],
          ),
        }),
        run: ({ page }) =>
          Promise.resolve(toolResult({ ok: true, ...PAGES[page] })),
      }),
    ];
  }
}
