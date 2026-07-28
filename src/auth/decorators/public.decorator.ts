import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Opt a route out of JwtAuthGuard.
 *
 * Authentication is global and deny-by-default: a new controller is protected
 * unless someone deliberately marks it otherwise. That is the safer direction
 * for this port, because forgetting to add a guard now leaks data that RLS used
 * to protect regardless.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
