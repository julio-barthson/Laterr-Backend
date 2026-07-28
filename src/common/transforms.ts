import type { TransformFnParams } from 'class-transformer';

/**
 * class-transformer types `value` as `any`, so inline arrow functions in DTOs
 * trip @typescript-eslint/no-unsafe-return. These wrappers narrow it once.
 *
 * Non-string input is passed through untouched so the paired @IsString /
 * @IsEmail decorator produces the validation error, rather than a transform
 * coercing bad input into something that looks valid.
 */
export function trim({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export function trimLower({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}
