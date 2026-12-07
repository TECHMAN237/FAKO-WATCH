import { User } from '@/types/models';

/**
 * Phone-number-only authentication contract.
 *
 * The UI only talks to this interface. A Firebase implementation
 * (firebase/auth `signInWithPhoneNumber` + `confirmationResult.confirm`) can be dropped in
 * by implementing this interface and selecting it in `services/auth/index.ts`.
 */
export interface AuthSession {
  userId: string;
  phoneNumber: string;
  token: string;
  issuedAt: string;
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
  /** Restores a previously persisted session, if still valid. */
  restoreSession(session: AuthSession): Promise<User | null>;
  signOut(session: AuthSession | null): Promise<void>;
  /** Optional dev helper: a hint the OTP screen may show when the provider is a mock. */
  devHint?: string;
}
