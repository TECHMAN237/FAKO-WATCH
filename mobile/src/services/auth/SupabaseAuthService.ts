import { ApiError, BackendSession, authRequest, getBackendSession, sessionFromAuthResponse, setBackendSession } from '@/services/backend/session';
import { fetchProfile, profileToUser } from '@/services/profile/ProfileService';
import { User } from '@/types/models';
import { AuthError, AuthService, AuthSession, VerificationHandle } from './AuthService';

/** Demo numbers configured on the project: no SMS, fixed code 123456 (docs/mobile-api.md §2). */
const DEMO_NUMBER = /^\+2376000000(0[1-5])$/;
const RESEND_AFTER_S = 60;

export function isDemoNumber(phone: string): boolean {
  return DEMO_NUMBER.test(phone);
}

function toAuthError(error: unknown, fallback: string): AuthError {
  if (error instanceof AuthError) return error;
  if (error instanceof ApiError) {
    if (error.isNetwork) return new AuthError('network', 'No connection. Check your internet and try again.');
    if (error.status === 429) return new AuthError('too_many_requests', 'Too many attempts. Wait a minute and try again.');
    const text = error.message.toLowerCase();
    if (text.includes('expired') || text.includes('invalid') || error.code === 'otp_expired') {
      return new AuthError('invalid_code', 'This code is not correct or has expired.');
    }
    if (text.includes('phone')) return new AuthError('invalid_phone', 'This phone number was not accepted. Check it and try again.');
    return new AuthError('unknown', error.message || fallback);
  }
  return new AuthError('unknown', fallback);
}

function toAuthSession(s: BackendSession): AuthSession {
  return {
    userId: s.userId,
    phoneNumber: s.phone,
    token: s.accessToken,
    issuedAt: new Date().toISOString(),
    provider: 'supabase',
    refreshToken: s.refreshToken,
    expiresAt: s.expiresAt,
  };
}

/** Persisted AuthSession → the shared backend session (null for old mock sessions). */
export function backendSessionFrom(session: AuthSession | null): BackendSession | null {
  if (!session || session.provider !== 'supabase' || !session.refreshToken) return null;
  return {
    accessToken: session.token,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt ?? 0,
    userId: session.userId,
    phone: session.phoneNumber,
  };
}

/** Backend session after a token refresh → the AuthSession AuthProvider persists. */
export function authSessionFrom(session: BackendSession): AuthSession {
  return toAuthSession(session);
}

/** Minimal user when the profile cannot be read right after sign-in. */
function basicUser(s: BackendSession): User {
  return {
    id: s.userId,
    phoneNumber: s.phone,
    phoneVerified: true,
    language: 'en',
    role: 'resident',
    trustedObserver: false,
    alertSubscriptions: [],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Supabase Auth phone sign-in (docs/mobile-api.md §2) with plain REST calls:
 * `POST /auth/v1/otp` sends the code, `POST /auth/v1/verify` returns the session.
 * The first sign-in creates the citizen account, its profile, and links the phone's reporter.
 */
export class SupabaseAuthService implements AuthService {
  readonly providerName = 'supabase';

  devHintFor(phoneNumber: string): string | undefined {
    if (isDemoNumber(phoneNumber)) return 'Demo number: the code is 123456.';
    return 'Codes go through a test SMS gateway during the hackathon and may not reach this phone. To test, use a demo number (+237 600 000 001 to 005) with the code 123456.';
  }

  async sendVerificationCode(phoneNumber: string): Promise<VerificationHandle> {
    if (!/^\+\d{8,15}$/.test(phoneNumber)) throw new AuthError('invalid_phone', 'Enter a valid phone number.');
    try {
      await authRequest('/otp', { phone: phoneNumber, channel: 'sms' });
    } catch (error) {
      throw toAuthError(error, 'Could not send the code. Try again.');
    }
    return { verificationId: phoneNumber, phoneNumber, resendAfterSeconds: RESEND_AFTER_S };
  }

  async confirmVerificationCode(verificationId: string, code: string): Promise<{ session: AuthSession; user: User }> {
    let session: BackendSession;
    try {
      const body = await authRequest('/verify', { type: 'sms', phone: verificationId, token: code });
      session = sessionFromAuthResponse(body, verificationId);
    } catch (error) {
      throw toAuthError(error, 'Verification failed. Try again.');
    }
    setBackendSession(session);
    let user: User;
    try {
      user = profileToUser(await fetchProfile(), session.phone);
    } catch (error) {
      console.warn('[auth] profile not loaded after sign-in', error);
      user = basicUser(session);
    }
    return { session: toAuthSession(session), user };
  }

  async restoreSession(session: AuthSession, cachedUser: User | null): Promise<User | null> {
    const backend = backendSessionFrom(session);
    if (!backend) {
      // Saved by the old mock sign-in: there is no server session behind it.
      throw new AuthError('session_expired', 'Please sign in again.');
    }
    setBackendSession(backend);
    try {
      const profile = await fetchProfile();
      return profileToUser(profile, getBackendSession()?.phone ?? backend.phone, cachedUser);
    } catch (error) {
      if (!getBackendSession()) throw new AuthError('session_expired', 'Your session has ended. Please sign in again.');
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setBackendSession(null);
        throw new AuthError('session_expired', 'Your session has ended. Please sign in again.');
      }
      return null; // offline or server error: keep the cached user and the session
    }
  }

  async signOut(session: AuthSession | null): Promise<void> {
    const token = getBackendSession()?.accessToken ?? (session?.provider === 'supabase' ? session.token : undefined);
    try {
      if (token) await authRequest('/logout', {}, token, 8_000);
    } catch (error) {
      console.warn('[auth] sign-out request failed (signed out on this phone anyway)', error);
    } finally {
      setBackendSession(null);
    }
  }
}
