import { AuthService } from './AuthService';
import { MockAuthService } from './MockAuthService';

/**
 * Provider selection. Switch to 'firebase' once `FirebaseAuthService` is implemented
 * (see docs in AuthService.ts). Keeping this in one place means no screen imports a provider.
 */
export type AuthProvider = 'mock' | 'firebase';

export const AUTH_PROVIDER: AuthProvider = 'mock';

let instance: AuthService | null = null;

export function getAuthService(): AuthService {
  if (instance) return instance;
  switch (AUTH_PROVIDER) {
    case 'firebase':
      throw new Error('FirebaseAuthService is not configured yet. Implement it and register it here.');
    case 'mock':
    default:
      instance = new MockAuthService();
      return instance;
  }
}

export * from './AuthService';
