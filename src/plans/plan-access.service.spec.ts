import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { PlanAccessService } from './plan-access.service';

const WORKSPACE = 'ws-1';
const OWNER = 'owner-1';

function makeService(options: {
  plan?: string | null;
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
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.plan === null ? null : { plan: options.plan ?? 'business' },
        ),
    },
    workspaceMember: {
      count: jest.fn().mockResolvedValue(options.members ?? 0),
    },
    workspaceInvite: {
      count: jest.fn().mockResolvedValue(options.pendingInvites ?? 0),
    },
    userRole: { findMany: jest.fn().mockResolvedValue([]) },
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
