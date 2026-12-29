import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TurnEnv } from '../turn/provider.js';
import {
  BudgetDurableObject,
  EXPOSURE_BYTES_PER_GRANT,
  GB,
  MAX_REQUESTER_GRANTS_PER_WINDOW,
  MAX_ROOM_GRANTS_PER_WINDOW,
  METER_MAX_AGE_MS,
  PAIR_COOLDOWN_MS,
  RATE_WINDOW_MS,
  type BudgetStatus,
  type ReserveRequest,
  type ReserveResult,
} from './BudgetDurableObject.js';

const PILOT: TurnEnv = {
  TURN_ENABLED: 'true',
  TURN_PROVIDER_MODE: 'mock',
  TURN_METER_MODE: 'pilot-grant-cap',
};
const ENFORCED: TurnEnv = { ...PILOT, TURN_METER_MODE: 'enforced' };

const key = (n: number | string) => String(n).padStart(64, '0').replace(/[^a-f0-9]/g, 'a');
let next = 1;
/** Unique room, requester and pair unless overridden, so only the tested limit applies. */
function request(overrides: Partial<ReserveRequest> = {}): ReserveRequest {
  const n = next++;
  return {
    reservationId: key(n),
    roomKey: key(n),
    requesterKey: key(n),
    pairKey: key(n),
    renewal: false,
    ...overrides,
  };
}

function create(env: TurnEnv, storageMap = new Map<string, unknown>()) {
  const storage = {
    // Yield on every access so unserialized read-modify-write would interleave.
    async get(k: string) {
      await Promise.resolve();
      return structuredClone(storageMap.get(k));
    },
    async put(k: string, v: unknown) {
      await Promise.resolve();
      storageMap.set(k, structuredClone(v));
    },
  };
  const budget = new BudgetDurableObject({ storage } as unknown as DurableObjectState, env);
  const post = async <T>(path: string, body: unknown) =>
    (await budget.fetch(
      new Request(`https://budget.internal/internal/${path}`, { method: 'POST', body: JSON.stringify(body) })
    )).json() as Promise<T>;
  return { budget, storageMap, post };
}

const reading = (totalBytes: number, fetchedAt = Date.now()) => ({
  egressBytes: totalBytes / 2,
  sharedSfuBytes: totalBytes / 2,
  fetchedAt,
});

describe('BudgetDurableObject', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('never exceeds the ceiling under 100 concurrent requests near it', async () => {
    const { budget, post } = create(PILOT);
    for (let i = 0; i < 95; i++) expect((await budget.reserve(request())).ok).toBe(true);
    const results = await Promise.all(
      Array.from({ length: 100 }, () => post<ReserveResult>('reserve', request()))
    );
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === 'budget_exhausted')).toBe(true);
    expect((await budget.status()).grants).toBe(100);
  });

  it('counts a repeated or concurrent request ID once', async () => {
    const { budget } = create(PILOT);
    const same = request();
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.reserve(same)));
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect((await budget.status()).grants).toBe(1);
  });

  it('returns a grant only when the provider issued nothing', async () => {
    const { budget } = create(PILOT);
    const [a, b] = [request(), request()];
    await budget.reserve(a);
    await budget.reserve(b);
    await budget.settle(a.reservationId, false);
    await budget.settle(a.reservationId, false);
    await budget.settle(b.reservationId, true);
    await budget.settle(b.reservationId, false);
    expect((await budget.status()).grants).toBe(1);
    expect(await budget.reserve(a)).toEqual({ ok: false, code: 'provider_error' });
  });

  it('warns at 750 GB, allows only active renewals at 850 GB and denies all at 900 GB', async () => {
    const { budget } = create(ENFORCED);
    await budget.recordMeter(reading(0));
    const active = request();
    expect(await budget.reserve(active)).toMatchObject({ ok: true, warning: false });
    await budget.settle(active.reservationId, true);

    // One outstanding grant already adds its own exposure estimate to each reading.
    await budget.recordMeter(reading(750 * GB - EXPOSURE_BYTES_PER_GRANT - 2));
    expect((await budget.status()).level).toBe('normal');
    await budget.recordMeter(reading(750 * GB - EXPOSURE_BYTES_PER_GRANT));
    expect((await budget.status()).level).toBe('warning');
    expect(await budget.reserve(request())).toMatchObject({ ok: true, warning: true });

    await budget.recordMeter(reading(850 * GB - 2 * EXPOSURE_BYTES_PER_GRANT));
    expect((await budget.status()).level).toBe('renewals-only');
    expect(await budget.reserve(request())).toEqual({ ok: false, code: 'budget_restricted' });
    expect(await budget.reserve(request({ renewal: true }))).toEqual({ ok: false, code: 'renewal_not_eligible' });
    expect(await budget.reserve(request({ renewal: true, pairKey: active.pairKey }))).toMatchObject({ ok: true });

    await budget.recordMeter(reading(900 * GB));
    expect((await budget.status()).level).toBe('denied');
    expect(await budget.reserve(request())).toEqual({ ok: false, code: 'budget_exhausted' });
    expect(await budget.reserve(request({ renewal: true, pairKey: active.pairKey }))).toEqual({
      ok: false,
      code: 'budget_exhausted',
    });
  });

  it('denies on a missing, stale or inconsistent meter in enforced mode', async () => {
    const { budget } = create(ENFORCED);
    const denied = { ok: false, code: 'meter_unavailable' };
    expect(await budget.reserve(request())).toEqual(denied);

    await budget.recordMeter(reading(10 * GB));
    vi.advanceTimersByTime(METER_MAX_AGE_MS);
    expect((await budget.reserve(request())).ok).toBe(true);
    vi.advanceTimersByTime(1);
    expect((await budget.status()).meter).toBe('stale');
    expect(await budget.reserve(request())).toEqual(denied);

    for (const bad of [
      reading(5 * GB), // usage went down
      reading(-1),
      reading(NaN),
      reading(20 * GB, Date.now() + 60_000), // from the future
      reading(20 * GB, Date.parse('2026-11-30T23:59:59Z')), // another period
    ]) {
      expect(await budget.recordMeter(bad)).toBe(false);
      expect((await budget.status()).meter).toBe('inconsistent');
      expect(await budget.reserve(request())).toEqual(denied);
    }
    expect(await budget.recordMeter(reading(20 * GB))).toBe(true);
    expect((await budget.reserve(request())).ok).toBe(true);
  });

  it('defaults to enforced, and pilot mode still honours limits and injected readings', async () => {
    const unset = { ...PILOT, TURN_METER_MODE: undefined };
    expect((await create(unset).budget.status()).meterMode).toBe('enforced');
    expect((await create({ ...PILOT, TURN_METER_MODE: 'typo' }).budget.status()).meterMode).toBe('enforced');

    const { budget } = create({ ...PILOT, TURN_MAX_GRANTS_PER_PERIOD: '2' });
    expect(await budget.status()).toMatchObject({ enabled: true, meterMode: 'pilot-grant-cap', maxGrants: 2 });
    expect((await budget.reserve(request())).ok).toBe(true);
    await budget.recordMeter(reading(900 * GB));
    vi.advanceTimersByTime(METER_MAX_AGE_MS + 1);
    // An old reading is still a floor for the month.
    expect(await budget.reserve(request())).toEqual({ ok: false, code: 'budget_exhausted' });
    expect((await create({ ...PILOT, TURN_MAX_GRANTS_PER_PERIOD: 'lots' }).budget.status()).maxGrants).toBe(0);
  });

  it('rate limits each room, requester and pair', async () => {
    const limited = { ok: false, code: 'rate_limited' };
    const { budget } = create(PILOT);
    for (let i = 0; i < MAX_ROOM_GRANTS_PER_WINDOW; i++) {
      expect((await budget.reserve(request({ roomKey: key('b1') }))).ok).toBe(true);
    }
    expect(await budget.reserve(request({ roomKey: key('b1') }))).toEqual(limited);
    for (let i = 0; i < MAX_REQUESTER_GRANTS_PER_WINDOW; i++) {
      expect((await budget.reserve(request({ requesterKey: key('b2') }))).ok).toBe(true);
    }
    expect(await budget.reserve(request({ requesterKey: key('b2') }))).toEqual(limited);

    expect((await budget.reserve(request({ pairKey: key('b3') }))).ok).toBe(true);
    expect(await budget.reserve(request({ pairKey: key('b3') }))).toEqual(limited);
    vi.advanceTimersByTime(PAIR_COOLDOWN_MS);
    expect((await budget.reserve(request({ pairKey: key('b3') }))).ok).toBe(true);
    vi.advanceTimersByTime(RATE_WINDOW_MS);
    expect((await budget.reserve(request({ roomKey: key('b1') }))).ok).toBe(true);
  });

  it('starts a new count at the UTC month boundary and survives eviction', async () => {
    const env = { ...PILOT, TURN_MAX_GRANTS_PER_PERIOD: '1' };
    vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
    const { budget, storageMap } = create(env);
    const december = request();
    await budget.reserve(december);
    expect(await create(env, storageMap).budget.reserve(request())).toEqual({ ok: false, code: 'budget_exhausted' });

    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const january = create(env, storageMap).budget;
    // A late refund for December must not credit January.
    await january.reserve(request());
    await january.settle(december.reservationId, false);
    expect(await january.status()).toMatchObject({ period: '2027-01', grants: 1 });
  });

  it('is off without the switch or a provider', async () => {
    for (const env of [
      { ...PILOT, TURN_ENABLED: 'false' },
      { ...PILOT, TURN_ENABLED: undefined },
      { ...PILOT, TURN_PROVIDER_MODE: undefined },
      { ...PILOT, TURN_PROVIDER_MODE: undefined, CF_TURN_TOKEN_ID: 'id-only' },
    ]) {
      const { budget } = create(env);
      expect(await budget.reserve(request())).toEqual({ ok: false, code: 'turn_disabled' });
      expect((await budget.status()).enabled).toBe(false);
    }
  });

  it('accepts only hashes, so no room content or identity reaches the ledger', async () => {
    const { budget, post, storageMap } = create(PILOT);
    expect(await post('reserve', { ...request(), roomKey: 'ABC123' })).toEqual({ error: 'invalid_field' });
    await post('reserve', { ...request(), nickname: 'Alice', image: 'data:image/png' });
    const stored = JSON.stringify([...storageMap.values()]);
    expect(stored).not.toMatch(/Alice|image|nickname/);
    const [state] = [...storageMap.values()] as [{ reservations: object[] }];
    expect(Object.keys(state.reservations[0]!).sort()).toEqual(
      ['at', 'expiresAt', 'id', 'pairKey', 'period', 'requesterKey', 'roomKey', 'status']
    );
    const status: BudgetStatus = await budget.status();
    expect(JSON.stringify(status)).not.toMatch(/credential|token|secret/i);
  });
});
