import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { get } from '../db.js';
import { getJwtSecret } from '../lib/jwtSecret.js';

// Short-TTL cache to avoid redundant DB queries on multi-request page loads.
// A single page load can trigger 5-10 authenticated API calls within milliseconds —
// caching for 5 seconds eliminates all but the first DB hit.
const authCache = new Map(); // userId -> current account state
const AUTH_CACHE_TTL = 5000; // 5 seconds

/**
 * Invalidate cached auth state for a user. Call this after any mutation
 * that affects login validity: password change, suspend, unsuspend, force-logout.
 */
export function invalidateAuthCache(userId) {
  authCache.delete(userId);
}

/**
 * Invalidate ALL cached auth state. Call after bulk mutations (e.g. emergency
 * suspend-all) where waiting out the per-user TTL is unacceptable.
 */
export function invalidateAllAuthCache() {
  authCache.clear();
}

export function createToken(user) {
  return jwt.sign(
    { userId: user.id, username: user.username, isAdmin: !!user.is_admin, sessionVersion: user.session_version ?? 0 },
    getJwtSecret(),
    { expiresIn: '7d', jwtid: randomUUID() }
  );
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
    req.user = { userId: payload.userId, username: payload.username, isAdmin: !!payload.isAdmin };

    // Check if user account still exists, is not suspended, and session is still valid
    const now = Date.now();
    let authInfo = authCache.get(payload.userId);
    if (!authInfo || now - authInfo.cachedAt > AUTH_CACHE_TTL) {
      const dbUser = get('SELECT suspended, password_changed_at, session_version FROM users WHERE id = ?', [payload.userId]);
      if (!dbUser) {
        authCache.delete(payload.userId);
        return res.status(401).json({ error: 'User not found', code: 'SESSION_INVALID' });
      }
      authInfo = { suspended: dbUser.suspended, passwordChangedAt: dbUser.password_changed_at, sessionVersion: dbUser.session_version, cachedAt: now };
      authCache.set(payload.userId, authInfo);
    }

    if (authInfo.suspended) {
      return res.status(403).json({ error: 'Account suspended' });
    }
    // Older tokens have no version. Honor their historical UTC cutoff only
    // until the first revocation after migration.
    const legacy = payload.sessionVersion === undefined;
    const legacyCutoff = legacy && authInfo.passwordChangedAt
      ? Math.floor(Date.parse(authInfo.passwordChangedAt + 'Z') / 1000) : null;
    if ((legacy ? 0 : payload.sessionVersion) !== authInfo.sessionVersion ||
        (legacyCutoff !== null && !(payload.iat > legacyCutoff))) {
      return res.status(401).json({ error: 'Session invalidated — please log in again', code: 'SESSION_INVALID' });
    }

    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token', code: 'SESSION_INVALID' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  // Always verify admin status from DB, not just the token
  const user = get('SELECT is_admin FROM users WHERE id = ?', [req.user.userId]);
  if (!user || !user.is_admin) {
    return res.status(403).json({ error: 'Admin access required' });
  }

  next();
}
