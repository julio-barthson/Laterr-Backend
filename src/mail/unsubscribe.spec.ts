import { UnsubscribeService } from './unsubscribe.service';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function makeService(secret = 'a-very-long-access-secret-for-testing-only') {
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const findUnique = jest.fn().mockResolvedValue({ outreachOptOut: false });

  const prisma = { profile: { updateMany, findUnique } };
  const config = {
    get: jest.fn((key: string) =>
      key === 'FRONTEND_URL' ? 'http://localhost:3000' : secret,
    ),
  };

  return {
    service: new UnsubscribeService(prisma as never, config as never),
    updateMany,
    findUnique,
  };
}

describe('unsubscribe tokens', () => {
  it('round-trips a token back to its user', async () => {
    const { service, updateMany } = makeService();

    await expect(service.unsubscribe(service.token(USER))).resolves.toEqual({
      ok: true,
    });

    const where = (updateMany.mock.calls as unknown[][])[0][0] as {
      where: { id: string };
    };
    expect(where.where.id).toBe(USER);
  });

  it('rejects a token signed with a different secret', async () => {
    // The whole point: a token is only honoured because we minted it.
    const minted = makeService('secret-one').service.token(USER);
    const { service, updateMany } = makeService('secret-two');

    await expect(service.unsubscribe(minted)).resolves.toEqual({ ok: false });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rejects a token whose user id was swapped', async () => {
    // Without an HMAC over the id, editing the id in the URL would opt anyone
    // out. The signature is what binds the two together.
    const { service, updateMany } = makeService();
    const token = service.token(USER);
    const signature = token.slice(token.lastIndexOf('.') + 1);

    await expect(service.unsubscribe(`${OTHER}.${signature}`)).resolves.toEqual(
      { ok: false },
    );

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rejects malformed tokens without throwing', async () => {
    const { service } = makeService();

    for (const bad of ['', 'no-dot', '.', `${USER}.`, 'x'.repeat(400)]) {
      await expect(service.unsubscribe(bad)).resolves.toEqual({ ok: false });
    }
  });

  it('reports success for a user who no longer exists', async () => {
    // Answering differently would tell anyone holding an old email whether the
    // address is still registered, and there is nothing useful to do with
    // either answer.
    const { service, updateMany } = makeService();
    updateMany.mockResolvedValue({ count: 0 });

    await expect(service.unsubscribe(service.token(USER))).resolves.toEqual({
      ok: true,
    });
  });

  it('puts the token in the unsubscribe URL', () => {
    const { service } = makeService();

    expect(service.url(USER)).toBe(
      `http://localhost:3000/unsubscribe?token=${encodeURIComponent(service.token(USER))}`,
    );
  });
});

describe('allowsOutreach', () => {
  it('allows a user who has not opted out', async () => {
    const { service } = makeService();

    await expect(service.allowsOutreach(USER)).resolves.toBe(true);
  });

  it('refuses a user who has opted out', async () => {
    const { service, findUnique } = makeService();
    findUnique.mockResolvedValue({ outreachOptOut: true });

    await expect(service.allowsOutreach(USER)).resolves.toBe(false);
  });

  it('fails closed when there is no profile', async () => {
    // A missing profile is not a licence to email someone.
    const { service, findUnique } = makeService();
    findUnique.mockResolvedValue(null);

    await expect(service.allowsOutreach(USER)).resolves.toBe(false);
  });
});
