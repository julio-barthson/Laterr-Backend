import { PartialType } from '@nestjs/mapped-types';

import { CreateEventTypeDto } from './event-type.dto';

/**
 * Every field optional. `questions`, when present, replaces the whole set —
 * matching how the original's editor submitted the list rather than diffing it.
 * Omit the key entirely to leave questions untouched.
 */
export class UpdateEventTypeDto extends PartialType(CreateEventTypeDto) {}
