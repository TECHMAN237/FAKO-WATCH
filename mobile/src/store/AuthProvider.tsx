import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AuthSession, VerificationHandle, getAuthService } from '@/services/auth';
import { localStore } from '@/services/storage/localStore';
import { secureStore } from '@/services/storage/secureStore';
import { SECURE_KEYS, STORAGE_KEYS } from '@/services/storage/keys';
import { User } from '@/types/models';

export type AuthStatus = 'loading' | 'onboarding' | 'signed_out' | 'signed_in';

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  session: AuthSession | null;
  pendingVerification: VerificationHandle | null;
  devHint?: string;
  completeOnboarding: () => Promise<void>;
  resetOnboarding: () => Promise<void>;
  sendCode: (phoneNumber: string) => Promise<VerificationHandle>;
  resendCode: () => Promise<VerificationHandle>;
  confirmCode: (code: string) => Promise<void>;
  clearPendingVerification: () => void;
  updateProfile: (patch: Partial<User>) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const auth = useMemo(() => getAuthService(), []);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [pendingVerification, setPendingVerification] = useState<VerificationHandle | null>(null);

  // Restore persisted state on launch.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [onboardingDone, cachedUser, rawSession] = await Promise.all([
        localStore.get<boolean>(STORAGE_KEYS.onboardingDone),
        localStore.get<User>(STORAGE_KEYS.user),
        secureStore.get(SECURE_KEYS.session),
      ]);
      if (cancelled) return;

      let restoredSession: AuthSession | null = null;
      if (rawSession) {
        try {
          restoredSession = JSON.parse(rawSession) as AuthSession;
        } catch {
          restoredSession = null;
        }
      }

      if (restoredSession && cachedUser) {
        const remoteUser = await auth.restoreSession(restoredSession).catch(() => null);
        if (cancelled) return;
        const restored = remoteUser ?? cachedUser;
        setSession(restoredSession);
        // Profiles cached before Pidgin was removed fall back to English.
        setUser(restored.language === 'en' || restored.language === 'fr' ? restored : { ...restored, language: 'en' });
        setStatus('signed_in');
        return;
      }
      setStatus(onboardingDone ? 'signed_out' : 'onboarding');
    })();
    return () => {
      cancelled = true;
    };
  }, [auth]);

  const completeOnboarding = useCallback(async () => {
    await localStore.set(STORAGE_KEYS.onboardingDone, true);
    setStatus((s) => (s === 'onboarding' ? 'signed_out' : s));
  }, []);

  const resetOnboarding = useCallback(async () => {
    await localStore.remove(STORAGE_KEYS.onboardingDone);
  }, []);

  const sendCode = useCallback(
    async (phoneNumber: string) => {
      const handle = await auth.sendVerificationCode(phoneNumber);
      setPendingVerification(handle);
      return handle;
    },
    [auth],
  );

  const resendCode = useCallback(async () => {
    if (!pendingVerification) throw new Error('No verification in progress');
    const handle = await auth.sendVerificationCode(pendingVerification.phoneNumber);
    setPendingVerification(handle);
    return handle;
  }, [auth, pendingVerification]);

  const confirmCode = useCallback(
    async (code: string) => {
      if (!pendingVerification) throw new Error('No verification in progress');
      const result = await auth.confirmVerificationCode(pendingVerification.verificationId, code);
      await Promise.all([
        secureStore.set(SECURE_KEYS.session, JSON.stringify(result.session)),
        localStore.set(STORAGE_KEYS.user, result.user),
        localStore.set(STORAGE_KEYS.onboardingDone, true),
      ]);
      setSession(result.session);
      setUser(result.user);
      setPendingVerification(null);
      setStatus('signed_in');
    },
    [auth, pendingVerification],
  );

  const clearPendingVerification = useCallback(() => setPendingVerification(null), []);

  const updateProfile = useCallback(async (patch: Partial<User>) => {
    setUser((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      void localStore.set(STORAGE_KEYS.user, next);
      return next;
    });
  }, []);

  const signOut = useCallback(async () => {
    await auth.signOut(session);
    await Promise.all([secureStore.remove(SECURE_KEYS.session), localStore.remove(STORAGE_KEYS.user)]);
    setSession(null);
    setUser(null);
    setPendingVerification(null);
    setStatus('signed_out');
  }, [auth, session]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      session,
      pendingVerification,
      devHint: auth.devHint,
      completeOnboarding,
      resetOnboarding,
      sendCode,
      resendCode,
      confirmCode,
      clearPendingVerification,
      updateProfile,
      signOut,
    }),
    [
      status,
      user,
      session,
      pendingVerification,
      auth.devHint,
      completeOnboarding,
      resetOnboarding,
      sendCode,
      resendCode,
      confirmCode,
      clearPendingVerification,
      updateProfile,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
