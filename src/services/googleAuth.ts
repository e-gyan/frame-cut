import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import { auth } from './firebase.ts';

export type GoogleScopeGroup = 'basic' | 'drive' | 'youtube';

export const DRIVE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
] as const;

export const YOUTUBE_ONLY_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

export const GOOGLE_WORKSPACE_SCOPES = [
  ...YOUTUBE_ONLY_OAUTH_SCOPES,
  ...DRIVE_OAUTH_SCOPES,
] as const;

export const YOUTUBE_OAUTH_SCOPES = YOUTUBE_ONLY_OAUTH_SCOPES;

/**
 * Builds a least-privilege GoogleAuthProvider using incremental authorization:
 * - 'basic': Firebase Google identity only (profile & email) — avoids sensitive OAuth warnings on sign-in.
 * - 'drive': Adds only per-file Google Drive scope ('drive.file') with include_granted_scopes.
 * - 'youtube': Adds YouTube Creator Studio scopes only when the user connects YouTube.
 */
function buildGoogleProvider(options?: {
  scopeGroup?: GoogleScopeGroup;
  forceConsent?: boolean;
}): GoogleAuthProvider {
  const scopeGroup = options?.scopeGroup ?? 'basic';
  const provider = new GoogleAuthProvider();

  if (scopeGroup === 'drive') {
    for (const scope of DRIVE_OAUTH_SCOPES) {
      provider.addScope(scope);
    }
  } else if (scopeGroup === 'youtube') {
    for (const scope of YOUTUBE_ONLY_OAUTH_SCOPES) {
      provider.addScope(scope);
    }
  }

  const customParams: Record<string, string> = {
    prompt: options?.forceConsent ? 'select_account consent' : 'select_account',
  };
  if (scopeGroup !== 'basic') {
    customParams.include_granted_scopes = 'true';
  }
  provider.setCustomParameters(customParams);
  return provider;
}

// OAuth access token and granted scope groups are strictly cached in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedTokenExpiresAtMs = 0;
let currentAuthUser: User | null = auth.currentUser;
const grantedScopeGroups = new Set<GoogleScopeGroup>();

// Standard Google OAuth access token lifetime is 60 min; proactively refresh after 50 min
const TOKEN_MEMORY_TTL_MS = 50 * 60 * 1000;

type AuthListener = (state: {
  user: User | null;
  accessToken: string | null;
  hasDriveScope: boolean;
  hasYouTubeScope: boolean;
}) => void;
const listeners = new Set<AuthListener>();

function isTokenFresh(): boolean {
  return Boolean(cachedAccessToken) && Date.now() < cachedTokenExpiresAtMs;
}

function getSnapshot() {
  const fresh = isTokenFresh();
  return {
    user: currentAuthUser,
    accessToken: fresh ? cachedAccessToken : null,
    hasDriveScope: fresh && grantedScopeGroups.has('drive'),
    hasYouTubeScope: fresh && grantedScopeGroups.has('youtube'),
  };
}

function notifyListeners(): void {
  const snapshot = getSnapshot();
  for (const listener of listeners) {
    listener(snapshot);
  }
}

onAuthStateChanged(auth, (user) => {
  const prevUid = currentAuthUser?.uid;
  currentAuthUser = user;
  if (!user && !isSigningIn) {
    cachedAccessToken = null;
    cachedTokenExpiresAtMs = 0;
    grantedScopeGroups.clear();
  } else if (user && prevUid && user.uid !== prevUid && !isSigningIn) {
    cachedAccessToken = null;
    cachedTokenExpiresAtMs = 0;
    grantedScopeGroups.clear();
  }
  notifyListeners();
});

export function subscribeGoogleAuth(listener: AuthListener): () => void {
  listeners.add(listener);
  listener(getSnapshot());
  return () => {
    listeners.delete(listener);
  };
}

export function initGoogleAuth(
  onAuthSuccess?: (user: User, accessToken: string) => void,
  onNeedsAuth?: (user: User | null) => void,
  options?: { requiredScopeGroup?: 'drive' | 'youtube' }
): () => void {
  return subscribeGoogleAuth(({ user, accessToken, hasDriveScope, hasYouTubeScope }) => {
    const scopeOk =
      options?.requiredScopeGroup === 'youtube'
        ? hasYouTubeScope
        : options?.requiredScopeGroup === 'drive'
          ? hasDriveScope
          : Boolean(accessToken);

    if (user && accessToken && scopeOk) {
      onAuthSuccess?.(user, accessToken);
      return;
    }
    if (!isSigningIn) {
      onNeedsAuth?.(user);
    }
  });
}

function formatFirebaseAuthError(err: unknown): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');

  if (code === 'auth/popup-blocked') {
    return new Error(
      'Sign-in popup was blocked by your browser. Allow popups for this site and click Sign in with Google again.'
    );
  }
  if (code === 'auth/unauthorized-domain') {
    return new Error(
      'This preview domain is not authorized in Firebase Authentication yet. Open the app from its authorized URL or add this domain in Firebase Console.'
    );
  }
  if (code === 'auth/operation-not-allowed') {
    return new Error(
      'Google Sign-In is disabled in Firebase Authentication settings. Enable Google provider in Firebase Console.'
    );
  }
  if (code === 'auth/network-request-failed') {
    return new Error('Network error during Google sign-in. Check your connection and try again.');
  }
  if (code === 'auth/user-disabled') {
    return new Error('This account has been disabled. Sign in with another Google account.');
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return new Error('auth/popup-closed-by-user');
  }
  if (/access_denied|org_internal|unverified|blocked/i.test(rawMessage)) {
    return new Error(
      'Google sign-in was restricted by workspace or app consent settings. Try another Google account or confirm your account is listed as an OAuth test user.'
    );
  }
  if (err instanceof Error) {
    return err;
  }
  return new Error('Google sign-in failed. Please try again.');
}

async function verifyTokenScopesWithBackend(accessToken: string): Promise<void> {
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: {
        'X-Google-Access-Token': accessToken,
      },
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      valid?: boolean;
      expiresInSec?: number;
      hasDriveScope?: boolean;
      hasYouTubeReadScope?: boolean;
      hasYouTubeUploadScope?: boolean;
    };
    if (data.valid) {
      if (typeof data.expiresInSec === 'number' && data.expiresInSec > 30) {
        cachedTokenExpiresAtMs = Date.now() + (data.expiresInSec - 30) * 1000;
      }
      if (data.hasDriveScope) grantedScopeGroups.add('drive');
      if (data.hasYouTubeReadScope || data.hasYouTubeUploadScope) {
        grantedScopeGroups.add('youtube');
      }
      notifyListeners();
    }
  } catch {
    // Non-fatal: client-side scope tracking remains authoritative if offline
  }
}

export async function signInWithGoogleAccount(options?: {
  scopeGroup?: GoogleScopeGroup;
  forceConsent?: boolean;
}): Promise<{ user: User; accessToken: string }> {
  const scopeGroup = options?.scopeGroup ?? 'basic';
  try {
    isSigningIn = true;
    const provider = buildGoogleProvider({
      scopeGroup,
      forceConsent: options?.forceConsent === true,
    });
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || '';

    if (scopeGroup !== 'basic' && !token) {
      throw new Error(
        'Google sign-in completed, but permission was not returned. Please try again and approve the requested access.'
      );
    }

    const prevUid = currentAuthUser?.uid;
    if (prevUid && prevUid !== result.user.uid) {
      grantedScopeGroups.clear();
    }

    currentAuthUser = result.user;
    if (token) {
      cachedAccessToken = token;
      cachedTokenExpiresAtMs = Date.now() + TOKEN_MEMORY_TTL_MS;
    }
    grantedScopeGroups.add('basic');
    if (scopeGroup === 'drive' && token) grantedScopeGroups.add('drive');
    if (scopeGroup === 'youtube' && token) grantedScopeGroups.add('youtube');

    notifyListeners();

    if (token && scopeGroup !== 'basic') {
      void verifyTokenScopesWithBackend(token);
    }

    return { user: result.user, accessToken: token };
  } catch (err) {
    throw formatFirebaseAuthError(err);
  } finally {
    isSigningIn = false;
  }
}

export async function ensureGoogleAccessToken(options?: {
  scopeGroup?: 'drive' | 'youtube';
  forceConsent?: boolean;
}): Promise<{ user: User; accessToken: string }> {
  const targetGroup = options?.scopeGroup ?? 'drive';
  if (
    currentAuthUser &&
    isTokenFresh() &&
    cachedAccessToken &&
    grantedScopeGroups.has(targetGroup) &&
    !options?.forceConsent
  ) {
    return { user: currentAuthUser, accessToken: cachedAccessToken };
  }
  return signInWithGoogleAccount({
    scopeGroup: targetGroup,
    forceConsent: options?.forceConsent,
  });
}

export function getGoogleAccessToken(requiredScopeGroup?: 'drive' | 'youtube'): string | null {
  if (!isTokenFresh() || !cachedAccessToken) return null;
  if (requiredScopeGroup && !grantedScopeGroups.has(requiredScopeGroup)) return null;
  return cachedAccessToken;
}

export function clearGoogleAccessToken(): void {
  cachedAccessToken = null;
  cachedTokenExpiresAtMs = 0;
  grantedScopeGroups.clear();
  notifyListeners();
}

export async function signOutGoogleAccount(): Promise<void> {
  cachedAccessToken = null;
  cachedTokenExpiresAtMs = 0;
  currentAuthUser = null;
  grantedScopeGroups.clear();
  await auth.signOut();
  notifyListeners();
}

// Scoped YouTube Creator Studio helpers
export const signInWithYouTube = (options?: { forceConsent?: boolean }) =>
  signInWithGoogleAccount({
    scopeGroup: 'youtube',
    forceConsent: options?.forceConsent === true,
  });

export const getYouTubeAccessToken = () => getGoogleAccessToken('youtube');
export const clearYouTubeAccessToken = clearGoogleAccessToken;
export const signOutYouTube = signOutGoogleAccount;
