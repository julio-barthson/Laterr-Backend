import { ForbiddenException } from '@nestjs/common';

import { PlanTier } from '../generated/prisma/enums';
import { SubscriptionsService } from './subscriptions.service';

const USER = '11111111-1111-4111-8111-111111111111';

function makeService(plan: PlanTier | null, activeSchedules: number) {
  const count = jest.fn().mockResolvedValue(activeSchedules);

  const prisma = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(plan ? { plan } : null),
    },
    schedule: { count },
  };

  return {
    service: new SubscriptionsService(prisma as never),
    count,
  };
}

describe('scheduleQuota', () => {
  it('treats a missing subscription row as the trial plan', async () => {
    const { service } = makeService(null, 0);

    await expect(service.scheduleQuota(USER)).resolves.toMatchObject({
      plan: PlanTier.trial,
      isTrial: true,
      limit: 1,
      remaining: 1,
    });
  });

  it('excludes cancelled schedules from the count', async () => {
    // The bug this replaced: a trial user who cancelled their one schedule was
    // permanently locked out, with no way back even after removing it.
    const { service, count } = makeService(PlanTier.trial, 0);

    const quota = await service.scheduleQuota(USER);

    expect(count).toHaveBeenCalledWith({
      where: { userId: USER, status: { not: 'cancelled' } },
    });
    expect(quota.remaining).toBe(1);
  });

  it('still counts a completed schedule against the trial', async () => {
    // One free schedule total, not one at a time.
    const { service } = makeService(PlanTier.trial, 1);

    await expect(service.scheduleQuota(USER)).resolves.toMatchObject({
      used: 1,
      remaining: 0,
    });
  });

  it('never reports negative remaining', async () => {
    const { service } = makeService(PlanTier.trial, 5);

    await expect(service.scheduleQuota(USER)).resolves.toMatchObject({
      remaining: 0,
    });
  });

  it.each([
    PlanTier.individual,
    PlanTier.family,
    PlanTier.business,
    PlanTier.enterprise,
  ])('reports %s as unlimited', async (plan) => {
    const { service } = makeService(plan, 42);

    await expect(service.scheduleQuota(USER)).resolves.toMatchObject({
      isTrial: false,
      limit: null,
      remaining: null,
    });
  });
});

describe('assertCanCreateSchedule', () => {
  it('allows a trial user with nothing scheduled', async () => {
    const { service } = makeService(PlanTier.trial, 0);

    await expect(
      service.assertCanCreateSchedule(USER),
    ).resolves.toBeUndefined();
  });

  it('allows a trial user whose only schedule was cancelled', async () => {
    // The count excludes it, so this is the regression guard for the fix.
    const { service } = makeService(PlanTier.trial, 0);

    await expect(
      service.assertCanCreateSchedule(USER),
    ).resolves.toBeUndefined();
  });

  it('blocks a trial user at the limit, with a machine-readable code', async () => {
    const { service } = makeService(PlanTier.trial, 1);

    // The frontend keys the paywall modal off FREEMIUM_LIMIT rather than the
    // message text, so the code is part of the contract.
    await expect(service.assertCanCreateSchedule(USER)).rejects.toThrow(
      ForbiddenException,
    );

    await service.assertCanCreateSchedule(USER).catch((error: unknown) => {
      const response = (error as ForbiddenException).getResponse() as {
        error: string;
        quota: { remaining: number };
      };

      expect(response.error).toBe('FREEMIUM_LIMIT');
      expect(response.quota.remaining).toBe(0);
    });
  });

  it('never blocks a paid plan', async () => {
    const { service } = makeService(PlanTier.individual, 999);

    await expect(
      service.assertCanCreateSchedule(USER),
    ).resolves.toBeUndefined();
  });
});
