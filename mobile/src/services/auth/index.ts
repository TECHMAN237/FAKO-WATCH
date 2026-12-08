import { AuthService } from './AuthService';
import { MockAuthService } from './MockAuthService';
import { SupabaseAuthService } from './SupabaseAuthService';

/**
 * Provider selection. Defaults to Supabase Auth phone sign-in (docs/mobile-api.md §2), which every
 * signed-in feature needs (profile, My Reports status, Messages, push). Set
 * EXPO_PUBLIC_AUTH_BACKEND=mock in `.env` (then restart Expo) for the offline development sign-in.
 */
export type AuthProvider = 'mock' | 'supabase';

export const AUTH_PROVIDER: AuthProvider = process.env.EXPO_PUBLIC_AUTH_BACKEND === 'mock' ? 'mock' : 'supabase';

let instance: AuthService | null = null;

export function getAuthService(): AuthService {
  if (!instance) instance = AUTH_PROVIDER === 'mock' ? new MockAuthService() : new SupabaseAuthService();
  return instance;
}

export * from './AuthService';
