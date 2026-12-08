import { User } from '@/types/models';

/**
 * Phone-number-only authentication contract.
 *
 * The UI only talks to this interface. `SupabaseAuthService` (default) signs in with Supabase
 * Auth phone codes; `MockAuthService` is the offline development provider.
 */
export interface AuthSession {
  userId: string;
  phoneNumber: string;
  /** Access token (Supabase JWT, or a fake token for the mock provider). */
  token: string;
  issuedAt: string;
  /** 'supabase' sessions carry a refresh token. Sessions without it came from the old mock sign-in. */
  provider?: 'supabase' | 'mock';
  refreshToken?: string;
  /** Access token expiry, seconds since 1970. */
  expiresAt?: number;
}

export interface VerificationHandle {
  /** Opaque id returned by the provider after an SMS code was sent. */
  verificationId: string;
  phoneNumber: string;
  /** Seconds before the code can be re-sent. */
  resendAfterSeconds: number;
}

export type AuthErrorCode =
  | 'invalid_phone'
  | 'invalid_code'
  | 'code_expired'
  | 'too_many_requests'
  | 'network'
  | 'session_expired'
  | 'unknown';

export class AuthError extends Error {
  constructor(public code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface AuthService {
  /** Human-readable name of the provider, used for diagnostics only. */
  readonly providerName: string;
  /** Sends a 6-digit SMS code to the E.164 phone number. */
  sendVerificationCode(phoneNumber: string): Promise<VerificationHandle>;
  /** Confirms the code and returns a session + user profile. */
  confirmVerificationCode(verificationId: string, code: string): Promise<{ session: AuthSession; user: User }>;
  /**
   * Restores a previously persisted session. Returns the fresh user, or null when the server cannot
   * be reached (the caller keeps the cached user). Throws AuthError('session_expired') when the
   * session is no longer valid and the user must sign in again.
   */
  restoreSession(session: AuthSession, cachedUser: User | null): Promise<User | null>;
  signOut(session: AuthSession | null): Promise<void>;
  /** Optional hint the OTP screen shows for this phone number (demo numbers, test SMS gateway). */
  devHintFor?(phoneNumber: string): string | undefined;
}
