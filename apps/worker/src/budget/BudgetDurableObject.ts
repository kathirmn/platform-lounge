import type { TurnDeniedCode } from '@platform-lounge/protocol';
import { TURN_TTL_SECONDS, isTurnConfigured, type TurnEnv } from '../turn/provider.js';

export const GB = 1_000_000_000;
export const WARN_BYTES = 750 * GB;
export const RENEWALS_ONLY_BYTES = 850 * GB;
export const HARD_DENY_BYTES = 900 * GB;
export const METER_MAX_AGE_MS = 120_000;
export const DEFAULT_MAX_GRANTS = 100;
/** Conservative allowance for usage an outstanding grant may not have reported yet. */
export const EXPOSURE_BYTES_PER_GRANT = 2 * GB;

export const RATE_WINDOW_MS = 10 * 60_000;
// A full room has six student pairs and one phone pair. One student touches at most four.
export const MAX_ROOM_GRANTS_PER_WINDOW = 10;
export const MAX_REQUESTER_GRANTS_PER_WINDOW = 6;
export const PAIR_COOLDOWN_MS = 30_000;

export type MeterMode = 'enforced' | 'pilot-grant-cap';

export interface MeterReading {
  readonly egressBytes: number;
  readonly sharedSfuBytes: number;
  readonly fetchedAt: number;
}

/** Every key is a one-way hash. No room code, peer ID, name or content is accepted. */
export interface ReserveRequest {
  readonly reservationId: string;
  readonly roomKey: string;
  readonly requesterKey: string;
  readonly pairKey: string;
  readonly renewal: boolean;
}

export type ReserveResult =
  | { readonly ok: true; readonly duplicate: boolean; readonly warning: boolean }
  | { readonly ok: false; readonly code: TurnDeniedCode };

interface Reservation {
  readonly id: string;
  readonly roomKey: string;
  readonly requesterKey: string;
  readonly pairKey: string;
  readonly period: string;
  readonly at: number;
  readonly expiresAt: number;
  readonly status: 'reserved' | 'issued' | 'returned';
}

interface BudgetState {
  readonly period: string;
  readonly grants: number;
  readonly reservations: readonly Reservation[];
  /** Last consistent reading in this period. Usage only grows, so it stays a valid floor. */
  readonly meter: MeterReading | null;
  readonly meterFault: boolean;
}

export interface BudgetStatus {
  readonly enabled: boolean;
  readonly meterMode: MeterMode;
  readonly period: string;
  readonly grants: number;
  readonly maxGrants: number;
  readonly activeGrants: number;
  readonly meter: 'fresh' | 'stale' | 'missing' | 'inconsistent';
  readonly level: 'normal' | 'warning' | 'renewals-only' | 'denied';
}

const STATE_KEY = 'budget:state';
const KEY_PATTERN = /^[a-f0-9]{64}$/;

export function billingPeriod(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/**
 * Single account-wide ledger for relay grants. Reached only through its binding.
 * Every operation runs in one queue and commits as one storage write, so concurrent
 * rooms cannot spend the same grant twice.
 */
export class BudgetDurableObject {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: TurnEnv = {}
  ) {}

  public async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/internal/status') {
      return json(await this.status());
    }
    if (request.method !== 'POST') return json({ error: 'not_found' }, 404);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return json({ error: 'invalid_json' }, 400);

    if (pathname === '/internal/reserve') {
      const keys = [body.reservationId, body.roomKey, body.requesterKey, body.pairKey];
      if (!keys.every((k) => typeof k === 'string' && KEY_PATTERN.test(k)) || typeof body.renewal !== 'boolean') {
        return json({ error: 'invalid_field' }, 400);
      }
      return json(await this.reserve(body as unknown as ReserveRequest));
    }
    if (pathname === '/internal/settle') {
      if (typeof body.reservationId !== 'string' || typeof body.issued !== 'boolean') {
        return json({ error: 'invalid_field' }, 400);
      }
      await this.settle(body.reservationId, body.issued);
      return json({ ok: true });
    }
    if (pathname === '/internal/meter') {
      return json({ ok: await this.recordMeter(body as unknown as MeterReading) });
    }
    return json({ error: 'not_found' }, 404);
  }

  public reserve(request: ReserveRequest): Promise<ReserveResult> {
    return this.exclusive(async () => {
      const now = Date.now();
      const state = await this.load(now);
      const deny = (code: TurnDeniedCode): ReserveResult => ({ ok: false, code });

      if (!isTurnConfigured(this.env)) return deny('turn_disabled');

      // The same request never counts twice, whatever happened since.
      const previous = state.reservations.find((r) => r.id === request.reservationId);
      if (previous) {
        return previous.status === 'returned'
          ? deny('provider_error')
          : { ok: true, duplicate: true, warning: this.usage(state, now) >= WARN_BYTES };
      }

      const active = state.reservations.filter((r) => r.status !== 'returned' && r.expiresAt > now);
      if (request.renewal && !active.some((r) => r.pairKey === request.pairKey && r.status === 'issued')) {
        return deny('renewal_not_eligible');
      }
      if (state.grants >= this.maxGrants()) return deny('budget_exhausted');

      // Returned attempts still count here, so a failing provider cannot be hammered.
      const recent = state.reservations.filter((r) => now - r.at < RATE_WINDOW_MS);
      if (
        recent.filter((r) => r.roomKey === request.roomKey).length >= MAX_ROOM_GRANTS_PER_WINDOW ||
        recent.filter((r) => r.requesterKey === request.requesterKey).length >= MAX_REQUESTER_GRANTS_PER_WINDOW ||
        (!request.renewal &&
          recent.some((r) => r.pairKey === request.pairKey && now - r.at < PAIR_COOLDOWN_MS))
      ) {
        return deny('rate_limited');
      }

      if (this.meterMode() === 'enforced' && this.meterHealth(state, now) !== 'fresh') {
        return deny('meter_unavailable');
      }
      const usage = this.usage(state, now);
      if (usage + EXPOSURE_BYTES_PER_GRANT >= HARD_DENY_BYTES) return deny('budget_exhausted');
      if (usage >= RENEWALS_ONLY_BYTES && !request.renewal) return deny('budget_restricted');

      await this.save({
        ...state,
        grants: state.grants + 1,
        reservations: [
          ...state.reservations,
          {
            id: request.reservationId,
            roomKey: request.roomKey,
            requesterKey: request.requesterKey,
            pairKey: request.pairKey,
            period: state.period,
            at: now,
            expiresAt: now + TURN_TTL_SECONDS * 1000,
            status: 'reserved',
          },
        ],
      });
      return { ok: true, duplicate: false, warning: usage >= WARN_BYTES };
    });
  }

  /** Confirms an issued credential, or returns the grant when nothing was issued. */
  public settle(reservationId: string, issued: boolean): Promise<void> {
    return this.exclusive(async () => {
      const state = await this.load(Date.now());
      const found = state.reservations.find((r) => r.id === reservationId);
      if (found?.status !== 'reserved') return;
      await this.save({
        ...state,
        grants: !issued && found.period === state.period ? state.grants - 1 : state.grants,
        reservations: state.reservations.map((r) =>
          r === found ? { ...r, status: issued ? 'issued' : 'returned' } : r
        ),
      });
    });
  }

  /** Entry point for any usage meter. A bad reading is remembered as a fault, not ignored. */
  public recordMeter(reading: MeterReading): Promise<boolean> {
    return this.exclusive(async () => {
      const now = Date.now();
      const state = await this.load(now);
      const { egressBytes, sharedSfuBytes, fetchedAt } = reading;
      const valid =
        [egressBytes, sharedSfuBytes, fetchedAt].every((n) => Number.isFinite(n) && n >= 0) &&
        fetchedAt <= now + 5000 &&
        billingPeriod(fetchedAt) === state.period &&
        (!state.meter ||
          (fetchedAt >= state.meter.fetchedAt &&
            egressBytes >= state.meter.egressBytes &&
            sharedSfuBytes >= state.meter.sharedSfuBytes));
      await this.save({
        ...state,
        meter: valid ? { egressBytes, sharedSfuBytes, fetchedAt } : state.meter,
        meterFault: !valid,
      });
      return valid;
    });
  }

  public status(): Promise<BudgetStatus> {
    return this.exclusive(async () => {
      const now = Date.now();
      const state = await this.load(now);
      const usage = this.usage(state, now);
      return {
        enabled: isTurnConfigured(this.env),
        meterMode: this.meterMode(),
        period: state.period,
        grants: state.grants,
        maxGrants: this.maxGrants(),
        activeGrants: state.reservations.filter((r) => r.status !== 'returned' && r.expiresAt > now).length,
        meter: this.meterHealth(state, now),
        level:
          usage + EXPOSURE_BYTES_PER_GRANT >= HARD_DENY_BYTES
            ? 'denied'
            : usage >= RENEWALS_ONLY_BYTES
              ? 'renewals-only'
              : usage >= WARN_BYTES
                ? 'warning'
                : 'normal',
      };
    });
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async load(now: number): Promise<BudgetState> {
    const period = billingPeriod(now);
    const stored = await this.ctx.storage.get<BudgetState>(STATE_KEY);
    if (!stored) return { period, grants: 0, reservations: [], meter: null, meterFault: false };
    // Grants still running at a rollover keep their exposure but not their old count.
    const reservations = stored.reservations.filter(
      (r) => r.expiresAt > now || now - r.at < RATE_WINDOW_MS
    );
    return stored.period === period
      ? { ...stored, reservations }
      : { period, grants: 0, reservations, meter: null, meterFault: false };
  }

  private save(state: BudgetState): Promise<void> {
    return this.ctx.storage.put(STATE_KEY, state);
  }

  private maxGrants(): number {
    const raw = this.env.TURN_MAX_GRANTS_PER_PERIOD;
    if (raw === undefined || raw === '') return DEFAULT_MAX_GRANTS;
    const parsed = Number(raw);
    // A malformed ceiling must never mean "no ceiling".
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  private meterMode(): MeterMode {
    return this.env.TURN_METER_MODE === 'pilot-grant-cap' ? 'pilot-grant-cap' : 'enforced';
  }

  private meterHealth(state: BudgetState, now: number): BudgetStatus['meter'] {
    if (state.meterFault) return 'inconsistent';
    if (!state.meter) return 'missing';
    return now - state.meter.fetchedAt > METER_MAX_AGE_MS ? 'stale' : 'fresh';
  }

  private usage(state: BudgetState, now: number): number {
    const outstanding = state.reservations.filter((r) => r.status !== 'returned' && r.expiresAt > now);
    return (
      (state.meter?.egressBytes ?? 0) +
      (state.meter?.sharedSfuBytes ?? 0) +
      outstanding.length * EXPOSURE_BYTES_PER_GRANT
    );
  }
}
