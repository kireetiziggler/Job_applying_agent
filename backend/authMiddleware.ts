import type { Request, Response, NextFunction } from 'express';
import { getApps, getApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import fs from 'fs';
import path from 'path';

export interface AuthenticatedRequest extends Request {
  user?: {
    uid: string;
    email: string;
    name: string;
    emailVerified: boolean;
  };
}

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseProjectId(): string {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as FirebaseAppletConfig;
      if (raw.projectId && raw.projectId !== 'remixed-project-id') {
        return raw.projectId;
      }
    } catch {
      // Fall through to env variable
    }
  }
  return process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';
}

function getAdminAuth() {
  const projectId = loadFirebaseProjectId();
  const app = getApps().length
    ? getApp()
    : initializeApp(projectId ? { projectId } : undefined);
  return getAuth(app);
}

function isEmailAllowedByInviteList(email: string): boolean {
  const allowlistRaw = (process.env.ALLOWED_USER_EMAILS || '').trim();
  if (!allowlistRaw) return true;
  const allowed = allowlistRaw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(email.toLowerCase());
}

/**
 * Verifies the Firebase ID token from Authorization: Bearer <token>.
 * Uses verifyIdToken(token) without revocation check so it requires no IAM
 * permissions and works seamlessly across Starter Tier and user-owned GCP projects.
 */
export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Missing Bearer ID token.' });
      return;
    }

    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken || idToken.length > 8192) {
      res.status(401).json({ error: 'Invalid authentication token format.' });
      return;
    }

    const decoded = await getAdminAuth().verifyIdToken(idToken);
    if (!decoded.uid || !decoded.email) {
      res.status(401).json({ error: 'Token is missing required user claims.' });
      return;
    }

    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Verified Google account email is required.' });
      return;
    }

    if (!isEmailAllowedByInviteList(decoded.email)) {
      res.status(403).json({ error: 'This ApplyPilot AI instance is currently invite-only.' });
      return;
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      name: typeof decoded.name === 'string' ? decoded.name : decoded.email.split('@')[0],
      emailVerified: Boolean(decoded.email_verified),
    };

    next();
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'warn',
        event: 'auth_verification_failed',
        reason: error instanceof Error ? error.message : 'Unknown error',
      })
    );
    res.status(401).json({ error: 'Invalid or expired Firebase ID token. Please sign in again.' });
  }
}
