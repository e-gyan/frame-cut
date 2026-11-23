import { Router } from 'express';
import {
  GoogleAuthPolicyError,
  extractGoogleAccessToken,
  inspectGoogleAccessToken,
} from '../services/googleAuthGuard.ts';

export const authRouter = Router();

/**
 * Validates the caller's in-memory Google OAuth access token via Google tokeninfo
 * and reports active least-privilege scope coverage without hitting restricted APIs.
 */
authRouter.post('/verify', async (req, res) => {
  const token = extractGoogleAccessToken(req.headers);
  if (!token) {
    res.status(401).json({
      valid: false,
      code: 'auth_required',
      error: 'No active Google access token provided.',
    });
    return;
  }

  try {
    const info = await inspectGoogleAccessToken(token);
    res.json({
      valid: info.active,
      expiresInSec: info.expiresInSec,
      hasDriveScope: info.hasDriveScope,
      hasYouTubeReadScope: info.hasYouTubeReadScope,
      hasYouTubeUploadScope: info.hasYouTubeUploadScope,
    });
  } catch (err) {
    if (err instanceof GoogleAuthPolicyError) {
      res.status(err.status).json({
        valid: false,
        code: err.code,
        recoveryAction: err.recoveryAction,
        error: err.message,
      });
      return;
    }
    res.status(500).json({
      valid: false,
      code: 'verify_failed',
      error: err instanceof Error ? err.message : 'Unable to verify Google session.',
    });
  }
});
