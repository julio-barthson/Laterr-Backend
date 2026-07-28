import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/**
 * Validate against the runtime's own IANA tz database.
 *
 * A regex cannot do this — "America/Nowhere" matches any sane pattern but
 * throws inside Intl.DateTimeFormat. Stored unchecked, an invalid zone would
 * not surface until the availability engine tried to compute slots, far from
 * the request that set it.
 */
export function isValidTimezone(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function IsTimezone(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isTimezone',
      target: object.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) => isValidTimezone(value),
        defaultMessage: (args: ValidationArguments) =>
          `${args.property} must be a valid IANA timezone, e.g. Europe/London`,
      },
    });
  };
}
