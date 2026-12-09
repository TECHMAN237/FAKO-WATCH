import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { registerPushDeviceAsync, unregisterPushDeviceAsync } from '@/services/alerts/notifications';
import { AuthError, AuthSession, VerificationHandle, getAuthService } from '@/services/auth';
import { authSessionFrom } from '@/services/auth/SupabaseAuthService';
import { getBackendSession, onBackendSessionChange } from '@/services/backend/session';
import { ProfilePatch, profileToUser, saveProfile, uploadAvatar } from '@/services/profile/ProfileService';
import { localStore } from '@/services/storage/localStore';
import { secureStore } from '@/services/storage/secureStore';
import { SECURE_KEYS, STORAGE_KEYS } from '@/services/storage/keys';
import { User } from '@/types/models';

export type AuthStatus = 'loading' | 'onboarding' | 'signed_out' | 'signed_in';

/** The phone's language (en or fr) for a device registered without an account. */
function deviceLanguage(): 'en' | 'fr' {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('fr') ? 'fr' : 'en';
  } catch {
    return 'en';
  }
}

/** Fields of the profile edited in the app. `photoUri` is a local file picked by the user. */
export type ProfileUpdate = Partial<Pick<User, 'fullName' | 'zoneId' | 'locationLabel' | 'language' | 'alertSubscriptions' | 'photoUri'>> & {
  photoMimeType?: string | null;
  photoFileName?: string | null;
};

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  session: AuthSession | null;
  pendingVerification: VerificationHandle | null;
  devHint?: string;
  /** Shown on the sign-in screen once, e.g. after an expired session. */
  signInNotice: string | null;
  completeOnboarding: () => Promise<void>;
  resetOnboarding: () => Promise<void>;
  sendCode: (phoneNumber: string) => Promise<VerificationHandle>;
  resendCode: () => Promise<VerificationHandle>;
  confirmCode: (code: string) => Promise<void>;
  clearPendingVerification: () => void;
  /** Saves locally and, when signed in, on the server (`upsert-profile`). Throws if the server refuses. */
  updateProfile: (patch: ProfileUpdate) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toServerPatch(patch: ProfileUpdate): ProfilePatch {
  const out: ProfilePatch = {};
  if (patch.fullName !== undefined) out.displayName = patch.fullName;
  if (patch.language !== undefined) out.preferredLanguage = patch.language;
  if (patch.zoneId !== undefined) out.homeNeighbourhood = patch.zoneId;
  if (patch.alertSubscriptions !== undefined) out.alertZones = patch.alertSubscriptions;
  return out;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const auth = useMemo(() => getAuthService(), []);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [pendingVerification, setPendingVerification] = useState<VerificationHandle | null>(null);
  const [signInNotice, setSignInNotice] = useState<string | null>(null);
  const statusRef = useRef<AuthStatus>('loading');
  const userRef = useRef<User | null>(null);
  useEffect(() => {
    statusRef.current = status;
    userRef.current = user;
  }, [status, user]);
  /** True during a voluntary sign-out, so clearing the session is not reported as "expired". */
  const signingOutRef = useRef(false);

  const clearLocalSession = useCallback(async (notice: string | null) => {
    await Promise.all([secureStore.remove(SECURE_KEYS.session), localStore.remove(STORAGE_KEYS.user)]);
    setSession(null);
    setUser(null);
    setPendingVerification(null);
    setSignInNotice(notice);
    setStatus('signed_out');
  }, []);

  const saveUser = useCallback((next: User) => {
    setUser(next);
    void localStore.set(STORAGE_KEYS.user, next);
  }, []);

  // Persist refreshed tokens; a refresh token the server refused means the session is over.
  useEffect(
    () =>
      onBackendSessionChange((next) => {
        if (next) {
          const persisted = authSessionFrom(next);
          setSession(persisted);
          void secureStore.set(SECURE_KEYS.session, JSON.stringify(persisted));
        } else if (statusRef.current === 'signed_in' && auth.providerName === 'supabase' && !signingOutRef.current) {
          void clearLocalSession('Your session has ended. Please sign in again.');
        }
      }),
    [auth, clearLocalSession],
  );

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
        // Profiles cached before Pidgin was removed fall back to English.
        const cached: User = cachedUser.language === 'en' || cachedUser.language === 'fr' ? cachedUser : { ...cachedUser, language: 'en' };
        try {
          const remoteUser = await auth.restoreSession(restoredSession, cached);
          if (cancelled) return;
          setSession(restoredSession);
          saveUser(remoteUser ?? cached);
          setStatus('signed_in');
        } catch (error) {
          if (cancelled) return;
          const notice = error instanceof AuthError && error.code === 'session_expired'
            ? restoredSession.provider === 'supabase'
              ? 'Your session has ended. Please sign in again.'
              : 'Fako Watch now uses a real sign-in. Please sign in again with your phone number.'
            : null;
          await clearLocalSession(notice);
        }
        return;
      }
      setStatus(onboardingDone ? 'signed_out' : 'onboarding');
    })();
    return () => {
      cancelled = true;
    };
  }, [auth, clearLocalSession, saveUser]);

  // Register this phone for push (skipped where push cannot work): after sign-in or restore with the account, and
  // when signed out without one — every phone receives every danger alert.
  const userId = user?.id;
  const userLanguage = user?.language;
  const userZone = user?.zoneId;
  useEffect(() => {
    if (status === 'signed_in') {
      if (!userId || !getBackendSession()) return;
      void registerPushDeviceAsync(userLanguage ?? 'en', userZone);
    } else if (status === 'signed_out') {
      void registerPushDeviceAsync(deviceLanguage());
    }
  }, [status, userId, userLanguage, userZone]);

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
      setSignInNotice(null);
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
      setSignInNotice(null);
      setStatus('signed_in');
    },
    [auth, pendingVerification],
  );

  const clearPendingVerification = useCallback(() => setPendingVerification(null), []);

  const updateProfile = useCallback(
    async (patch: ProfileUpdate) => {
      const before = userRef.current;
      if (!before) return;
      const { photoMimeType, photoFileName, ...fields } = patch;
      // Show the change at once; undo it if the server refuses.
      saveUser({ ...before, ...fields });

      if (!getBackendSession()) return; // mock provider: local only
      try {
        const serverPatch = toServerPatch(fields);
        let profile = Object.keys(serverPatch).length ? await saveProfile(serverPatch) : null;
        if (fields.photoUri) profile = await uploadAvatar(fields.photoUri, photoMimeType, photoFileName);
        if (profile) {
          const latest = userRef.current ?? before;
          const next = profileToUser(profile, latest.phoneNumber, { ...latest, ...fields });
          // Keep the local photo when the server did not return a URL (yet).
          saveUser(fields.photoUri && !profile.avatarUrl ? { ...next, photoUri: fields.photoUri } : next);
        }
      } catch (error) {
        saveUser(before);
        throw error;
      }
    },
    [saveUser],
  );

  const signOut = useCallback(async () => {
    signingOutRef.current = true;
    try {
      await unregisterPushDeviceAsync();
      await auth.signOut(session);
      await clearLocalSession(null);
    } finally {
      signingOutRef.current = false;
    }
  }, [auth, session, clearLocalSession]);

  const devHint = pendingVerification ? auth.devHintFor?.(pendingVerification.phoneNumber) : undefined;

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      session,
      pendingVerification,
      devHint,
      signInNotice,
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
      devHint,
      signInNotice,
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
