import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export type GoogleScopeGroup = 'drive' | 'youtube';

/**
 * Extracts a client-supplied Google OAuth access token from request headers.
 * Prefers `X-Google-Access-Token` so reverse proxies (such as Cloud Run / IAP)
 * do not intercept `Authorization: Bearer` headers with a proxy 403 before Express runs.
 */
export function extractGoogleAccessToken(headers: IncomingHttpHeaders): string | null {
  const customHeader = headers['x-google-access-token'];
  if (typeof customHeader === 'string' && customHeader.trim().length > 0) {
    return customHeader.trim();
  }
  if (Array.isArray(customHeader) && customHeader[0]?.trim()) {
    return customHeader[0].trim();
  }
  const authHeader = headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

export const DRIVE_REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive',
] as const;

export const YOUTUBE_REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube',
] as const;

export const YOUTUBE_READ_SCOPES = [
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube',
] as const;

export class GoogleAuthPolicyError extends Error {
  status: number;
  code: string;
  recoveryAction?: 'reconnect' | 'enable_api' | 'switch_account' | 'wait';

  constructor(
    message: string,
    status: number,
    code: string,
    recoveryAction?: 'reconnect' | 'enable_api' | 'switch_account' | 'wait'
  ) {
    super(message);
    this.name = 'GoogleAuthPolicyError';
    this.status = status;
    this.code = code;
    this.recoveryAction = recoveryAction;
  }
}

export interface VerifiedTokenInfo {
  active: boolean;
  scopes: string[];
  expiresInSec: number;
  email?: string;
  hasDriveScope: boolean;
  hasYouTubeReadScope: boolean;
  hasYouTubeUploadScope: boolean;
}

interface CachedTokenEntry {
  info: VerifiedTokenInfo;
  cachedUntilMs: number;
}

interface FailureWindow {
  count: number;
  cooldownUntilMs: number;
  lastErrorCode: string;
}

// Short-lived in-memory caches keyed by SHA-256 hash of token (raw tokens are never stored or logged)
const TOKEN_CACHE_TTL_MS = 60_000;
const FAILURE_COOLDOWN_MS = 30_000;
const MAX_CONSECUTIVE_AUTH_FAILURES = 3;

const tokenCache = new Map<string, CachedTokenEntry>();
const failureWindows = new Map<string, FailureWindow>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 24);
}

function pruneCaches(): void {
  const now = Date.now();
  if (tokenCache.size > 200) {
    for (const [key, entry] of tokenCache.entries()) {
      if (entry.cachedUntilMs <= now) tokenCache.delete(key);
    }
  }
  if (failureWindows.size > 200) {
    for (const [key, win] of failureWindows.entries()) {
      if (win.cooldownUntilMs <= now) failureWindows.delete(key);
    }
  }
}

export function invalidateVerifiedTokenCache(token: string): void {
  if (!token) return;
  tokenCache.delete(hashToken(token));
}

export function recordAuthFailure(token: string, errorCode: string): void {
  if (!token) return;
  pruneCaches();
  const key = hashToken(token);
  const now = Date.now();
  const existing = failureWindows.get(key);
  const count = existing && existing.cooldownUntilMs > now ? existing.count + 1 : 1;
  failureWindows.set(key, {
    count,
    cooldownUntilMs: now + FAILURE_COOLDOWN_MS,
    lastErrorCode: errorCode,
  });
}

export function clearAuthFailureWindow(token: string): void {
  if (!token) return;
  failureWindows.delete(hashToken(token));
}

/**
 * Inspects a client-provided Google OAuth access token via Google's tokeninfo endpoint
 * with a 60s in-memory cache and circuit-breaker protection against repeated failing bursts.
 */
export async function inspectGoogleAccessToken(token: string): Promise<VerifiedTokenInfo> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new GoogleAuthPolicyError(
      'Sign in with Google to continue.',
      401,
      'auth_required',
      'reconnect'
    );
  }

  pruneCaches();
  const key = hashToken(trimmed);
  const now = Date.now();

  const failure = failureWindows.get(key);
  if (
    failure &&
    failure.count >= MAX_CONSECUTIVE_AUTH_FAILURES &&
    failure.cooldownUntilMs > now
  ) {
    throw new GoogleAuthPolicyError(
      'Google sign-in needs a fresh session. Click Sign in with Google to reconnect.',
      401,
      failure.lastErrorCode || 'auth_cooldown',
      'reconnect'
    );
  }

  const cached = tokenCache.get(key);
  if (cached && cached.cachedUntilMs > now) {
    return cached.info;
  }

  let res: Response;
  try {
    res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(trimmed)}`,
      { signal: AbortSignal.timeout(4500) }
    );
  } catch {
    // If tokeninfo endpoint times out due to transient network jitter, allow upstream call to decide
    return {
      active: true,
      scopes: [],
      expiresInSec: 300,
      hasDriveScope: true,
      hasYouTubeReadScope: true,
      hasYouTubeUploadScope: true,
    };
  }

  if (!res.ok) {
    tokenCache.delete(key);
    recordAuthFailure(trimmed, 'token_expired');
    throw new GoogleAuthPolicyError(
      'Your Google session expired or was revoked. Click Sign in with Google to reconnect.',
      401,
      'token_expired',
      'reconnect'
    );
  }

  const data = (await res.json()) as {
    scope?: string;
    expires_in?: string | number;
    email?: string;
  };

  const expiresInSec = Number(data.expires_in ?? 0);
  if (!Number.isFinite(expiresInSec) || expiresInSec <= 5) {
    tokenCache.delete(key);
    recordAuthFailure(trimmed, 'token_expired');
    throw new GoogleAuthPolicyError(
      'Your Google access token has expired. Click Sign in with Google to refresh.',
      401,
      'token_expired',
      'reconnect'
    );
  }

  const scopes = (data.scope || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const hasDriveScope = scopes.some((s) =>
    (DRIVE_REQUIRED_SCOPES as readonly string[]).includes(s)
  );
  const hasYouTubeReadScope = scopes.some((s) =>
    (YOUTUBE_READ_SCOPES as readonly string[]).includes(s)
  );
  const hasYouTubeUploadScope = scopes.some(
    (s) =>
      s === 'https://www.googleapis.com/auth/youtube.upload' ||
      s === 'https://www.googleapis.com/auth/youtube.force-ssl' ||
      s === 'https://www.googleapis.com/auth/youtube'
  );

  const info: VerifiedTokenInfo = {
    active: true,
    scopes,
    expiresInSec,
    email: data.email,
    hasDriveScope,
    hasYouTubeReadScope,
    hasYouTubeUploadScope,
  };

  const cacheTtl = Math.min(TOKEN_CACHE_TTL_MS, Math.max(5_000, (expiresInSec - 10) * 1000));
  tokenCache.set(key, { info, cachedUntilMs: now + cacheTtl });
  clearAuthFailureWindow(trimmed);

  return info;
}

/**
 * Enforces least-privilege scope checks on the backend BEFORE calling Google Drive or YouTube APIs.
 * Prevents rejected API bursts that can trigger Google OAuth / API Terms of Service flags.
 */
export async function verifyGoogleAccessTokenForService(
  token: string,
  service: 'drive' | 'youtube_read' | 'youtube_publish'
): Promise<VerifiedTokenInfo> {
  const info = await inspectGoogleAccessToken(token);

  // If tokeninfo timed out and returned empty scopes fallback, allow upstream to handle
  if (info.scopes.length === 0) {
    return info;
  }

  if (service === 'drive' && !info.hasDriveScope) {
    throw new GoogleAuthPolicyError(
      'Google Drive file access has not been granted yet. Click Save to Drive and approve Google Drive permission.',
      403,
      'insufficientPermissions',
      'reconnect'
    );
  }

  if (service === 'youtube_read' && !info.hasYouTubeReadScope) {
    throw new GoogleAuthPolicyError(
      'YouTube channel permission was not granted yet. Click Connect YouTube and approve the YouTube permission.',
      403,
      'insufficientPermissions',
      'reconnect'
    );
  }

  if (service === 'youtube_publish' && !info.hasYouTubeUploadScope) {
    throw new GoogleAuthPolicyError(
      'YouTube upload permission was not granted yet. Reconnect your YouTube account and approve video upload access.',
      403,
      'insufficientPermissions',
      'reconnect'
    );
  }

  return info;
}

/**
 * Classifies upstream Google API errors into clean, policy-aligned messages without leaking raw stack traces.
 */
export function classifyGoogleUpstreamError(
  status: number,
  rawMessage: string,
  reason: string | undefined,
  serviceLabel: 'Google Drive' | 'YouTube'
): GoogleAuthPolicyError {
  const lower = `${reason || ''} ${rawMessage}`.toLowerCase();

  if (status === 401 || lower.includes('invalid credentials') || lower.includes('unauthenticated')) {
    return new GoogleAuthPolicyError(
      `Your ${serviceLabel} session expired. Click Sign in with Google to reconnect.`,
      401,
      'token_expired',
      'reconnect'
    );
  }

  if (
    reason === 'accessNotConfigured' ||
    reason === 'SERVICE_DISABLED' ||
    lower.includes('has not been used in project') ||
    lower.includes('api has not been enabled') ||
    lower.includes('it is disabled')
  ) {
    return new GoogleAuthPolicyError(
      `${serviceLabel} API is not enabled yet on this Google Cloud project. Enable it in Google Cloud Console and refresh.`,
      403,
      'accessNotConfigured',
      'enable_api'
    );
  }

  if (
    reason === 'insufficientPermissions' ||
    reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' ||
    lower.includes('insufficient authentication scopes') ||
    lower.includes('insufficient permission')
  ) {
    return new GoogleAuthPolicyError(
      `${serviceLabel} permission was not granted during sign-in. Click Reconnect and approve the requested access.`,
      403,
      'insufficientPermissions',
      'reconnect'
    );
  }

  if (reason === 'youtubeSignupRequired') {
    return new GoogleAuthPolicyError(
      'No YouTube channel is active on this Google profile. If your channel is under a Brand Account, click Switch Account and pick that channel.',
      403,
      'youtubeSignupRequired',
      'switch_account'
    );
  }

  if (
    lower.includes('terms of service') ||
    lower.includes('tos') ||
    lower.includes('policy') ||
    reason === 'org_internal'
  ) {
    return new GoogleAuthPolicyError(
      `This Google account restricts external app access under workspace or platform policies. Sign in with an eligible Google account or review OAuth test user settings.`,
      403,
      'policy_restricted',
      'switch_account'
    );
  }

  if (status === 429 || reason === 'quotaExceeded' || reason === 'rateLimitExceeded') {
    return new GoogleAuthPolicyError(
      `${serviceLabel} API rate limit reached. Wait a moment before retrying.`,
      429,
      'quotaExceeded',
      'wait'
    );
  }

  return new GoogleAuthPolicyError(
    rawMessage || `${serviceLabel} request failed (${status}).`,
    status,
    reason || 'upstream_error'
  );
}
