import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { PlanAccessService } from './plan-access.service';

const WORKSPACE = 'ws-1';
const OWNER = 'owner-1';

function makeService(options: {
  plan?: string | null;
  status?: string;
  /** Platform roles held by the caller, which bypass the plan entirely. */
  roles?: string[];
  members?: number;
  pendingInvites?: number;
  workspaceMissing?: boolean;
}) {
  const prisma = {
    workspace: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.workspaceMissing ? null : { ownerId: OWNER },
        ),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue(
        options.plan === null
          ? null
          : {
              plan: options.plan ?? 'business',
              status: options.status ?? 'active',
            },
      ),
    },
    workspaceMember: {
      count: jest.fn().mockResolvedValue(options.members ?? 0),
    },
    workspaceInvite: {
      count: jest.fn().mockResolvedValue(options.pendingInvites ?? 0),
    },
    userRole: {
      findMany: jest
        .fn()
        .mockResolvedValue((options.roles ?? []).map((role) => ({ role }))),
    },
  };

  return {
    service: new PlanAccessService(prisma as never),
    prisma,
  };
}

describe('seatUsage', () => {
  it('takes the limit from the workspace owner, not the caller', async () => {
    // The owner is who pays. An admin on a trial can legitimately invite into
    // a workspace somebody else bought.
    const { service, prisma } = makeService({ plan: 'business', members: 3 });

    const usage = await service.seatUsage(WORKSPACE);

    expect(prisma.subscription.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: OWNER } }),
    );
    expect(usage.limit).toBe(10);
  });

  it('counts pending invites against the limit', async () => {
    // Otherwise a Family owner sends ten invites, all ten are accepted, and
    // the limit is discovered by nine people who have already joined.
    const { service } = makeService({
      plan: 'family',
      members: 2,
      pendingInvites: 2,
    });

    const usage = await service.seatUsage(WORKSPACE);

    expect(usage).toMatchObject({ limit: 4, used: 4, remaining: 0 });
  });

  it('excludes expired invites', async () => {
    const { service, prisma } = makeService({ plan: 'family' });

    await service.seatUsage(WORKSPACE);

    const calls = prisma.workspaceInvite.count.mock.calls as unknown[][];
    const arg = calls[0]?.[0] as {
      where: { status: string; expiresAt: { gt: Date } };
    };

    // An expired invite can never be redeemed; counting it would strand a seat.
    expect(arg.where.status).toBe('pending');
    expect(arg.where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it('treats a missing subscription as trial', async () => {
    const { service } = makeService({ plan: null });

    await expect(service.seatUsage(WORKSPACE)).resolves.toMatchObject({
      limit: 1,
    });
  });

  it('rejects an unknown workspace', async () => {
    const { service } = makeService({ workspaceMissing: true });

    await expect(service.seatUsage(WORKSPACE)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('assertSeatAvailable', () => {
  it('passes while a seat is free', async () => {
    const { service } = makeService({ plan: 'family', members: 3 });

    await expect(
      service.assertSeatAvailable(WORKSPACE),
    ).resolves.toBeUndefined();
  });

  it('throws once every seat is taken', async () => {
    const { service } = makeService({ plan: 'family', members: 4 });

    await expect(service.assertSeatAvailable(WORKSPACE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('ignores pending invites when redeeming one', async () => {
    // The invite being redeemed is itself pending. Counting it would make the
    // last seat permanently unusable — the invite would block itself.
    const { service } = makeService({
      plan: 'family',
      members: 3,
      pendingInvites: 1,
    });

    await expect(
      service.assertSeatAvailable(WORKSPACE, { countPending: false }),
    ).resolves.toBeUndefined();

    await expect(service.assertSeatAvailable(WORKSPACE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('reports the limit and usage on the error, for the UI', async () => {
    const { service } = makeService({ plan: 'individual', members: 1 });

    await expect(service.assertSeatAvailable(WORKSPACE)).rejects.toMatchObject({
      response: { error: 'SEAT_LIMIT', usage: { limit: 1, used: 1 } },
    });
  });
});

describe('check — Teams starts at Family', () => {
  it('lets a Family plan into Teams', async () => {
    // The bug this replaced: Family is sold four seats and could not open a
    // workspace to spend them in, so it saw the same wall as a free trial.
    const { service } = makeService({ plan: 'family' });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: true,
    });
    await expect(service.assertTeams(OWNER)).resolves.toBeUndefined();
  });

  it('still keeps Roles on Business', async () => {
    // A role request needs an admin to approve it. A household has none.
    const { service } = makeService({ plan: 'family' });

    await expect(service.check(OWNER, 'roles')).resolves.toMatchObject({
      allowed: false,
    });
    await expect(service.assertRoles(OWNER)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('keeps Individual out of both', async () => {
    const { service } = makeService({ plan: 'individual' });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: false,
    });
    await expect(service.check(OWNER, 'roles')).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('lets Business into both', async () => {
    const { service } = makeService({ plan: 'business' });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: true,
    });
    await expect(service.check(OWNER, 'roles')).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('names the cheapest plan that would unlock each feature', async () => {
    // What the paywall renders. Derived from the same lists the check uses, so
    // it cannot advertise a plan that would not actually work.
    const { service } = makeService({ plan: 'trial' });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      requires: 'family',
    });
    await expect(service.check(OWNER, 'roles')).resolves.toMatchObject({
      requires: 'business',
    });
  });

  it('refuses a Family plan whose payment has failed', async () => {
    // Plan and status are independent axes: the right plan in the wrong state
    // is still no.
    const { service } = makeService({ plan: 'family', status: 'past_due' });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: false,
      plan: 'family',
      status: 'past_due',
    });
  });

  it('treats a missing subscription as trial and refuses it', async () => {
    const { service } = makeService({ plan: null });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: false,
      plan: 'trial',
      status: 'inactive',
    });
  });

  it('lets a platform admin past both gates regardless of plan', async () => {
    const { service } = makeService({ plan: 'trial', roles: ['admin'] });

    await expect(service.check(OWNER, 'teams')).resolves.toMatchObject({
      allowed: true,
      bypass: true,
    });
    await expect(service.check(OWNER, 'roles')).resolves.toMatchObject({
      allowed: true,
      bypass: true,
    });
  });
});
