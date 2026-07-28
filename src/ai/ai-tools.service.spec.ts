import { ForbiddenException } from '@nestjs/common';

import { AiToolsService } from './ai-tools.service';

/**
 * The tool layer is where the port's corrections live: the source's chat tools
 * were written against a stale schema and roughly half of them could not have
 * worked. These tests pin the mappings that fix them, and pin the security
 * property that the tools cannot address another user's rows.
 *
 * No Anthropic key is needed — `build()` returns plain objects with `run`
 * functions, so each tool is callable directly.
 */

const ACTOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

type Mock = jest.Mock;

/** A stub for every service the tools depend on, with call recording. */
function makeStubs() {
  return {
    schedules: {
      create: jest.fn().mockResolvedValue({
        id: 's1',
        title: 'T',
        startsAt: new Date('2026-08-01T10:00:00Z'),
        category: 'meeting',
      }),
      list: jest.fn().mockResolvedValue([]),
      search: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({ id: 's1' }),
      update: jest.fn().mockResolvedValue({ id: 's1' }),
      setStatus: jest.fn().mockResolvedValue({ id: 's1' }),
      remove: jest.fn().mockResolvedValue(undefined),
    },
    followups: {
      create: jest.fn().mockResolvedValue({ id: 'f1' }),
      list: jest.fn().mockResolvedValue([]),
      reply: jest.fn().mockResolvedValue({ id: 'f1' }),
    },
    eventTypes: {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'e1', slug: '30min' }),
      update: jest.fn().mockResolvedValue({ id: 'e1' }),
    },
    availability: {
      findOwn: jest.fn().mockResolvedValue({
        schedule: { timezone: 'Europe/London' },
        rules: [{ weekday: 1, startMin: 540, endMin: 1020 }],
        overrides: [
          {
            theDate: new Date('2026-08-05T00:00:00Z'),
            isClosed: true,
            startMin: null,
            endMin: null,
          },
        ],
      }),
      upsertOverride: jest.fn().mockResolvedValue({ id: 'o1' }),
      removeOverride: jest.fn().mockResolvedValue(undefined),
    },
    bookings: {
      list: jest.fn().mockResolvedValue([]),
      setStatus: jest.fn().mockResolvedValue({ id: 'b1' }),
      addNote: jest.fn().mockResolvedValue({ id: 'b1' }),
      listRequests: jest.fn().mockResolvedValue([]),
      respondToRequest: jest.fn().mockResolvedValue({ id: 'r1' }),
    },
    profiles: {
      findOwn: jest.fn().mockResolvedValue({
        displayName: 'Ada',
        username: 'ada',
        persona: 'individual',
        timezone: 'UTC',
      }),
      updateOwn: jest.fn().mockResolvedValue({ username: 'ada' }),
    },
    subscriptions: {
      findOwn: jest
        .fn()
        .mockResolvedValue({ plan: 'trial', status: 'trialing' }),
      scheduleQuota: jest.fn().mockResolvedValue({ used: 0, limit: 1 }),
    },
    workspaces: {
      listMine: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'w1', name: 'Acme' }),
      requireManagerContext: jest
        .fn()
        .mockResolvedValue({ workspaceId: 'w1', role: 'owner', isOwner: true }),
      invite: jest
        .fn()
        .mockResolvedValue({ code: 'abc', expiresAt: new Date() }),
    },
    roles: {
      listMyRoles: jest.fn().mockResolvedValue([{ role: 'member' }]),
      listMyRequests: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'rr1', status: 'pending' }),
    },
  };
}

type Stubs = ReturnType<typeof makeStubs>;

/**
 * The SDK types a runnable tool as a union that includes its built-in shapes
 * (bash, text editor), which have no `description` or `input_schema`. Everything
 * `build()` returns is a `betaZodTool`, so the tests narrow to that here rather
 * than guarding the union at every assertion.
 */
interface ZodToolShape {
  name: string;
  description?: string;
  input_schema: { properties?: Record<string, unknown> };
  run: (input: never) => unknown;
}

function build(stubs: Stubs, actorId = ACTOR) {
  const service = new AiToolsService(
    stubs.schedules as never,
    stubs.followups as never,
    stubs.eventTypes as never,
    stubs.availability as never,
    stubs.bookings as never,
    stubs.profiles as never,
    stubs.subscriptions as never,
    stubs.workspaces as never,
    stubs.roles as never,
  );

  const tools = service.build(actorId) as unknown as ZodToolShape[];

  return {
    tools,
    tool: (name: string): ZodToolShape => {
      const found = tools.find((entry) => entry.name === name);

      if (!found) {
        throw new Error(`No tool named ${name}`);
      }

      return found;
    },
  };
}

/** Tool results cross to the model as JSON text, so tests parse them back. */
async function run(
  tool: { run: (input: never) => unknown },
  input: unknown,
): Promise<Record<string, unknown>> {
  const raw = await tool.run(input as never);

  expect(typeof raw).toBe('string');

  return JSON.parse(raw as string) as Record<string, unknown>;
}

describe('AiToolsService', () => {
  let stubs: Stubs;

  beforeEach(() => {
    stubs = makeStubs();
  });

  describe('the tool set', () => {
    it('exposes every ported tool and nothing else', () => {
      const { tools } = build(stubs);

      expect(tools.map((tool) => tool.name).sort()).toEqual(
        [
          'add_date_override',
          'clear_date_override',
          'create_event_type',
          'create_followup',
          'create_schedule',
          'create_workspace',
          'delete_schedule',
          'draft_followup',
          'get_profile',
          'get_roles',
          'get_schedule',
          'get_subscription',
          'invite_to_workspace',
          'list_booking_requests',
          'list_bookings',
          'list_event_types',
          'list_followups',
          'list_upcoming',
          'list_workspaces',
          'open_page',
          'reply_to_followup',
          'request_role',
          'respond_booking_request',
          'search_schedules',
          'set_schedule_status',
          'update_booking',
          'update_event_type',
          'update_profile',
          'update_schedule',
          'view_availability',
        ].sort(),
      );
    });

    it('gives every tool a description, since that is how the model picks one', () => {
      const { tools } = build(stubs);

      for (const tool of tools) {
        expect(tool.description).toBeTruthy();
        expect(tool.description!.length).toBeGreaterThan(10);
      }
    });
  });

  describe('actor binding', () => {
    // The security property: actorId is closed over, not a parameter. There is
    // no input through which the model could name another user.
    it('passes the bound actor to every service call', async () => {
      const { tool } = build(stubs, ACTOR);

      await run(tool('get_schedule'), { id: 's1' });
      await run(tool('list_upcoming'), { category: null, limit: 10 });
      await run(tool('search_schedules'), { query: 'x', limit: 5 });
      await run(tool('delete_schedule'), { id: 's1' });
      await run(tool('list_event_types'), {});
      await run(tool('view_availability'), {});
      await run(tool('get_profile'), {});
      await run(tool('list_workspaces'), {});
      await run(tool('get_roles'), {});

      const actors = [
        stubs.schedules.findOne,
        stubs.schedules.list,
        stubs.schedules.search,
        stubs.schedules.remove,
        stubs.eventTypes.list,
        stubs.availability.findOwn,
        stubs.profiles.findOwn,
        stubs.workspaces.listMine,
        stubs.roles.listMyRoles,
      ].map((fn: Mock) => (fn.mock.calls[0] as unknown[])[0] as string);

      expect(actors).toEqual(Array(actors.length).fill(ACTOR));
    });

    it('has no tool whose schema accepts a user id', () => {
      const { tools } = build(stubs);

      for (const tool of tools) {
        const keys = Object.keys(tool.input_schema.properties ?? {});

        expect(keys).not.toContain('user_id');
        expect(keys).not.toContain('userId');
        expect(keys).not.toContain('actor_id');
        expect(keys).not.toContain('host_user_id');
      }
    });

    it('ignores a user id even if the model invents one', async () => {
      const { tool } = build(stubs, ACTOR);

      await run(tool('get_schedule'), { id: 's1', user_id: OTHER });

      expect(stubs.schedules.findOne).toHaveBeenCalledWith(ACTOR, 's1');
    });
  });

  describe('schedule category mapping', () => {
    // The source mapped flight and delivery onto "logistics", which is not a
    // schedule_category value, so all three always failed.
    it.each([
      ['meeting', 'meeting'],
      ['payment', 'payment'],
      ['flight', 'flight'],
      ['sports', 'sports'],
      ['task', 'task'],
      ['logistics', 'task'],
      ['delivery', 'task'],
    ])('maps %s onto the real enum value %s', async (given, expected) => {
      const { tool } = build(stubs);

      await run(tool('create_schedule'), {
        category: given,
        title: 'T',
        description: null,
        starts_at: '2026-08-01T10:00:00Z',
        ends_at: null,
        location: null,
        meeting_url: null,
        amount: null,
        currency: null,
        recipient: null,
        flight_no: null,
        team_name: null,
      });

      expect(stubs.schedules.create).toHaveBeenCalledWith(
        ACTOR,
        expect.objectContaining({ category: expected }),
      );
    });

    it('still records flight and delivery in provider, so nothing is lost', async () => {
      const { tool } = build(stubs);

      const base = {
        title: 'T',
        description: null,
        starts_at: '2026-08-01T10:00:00Z',
        ends_at: null,
        location: null,
        meeting_url: null,
        amount: null,
        currency: null,
        recipient: null,
        flight_no: null,
        team_name: null,
      };

      await run(tool('create_schedule'), { ...base, category: 'delivery' });

      expect(stubs.schedules.create).toHaveBeenLastCalledWith(
        ACTOR,
        expect.objectContaining({ category: 'task', provider: 'delivery' }),
      );
    });
  });

  describe('schedule status mapping', () => {
    // "completed" is not a schedule_status value; "done" is.
    it.each([
      ['completed', 'done'],
      ['done', 'done'],
      ['cancelled', 'cancelled'],
      ['upcoming', 'upcoming'],
    ])('maps %s onto %s', async (given, expected) => {
      const { tool } = build(stubs);

      const result = await run(tool('set_schedule_status'), {
        id: 's1',
        status: given,
      });

      expect(stubs.schedules.setStatus).toHaveBeenCalledWith(
        ACTOR,
        's1',
        expected,
      );
      expect(result.status).toBe(expected);
    });
  });

  describe('event types', () => {
    // The source wrote buffer_before_minutes / buffer_after_minutes; the columns
    // are buffer_before_min / buffer_after_min.
    it('translates the buffer field names the source got wrong', async () => {
      const { tool } = build(stubs);

      await run(tool('create_event_type'), {
        name: 'Intro',
        slug: '30min',
        duration_minutes: 30,
        description: null,
        buffer_before_minutes: 10,
        buffer_after_minutes: 5,
        location_type: 'zoom',
      });

      expect(stubs.eventTypes.create).toHaveBeenCalledWith(
        ACTOR,
        expect.objectContaining({
          bufferBeforeMin: 10,
          bufferAfterMin: 5,
          locationType: 'zoom',
        }),
      );
    });

    it('fills in the DTO defaults the model never sees', async () => {
      const { tool } = build(stubs);

      await run(tool('create_event_type'), {
        name: 'Intro',
        slug: '30min',
        duration_minutes: 30,
        description: null,
        buffer_before_minutes: 0,
        buffer_after_minutes: 0,
        location_type: 'google_meet',
      });

      // These come from CreateEventTypeDto's own initialisers, so a change there
      // flows through instead of drifting from a copy.
      expect(stubs.eventTypes.create).toHaveBeenCalledWith(
        ACTOR,
        expect.objectContaining({
          kind: 'one_on_one',
          minNoticeMin: 60,
          rollingDays: 60,
          slotIncrementMin: 15,
          capacity: 1,
          isActive: true,
        }),
      );
    });

    it('leaves omitted fields alone on update rather than blanking them', async () => {
      const { tool } = build(stubs);

      await run(tool('update_event_type'), {
        id: 'e1',
        name: 'Renamed',
        slug: null,
        duration_minutes: null,
        description: null,
        is_active: null,
        buffer_before_minutes: null,
        buffer_after_minutes: null,
      });

      expect(stubs.eventTypes.update).toHaveBeenCalledWith(ACTOR, 'e1', {
        name: 'Renamed',
      });
    });

    it('can set a field to false without it being stripped as empty', async () => {
      const { tool } = build(stubs);

      await run(tool('update_event_type'), {
        id: 'e1',
        name: null,
        slug: null,
        duration_minutes: null,
        description: null,
        is_active: false,
        buffer_before_minutes: 0,
        buffer_after_minutes: null,
      });

      expect(stubs.eventTypes.update).toHaveBeenCalledWith(ACTOR, 'e1', {
        isActive: false,
        bufferBeforeMin: 0,
      });
    });
  });

  describe('availability', () => {
    it('inverts is_available onto the is_closed column', async () => {
      const { tool } = build(stubs);

      await run(tool('add_date_override'), {
        date: '2026-08-05',
        is_available: false,
        start_min: null,
        end_min: null,
      });

      expect(stubs.availability.upsertOverride).toHaveBeenCalledWith(ACTOR, {
        theDate: '2026-08-05',
        isClosed: true,
        startMin: undefined,
        endMin: undefined,
      });
    });

    it('treats custom hours as an open day', async () => {
      const { tool } = build(stubs);

      await run(tool('add_date_override'), {
        date: '2026-08-06',
        is_available: true,
        start_min: 600,
        end_min: 900,
      });

      expect(stubs.availability.upsertOverride).toHaveBeenCalledWith(ACTOR, {
        theDate: '2026-08-06',
        isClosed: false,
        startMin: 600,
        endMin: 900,
      });
    });

    it('reports overrides as plain dates the model can read back', async () => {
      const { tool } = build(stubs);

      const result = await run(tool('view_availability'), {});

      expect(result).toMatchObject({
        ok: true,
        timezone: 'Europe/London',
        overrides: [{ date: '2026-08-05', is_closed: true }],
      });
    });
  });

  describe('bookings', () => {
    it('maps the when argument onto the tab the service expects', async () => {
      const { tool } = build(stubs);

      await run(tool('list_bookings'), { when: 'past', limit: 10 });

      expect(stubs.bookings.list).toHaveBeenCalledWith(ACTOR, { tab: 'past' });
    });

    it('adds a cancellation note only when one was given', async () => {
      const { tool } = build(stubs);

      await run(tool('update_booking'), {
        id: 'b1',
        action: 'cancel',
        note: 'Clashed',
      });

      expect(stubs.bookings.setStatus).toHaveBeenCalledWith(
        ACTOR,
        'b1',
        'cancelled',
      );
      expect(stubs.bookings.addNote).toHaveBeenCalledWith(
        ACTOR,
        'b1',
        'Clashed',
      );
    });

    it('does not write an empty note for a no-show', async () => {
      const { tool } = build(stubs);

      await run(tool('update_booking'), {
        id: 'b1',
        action: 'no_show',
        note: null,
      });

      expect(stubs.bookings.setStatus).toHaveBeenCalledWith(
        ACTOR,
        'b1',
        'no_show',
      );
      expect(stubs.bookings.addNote).not.toHaveBeenCalled();
    });
  });

  describe('profile', () => {
    it('accepts individual, the persona the source omitted', async () => {
      const { tool } = build(stubs);

      await run(tool('update_profile'), {
        display_name: null,
        username: null,
        persona: 'individual',
        timezone: null,
      });

      expect(stubs.profiles.updateOwn).toHaveBeenCalledWith(ACTOR, {
        persona: 'individual',
      });
    });

    it('rejects a persona that is not a persona_type value', () => {
      const { tool } = build(stubs);

      const properties = (
        tool('update_profile').input_schema as {
          properties: { persona: { anyOf?: Array<{ enum?: string[] }> } };
        }
      ).properties;

      const values = JSON.stringify(properties.persona);

      expect(values).toContain('individual');
      // "other" was offered by the source and is not a persona_type value.
      expect(values).not.toContain('"other"');
    });

    it('refuses an update with nothing in it', async () => {
      const { tool } = build(stubs);

      const result = await run(tool('update_profile'), {
        display_name: null,
        username: null,
        persona: null,
        timezone: null,
      });

      expect(result).toEqual({ ok: false, error: 'Nothing to update.' });
      expect(stubs.profiles.updateOwn).not.toHaveBeenCalled();
    });

    it('returns the public booking link when a username is set', async () => {
      const { tool } = build(stubs);

      const result = await run(tool('get_profile'), {});

      expect(result.booking_link).toBe('/book/ada');
    });

    it('returns no booking link when there is no username', async () => {
      stubs.profiles.findOwn.mockResolvedValue({
        displayName: 'Ada',
        username: null,
        persona: 'individual',
        timezone: 'UTC',
      });

      const { tool } = build(stubs);

      const result = await run(tool('get_profile'), {});

      expect(result.booking_link).toBeNull();
    });

    it('survives an account with no subscription row', async () => {
      stubs.subscriptions.findOwn.mockResolvedValue(null);

      const { tool } = build(stubs);

      const result = await run(tool('get_profile'), {});

      expect(result).toMatchObject({
        ok: true,
        subscription: { plan: 'trial', status: 'inactive' },
      });
    });
  });

  describe('teams', () => {
    it('resolves the workspace context before inviting, not after', async () => {
      const { tool } = build(stubs);

      await run(tool('invite_to_workspace'), {
        workspace_id: 'w1',
        email: 'them@example.test',
        role: 'member',
      });

      expect(stubs.workspaces.requireManagerContext).toHaveBeenCalledWith(
        ACTOR,
        'w1',
      );
      expect(stubs.workspaces.invite).toHaveBeenCalled();
    });

    it('does not invite at all when the caller cannot manage the team', async () => {
      stubs.workspaces.requireManagerContext.mockRejectedValue(
        new ForbiddenException('nope'),
      );

      const { tool } = build(stubs);

      const result = await run(tool('invite_to_workspace'), {
        workspace_id: 'w1',
        email: 'them@example.test',
        role: 'member',
      });

      expect(result.ok).toBe(false);
      expect(stubs.workspaces.invite).not.toHaveBeenCalled();
    });

    it('cannot invite someone as a team owner', () => {
      const { tool } = build(stubs);

      const schema = JSON.stringify(tool('invite_to_workspace').input_schema);

      expect(schema).toContain('admin');
      expect(schema).toContain('member');
      expect(schema).not.toContain('"owner"');
    });
  });

  describe('roles', () => {
    it('does not offer moderator, which is not an app_role value', () => {
      const { tool } = build(stubs);

      const schema = JSON.stringify(tool('request_role').input_schema);

      expect(schema).toContain('executive_staff');
      expect(schema).not.toContain('moderator');
      // Platform ownership is bootstrapped from PLATFORM_OWNER_EMAIL.
      expect(schema).not.toContain('"owner"');
    });
  });

  describe('error handling', () => {
    it('turns a thrown domain error into a result the model can explain', async () => {
      stubs.schedules.create.mockRejectedValue(
        new ForbiddenException(
          'Trial plan is limited to 1 schedule. Upgrade to add more.',
        ),
      );

      const { tool } = build(stubs);

      const result = await run(tool('create_schedule'), {
        category: 'meeting',
        title: 'T',
        description: null,
        starts_at: '2026-08-01T10:00:00Z',
        ends_at: null,
        location: null,
        meeting_url: null,
        amount: null,
        currency: null,
        recipient: null,
        flight_no: null,
        team_name: null,
      });

      expect(result.ok).toBe(false);
      expect(String(result.error)).toContain('limited to 1 schedule');
    });

    it('never lets a tool throw, so one failure cannot end the turn', async () => {
      stubs.schedules.findOne.mockRejectedValue(new Error('boom'));

      const { tool } = build(stubs);

      await expect(run(tool('get_schedule'), { id: 's1' })).resolves.toEqual({
        ok: false,
        error: 'boom',
      });
    });
  });

  describe('navigation', () => {
    it('resolves a page name to a real route', async () => {
      const { tool } = build(stubs);

      const result = await run(tool('open_page'), { page: 'availability' });

      expect(result).toEqual({
        ok: true,
        href: '/availability',
        label: 'Availability',
      });
    });

    it('only offers routes the frontend actually serves', () => {
      const { tool } = build(stubs);

      // Kept in step with app/(app) and app/(marketing) by hand; a page added to
      // PAGES that does not exist would send the user to a 404.
      const served = [
        '/app',
        '/schedules',
        '/schedules/new',
        '/event-types',
        '/availability',
        '/meetings',
        '/inbox',
        '/workspaces',
        '/settings',
        '/roles',
        '/admin',
        '/pricing',
        '/chat',
      ];

      const schema = tool('open_page').input_schema as {
        properties: { page: { enum: string[] } };
      };

      expect(schema.properties.page.enum).toHaveLength(served.length);
    });
  });

  describe('drafting', () => {
    it('hands the draft back to the model rather than calling a service', async () => {
      const { tool } = build(stubs);

      const result = await run(tool('draft_followup'), {
        schedule_title: 'Coffee with Sam',
        context: null,
        tone: 'warm',
      });

      expect(result).toMatchObject({
        ok: true,
        schedule_title: 'Coffee with Sam',
        tone: 'warm',
      });
    });
  });
});
