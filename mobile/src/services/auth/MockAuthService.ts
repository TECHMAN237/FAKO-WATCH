import { MOCK_USER } from '@/data/mock';
import { User } from '@/types/models';
import { createId } from '@/utils/id';
import { AuthError, AuthService, AuthSession, VerificationHandle } from './AuthService';

/**
 * Development-only provider. It simulates SMS delivery with a fixed code so the flow can be
 * tested in Expo Go without a Firebase project. Not for production: select the Firebase
 * provider in `services/auth/index.ts` once credentials exist.
 */
// Same length as the demo sign-in code (the verify screen takes 8 digits).
const DEV_CODE = '12345678';
const CODE_TTL_MS = 5 * 60 * 1000;

interface PendingVerification {
  phoneNumber: string;
  code: string;
  expiresAt: number;
  attempts: number;
}

export class MockAuthService implements AuthService {
  readonly providerName = 'mock';

  devHintFor(): string {
    return `Offline development mode: use code ${DEV_CODE}. Nothing is sent to the server's sign-in.`;
  }

  private pending = new Map<string, PendingVerification>();

  async sendVerificationCode(phoneNumber: string): Promise<VerificationHandle> {
    await wait(700);
    if (!/^\+\d{8,15}$/.test(phoneNumber)) {
      throw new AuthError('invalid_phone', 'Enter a valid phone number.');
    }
    const verificationId = createId('verif');
    this.pending.set(verificationId, {
      phoneNumber,
      code: DEV_CODE,
      expiresAt: Date.now() + CODE_TTL_MS,
      attempts: 0,
    });
    return { verificationId, phoneNumber, resendAfterSeconds: 45 };
  }

  async confirmVerificationCode(verificationId: string, code: string): Promise<{ session: AuthSession; user: User }> {
    await wait(900);
    const entry = this.pending.get(verificationId);
    if (!entry) throw new AuthError('code_expired', 'This code has expired. Request a new one.');
    if (Date.now() > entry.expiresAt) {
      this.pending.delete(verificationId);
      throw new AuthError('code_expired', 'This code has expired. Request a new one.');
    }
    entry.attempts += 1;
    if (entry.attempts > 5) {
      this.pending.delete(verificationId);
      throw new AuthError('too_many_requests', 'Too many attempts. Request a new code.');
    }
    if (code !== entry.code) {
      throw new AuthError('invalid_code', 'The code you entered is not correct.');
    }
    this.pending.delete(verificationId);

    const session: AuthSession = {
      userId: MOCK_USER.id,
      phoneNumber: entry.phoneNumber,
      token: createId('tok'),
      issuedAt: new Date().toISOString(),
      provider: 'mock',
    };
    const user: User = { ...MOCK_USER, phoneNumber: entry.phoneNumber, phoneVerified: true };
    return { session, user };
  }

  async restoreSession(_session: AuthSession, _cachedUser: User | null): Promise<User | null> {
    await wait(150);
    return null; // caller falls back to the locally cached profile
  }

  async signOut(): Promise<void> {
    await wait(100);
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
