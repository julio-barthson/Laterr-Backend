import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';

/**
 * The application's only throttler guard, registered globally.
 *
 * Requests are bucketed by IP, plus the submitted email when the body carries
 * one. That matters on the public booking routes: IP alone is simultaneously
 * too coarse and too fine — a shared office NAT would throttle unrelated
 * visitors, while an attacker on a residential ISP can rotate addresses.
 *
 * This is deliberately a single global guard rather than a second guard applied
 * per-route. `@Throttle({ default: ... })` configures *every* registered
 * throttler guard, so adding a route-level guard alongside the global one made
 * the tight per-route limit apply to the IP-only tracker as well — which both
 * defeated the email keying and double-counted each request.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: Request): Promise<string> {
    const ip = req.ip ?? 'unknown-ip';
    const body = req.body as Record<string, unknown> | undefined;

    // inviteeEmail on a booking, guestEmail on a "request a time" submission.
    const candidate = body?.inviteeEmail ?? body?.guestEmail;
    const email =
      typeof candidate === 'string' && candidate.length > 0
        ? candidate.trim().toLowerCase()
        : null;

    return Promise.resolve(email ? `${ip}|${email}` : ip);
  }
}
