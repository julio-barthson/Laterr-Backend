import { ConflictException, Injectable } from '@nestjs/common';

import { mutateOwned, requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateEventTypeDto,
  EventQuestionDto,
} from './dto/event-type.dto';
import type { UpdateEventTypeDto } from './dto/update-event-type.dto';

/** Postgres unique-violation. Prisma surfaces it as P2002. */
const UNIQUE_VIOLATION = 'P2002';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === UNIQUE_VIOLATION
  );
}

@Injectable()
export class EventTypesService {
  constructor(private readonly prisma: PrismaService) {}

  list(actorId: string) {
    return this.prisma.eventType.findMany({
      where: { ownerId: actorId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(actorId: string, id: string) {
    const eventType = await this.prisma.eventType.findFirst({
      // Scoped by owner, not just id. The original matched on id alone and let
      // RLS reject other people's rows.
      where: { id, ownerId: actorId },
      include: { questions: { orderBy: { position: 'asc' } } },
    });

    return requireFound(eventType, 'Event type');
  }

  async create(actorId: string, dto: CreateEventTypeDto) {
    // Destructured rather than field-mapped: the DTO's remaining keys match the
    // Prisma column names exactly, and a helper taking Partial<> would widen
    // every required field to optional.
    const { questions, ...scalars } = dto;

    try {
      return await this.prisma.eventType.create({
        data: {
          ...scalars,
          ownerId: actorId,
          questions: questions?.length
            ? { create: questions.map((q) => this.questionData(q, actorId)) }
            : undefined,
        },
        include: { questions: { orderBy: { position: 'asc' } } },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'You already have an event type with that URL',
        );
      }

      throw error;
    }
  }

  async update(actorId: string, id: string, dto: UpdateEventTypeDto) {
    // Prove ownership before touching anything. `updateMany` cannot be combined
    // with a nested question write, so the check has to be explicit here.
    await this.assertOwned(actorId, id);

    const { questions, ...scalars } = dto;

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.eventType.update({
          where: { id },
          data: scalars,
        });

        // Present-but-empty clears the set; absent leaves it alone.
        if (questions !== undefined) {
          await tx.eventQuestion.deleteMany({ where: { eventTypeId: id } });

          if (questions.length > 0) {
            await tx.eventQuestion.createMany({
              data: questions.map((q) => ({
                ...this.questionData(q, actorId),
                eventTypeId: id,
              })),
            });
          }
        }

        return tx.eventType.findUniqueOrThrow({
          where: { id },
          include: { questions: { orderBy: { position: 'asc' } } },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'You already have an event type with that URL',
        );
      }

      throw error;
    }
  }

  async remove(actorId: string, id: string) {
    await mutateOwned(
      () =>
        this.prisma.eventType.deleteMany({ where: { id, ownerId: actorId } }),
      'Event type',
    );
  }

  /** Toggle without sending the whole record back. */
  async setActive(actorId: string, id: string, isActive: boolean) {
    await mutateOwned(
      () =>
        this.prisma.eventType.updateMany({
          where: { id, ownerId: actorId },
          data: { isActive },
        }),
      'Event type',
    );

    return this.findOne(actorId, id);
  }

  private async assertOwned(actorId: string, id: string): Promise<void> {
    const owned = await this.prisma.eventType.findFirst({
      where: { id, ownerId: actorId },
      select: { id: true },
    });

    requireFound(owned, 'Event type');
  }

  private questionData(question: EventQuestionDto, actorId: string) {
    return {
      ownerId: actorId,
      label: question.label,
      qtype: question.qtype,
      // Options only mean anything for a select; storing them on other types
      // would leak stale choices into the booking form if the type changes.
      options:
        question.qtype === 'select' && question.options?.length
          ? question.options
          : undefined,
      isRequired: question.isRequired,
      position: question.position,
    };
  }
}
