import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { BookingMailService } from './booking-mail.service';

/** Bookings examined per sweep. Bounds the work when a backlog builds up. */
const BATCH_SIZE = 100;

@Injectable()
export class BookingRemindersService {
  private readonly logger = new Logger(BookingRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly bookingMail: BookingMailService,
  ) {}

  private get leadMinutes(): number {
    return this.config.get('BOOKING_REMINDER_LEAD_MINUTES', { infer: true });
  }

  private get enabled(): boolean {
    return this.config.get('BOOKING_REMINDERS_ENABLED', { infer: true });
  }

  /**
   * Every five minutes rather than every minute: the reminder lead is measured
   * in hours, so five minutes of imprecision is invisible to the recipient and
   * costs a twelfth of the queries.
   */
  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'booking-reminders' })
  async sweep(): Promise<void> {
    if (!this.enabled) return;

    try {
      const sent = await this.sendDueReminders();

      if (sent > 0) {
        this.logger.log(`Sent ${sent} booking reminder(s)`);
      }
    } catch (error) {
      // A throw out of a cron handler is an unhandled rejection. The next
      // sweep is five minutes away and the claim is reverted on failure, so
      // swallowing here costs nothing but a delay.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Reminder sweep failed: ${message}`);
    }
  }

  async sendDueReminders(now = new Date()): Promise<number> {
    const lead = this.leadMinutes;
    const dueBy = new Date(now.getTime() + lead * 60_000);

    const candidates = await this.prisma.booking.findMany({
      where: {
        reminderSentAt: null,
        status: { not: 'cancelled' },
        // Inside the reminder window but not yet started. Without the lower
        // bound, every past booking that never got one would be mailed the
        // first time this ran.
        startsAt: { gt: now, lte: dueBy },
      },
      select: { id: true, startsAt: true, createdAt: true },
      orderBy: { startsAt: 'asc' },
      take: BATCH_SIZE,
    });

    let sent = 0;

    for (const booking of candidates) {
      // Booked after the reminder point had already passed — they received a
      // confirmation moments ago, so a "reminder" would just be a duplicate.
      if (
        booking.createdAt.getTime() >
        booking.startsAt.getTime() - lead * 60_000
      ) {
        await this.markSkipped(booking.id);
        continue;
      }

      if (!(await this.claim(booking.id, now))) continue;

      const delivered = await this.bookingMail.sendBookingReminder(
        booking.id,
        describeLead(lead),
      );

      if (delivered) {
        sent += 1;
      } else {
        // Hand the booking back so the next sweep can try again. Leaving the
        // claim in place would record a reminder that never arrived.
        await this.release(booking.id);
      }
    }

    return sent;
  }

  /**
   * Take exclusive ownership of one reminder.
   *
   * The `reminderSentAt: null` in the WHERE clause is the whole mechanism: the
   * update is atomic, so if two instances sweep at once exactly one sees a
   * count of 1 and the other sees 0. That is what makes this safe to run on
   * more than one instance without a lock or a leader election.
   */
  private async claim(bookingId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.booking.updateMany({
      where: { id: bookingId, reminderSentAt: null },
      data: { reminderSentAt: now },
    });

    return count === 1;
  }

  private async release(bookingId: string): Promise<void> {
    await this.prisma.booking.updateMany({
      where: { id: bookingId },
      data: { reminderSentAt: null },
    });
  }

  /**
   * Mark a booking as needing no reminder.
   *
   * Stamping the column is what stops the same booking being reconsidered on
   * every sweep for the rest of its life. It records "nothing more to do here",
   * which for this column is indistinguishable from having sent one — and the
   * distinction has no consumer.
   */
  private async markSkipped(bookingId: string): Promise<void> {
    await this.prisma.booking.updateMany({
      where: { id: bookingId, reminderSentAt: null },
      data: { reminderSentAt: new Date() },
    });
  }
}

/** "in 24 hours", "in 1 hour", "in 30 minutes" — reads naturally in a subject. */
export function describeLead(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? 'in 24 hours' : `in ${days} days`;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? 'in 1 hour' : `in ${hours} hours`;
  }

  return `in ${minutes} minutes`;
}
