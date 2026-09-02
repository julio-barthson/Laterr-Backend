import { NotFoundException } from '@nestjs/common';

import { SchedulesService } from './schedules.service';

const ME = 'user-me';
const TEAMMATE = 'user-teammate';
const WORKSPACE = 'ws-1';

/**
 * These cover the read boundary rather than the happy path.
 *
 * Sharing turned a one-clause ownership filter into a two-clause visibility
 * rule, and there is no database-side backstop behind it — the Supabase RLS
 * that used to catch a missed filter is gone. What matters is not that a shared
 * schedule shows up; it is that an unshared one never does, and that reading
 * one never becomes writing it.
 */
function makeService(
  options: {
    /** Workspaces the caller belongs to. */
    memberships?: string[];
    /** Rows the query would match if the where clause allowed them. */
    rows?: Array<Record<string, unknown>>;
    /** Whether a membership lookup for the share target succeeds. */
    memberOfTarget?: boolean;
  } = {},
) {
  const queries: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];

  const prisma = {
    workspaceMember: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          (options.memberships ?? []).map((workspaceId) => ({ workspaceId })),
        ),
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.memberOfTarget === false ? null : { id: 'wm-1' },
        ),
    },
    schedule: {
      findMany: jest.fn((args: Record<string, unknown>) => {
        queries.push(args);
        return Promise.resolve(options.rows ?? []);
      }),
      findFirst: jest.fn((args: Record<string, unknown>) => {
        queries.push(args);
        return Promise.resolve((options.rows ?? [])[0] ?? null);
      }),
      updateMany: jest.fn((args: Record<string, unknown>) => {
        updates.push(args);
        return Promise.resolve({ count: 1 });
      }),
    },
  };

  const subscriptions = { assertCanCreateSchedule: jest.fn() };

  return {
    service: new SchedulesService(prisma as never, subscriptions as never),
    prisma,
    queries,
    updates,
  };
}

describe('visibility', () => {
  it('scopes to the caller alone when they are in no workspace', async () => {
    // The shape every account had before sharing existed, and still the
    // default. No OR clause at all — nothing can widen it by accident.
    const { service, queries } = makeService({ memberships: [] });

    await service.list(ME);

    expect(queries[0].where).toMatchObject({ userId: ME });
    expect(queries[0].where).not.toHaveProperty('OR');
  });

  it('widens to workspaces the caller actually belongs to', async () => {
    const { service, queries } = makeService({ memberships: [WORKSPACE] });

    await service.list(ME);

    expect(queries[0].where).toMatchObject({
      OR: [{ userId: ME }, { workspaceId: { in: [WORKSPACE] } }],
    });
  });

  it('never widens to a workspace the caller is not in', async () => {
    // The membership list is the only source of workspace ids. A caller cannot
    // name one, so there is nothing to forge.
    const { service, queries } = makeService({ memberships: ['ws-mine'] });

    await service.list(ME);

    const where = queries[0].where as {
      OR: [unknown, { workspaceId: { in: string[] } }];
    };

    expect(where.OR[1].workspaceId.in).toEqual(['ws-mine']);
  });

  it('keeps the keyword filter and the visibility rule both binding', async () => {
    // Both are ORs. Spread into one object, the second `OR` key would silently
    // replace the first and whichever lost would stop constraining anything —
    // if visibility lost, search would return the whole table.
    const { service, queries } = makeService({ memberships: [WORKSPACE] });

    await service.search(ME, 'rent', 10);

    const where = queries[0].where as { AND: unknown[] };

    expect(where.AND).toHaveLength(2);
    expect(where.AND[0]).toMatchObject({
      OR: [{ userId: ME }, { workspaceId: { in: [WORKSPACE] } }],
    });
  });
});

describe('findOne', () => {
  it("withholds follow-ups on a teammate's shared schedule", async () => {
    // Sharing an event is not consent to share the AI's private check-in about
    // how it went.
    const { service } = makeService({
      memberships: [WORKSPACE],
      rows: [
        {
          id: 's-1',
          userId: TEAMMATE,
          workspaceId: WORKSPACE,
          followups: [{ id: 'f-1', message: 'How did it go?' }],
        },
      ],
    });

    const found = await service.findOne(ME, 's-1');

    expect(found.followups).toEqual([]);
  });

  it('keeps follow-ups on your own schedule', async () => {
    const { service } = makeService({
      memberships: [WORKSPACE],
      rows: [
        {
          id: 's-1',
          userId: ME,
          workspaceId: WORKSPACE,
          followups: [{ id: 'f-1', message: 'How did it go?' }],
        },
      ],
    });

    const found = await service.findOne(ME, 's-1');

    expect(found.followups).toHaveLength(1);
  });

  it('404s on a schedule that is neither yours nor shared to you', async () => {
    const { service } = makeService({ memberships: [WORKSPACE], rows: [] });

    await expect(service.findOne(ME, 's-other')).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('setWorkspace', () => {
  it('shares a schedule the caller owns into a workspace they are in', async () => {
    const { service, updates } = makeService({ memberOfTarget: true });

    await expect(service.setWorkspace(ME, 's-1', WORKSPACE)).resolves.toEqual({
      id: 's-1',
      workspaceId: WORKSPACE,
    });

    // Scoped by userId, so sharing is a write only the owner can make.
    expect(updates[0].where).toEqual({ id: 's-1', userId: ME });
  });

  it('refuses to share into a workspace the caller is not a member of', async () => {
    // Otherwise anyone could push a row into any workspace whose id they could
    // guess, and it would appear in strangers' lists. No read-side check
    // catches that — it is publishing, not leaking.
    const { service, updates } = makeService({ memberOfTarget: false });

    await expect(
      service.setWorkspace(ME, 's-1', 'ws-not-mine'),
    ).rejects.toThrow(NotFoundException);

    expect(updates).toHaveLength(0);
  });

  it('un-shares without needing any membership', async () => {
    // Clearing must keep working after you have left the workspace, or a row
    // stays shared with a team you are no longer part of.
    const { service, prisma } = makeService({ memberOfTarget: false });

    await expect(service.setWorkspace(ME, 's-1', null)).resolves.toEqual({
      id: 's-1',
      workspaceId: null,
    });

    expect(prisma.workspaceMember.findUnique).not.toHaveBeenCalled();
  });

  it("404s when the schedule is not the caller's", async () => {
    const { service } = makeService({ memberOfTarget: true });

    service['prisma'].schedule.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 }) as never;

    await expect(
      service.setWorkspace(ME, 's-someone-elses', WORKSPACE),
    ).rejects.toThrow(NotFoundException);
  });
});
