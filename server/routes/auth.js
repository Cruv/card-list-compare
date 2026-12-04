import { Router } from 'express';
import crypto from 'crypto';
import { hashPassword, verifyPassword } from '../lib/passwords.js';
import { get, run, all, transaction } from '../db.js';
import { createToken, requireAuth, invalidateAuthCache } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { requireIntParam, validatePassword } from '../middleware/validate.js';
import { isEmailConfigured, sendPasswordResetEmail, sendVerificationEmail } from '../lib/email.js';
import { hashToken } from '../lib/tokens.js';
import { purgeUserPrintJobs } from '../lib/printQueue.js';

const router = Router();
const lockoutAttempts = 5;
const lockoutMs = 15 * 60 * 1000;
const loginUserSql = `SELECT *, strftime('%Y-%m-%dT%H:%M:%fZ', locked_until) AS lock_expiry
                      FROM users WHERE username = ?`;
const resetTokenSql = `SELECT user_id FROM password_reset_tokens
                        WHERE token = ? AND used = 0 AND julianday(expires_at) > julianday('now')`;
const verificationTokenSql = `SELECT token.user_id FROM email_verification_tokens token
                               JOIN users ON users.id = token.user_id
                               WHERE token.token = ? AND users.email IS NOT NULL
                               AND julianday(token.expires_at) > julianday('now')`;

function invalidLogin(res) {
  return res.status(401).json({ error: 'Invalid username or password', code: 'INVALID_CREDENTIALS' });
}

function loginUnavailable(user, res) {
  if (user.suspended) {
    return res.status(403).json({ error: 'Your account has been suspended. Contact an administrator.' });
  }
  const minutesLeft = Math.ceil((Date.parse(user.lock_expiry) - Date.now()) / 60_000);
  if (minutesLeft > 0) {
    return res.status(429).json({ error: `Account locked. Try again in ${minutesLeft} minute${minutesLeft !== 1 ? 's' : ''}.` });
  }
  return null;
}

// Must be called in the transaction that changes the address or replaces the link.
function issueVerification(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  run('INSERT INTO email_verification_tokens (user_id, token, expires_at) VALUES (?, ?, ?)', [userId, hashToken(token), expiresAt]);
  return token;
}

function registrationMode() {
  const value = get("SELECT value FROM server_settings WHERE key = 'registration_enabled'")?.value || 'open';
  return value === 'false' ? 'closed' : value === 'true' ? 'open' : value;
}

function checkRegistration(username, inviteCode) {
  const mode = registrationMode();
  if (mode === 'closed') return { status: 403, error: 'Registration is currently disabled. Contact an admin for an account.' };
  let invite;
  if (mode === 'invite') {
    if (typeof inviteCode !== 'string' || !inviteCode.trim()) return { status: 400, error: 'An invite code is required to register' };
    invite = get(`SELECT *, julianday(expires_at) > julianday('now') AS unexpired
                  FROM invite_codes WHERE code = ?`, [inviteCode.trim()]);
    if (!invite) return { status: 400, error: 'Invalid invite code' };
    if (invite.max_uses > 0 && invite.use_count >= invite.max_uses) return { status: 400, error: 'This invite code has been fully used' };
    if (invite.expires_at != null && !invite.unexpired) return { status: 400, error: 'This invite code has expired' };
  }
  if (get('SELECT id FROM users WHERE username = ?', [username])) return { status: 409, error: 'Username already taken' };
  return { invite };
}

router.post('/register', authLimiter, async (req, res) => {
  try {
    const { username, password, inviteCode } = req.body;

    if (!username || typeof username !== 'string' || username.trim().length < 3 || username.trim().length > 30) {
      return res.status(400).json({ error: 'Username must be 3-30 characters' });
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(username.trim())) {
      return res.status(400).json({ error: 'Username may only contain letters, numbers, hyphens, and underscores' });
    }
    const pwError = validatePassword(password);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    const name = username.trim();
    const initial = checkRegistration(name, inviteCode);
    if (initial.error) return res.status(initial.status).json({ error: initial.error });

    const hash = await hashPassword(password);
    const current = checkRegistration(name, inviteCode);
    if (current.error) return res.status(current.status).json({ error: current.error });
    const userId = transaction(() => {
      const { lastInsertRowid } = run('INSERT INTO users (username, password_hash) VALUES (?, ?)', [name, hash]);
      if (current.invite) {
        run('UPDATE invite_codes SET use_count = use_count + 1 WHERE id = ?', [current.invite.id]);
        run('INSERT INTO invite_redemptions (invite_code_id, user_id) VALUES (?, ?)', [current.invite.id, lastInsertRowid]);
      }
      return lastInsertRowid;
    });

    const user = { id: userId, username: name, is_admin: 0 };
    const token = createToken(user);

    res.status(201).json({ token, user: { id: user.id, username: user.username, email: null, isAdmin: false } });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

router.post('/login', authLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;

    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const checkedUser = get(loginUserSql, [username.trim()]);
    if (!checkedUser) return invalidLogin(res);
    const unavailable = loginUnavailable(checkedUser, res);
    if (unavailable) return unavailable;

    const valid = await verifyPassword(password, checkedUser.password_hash);
    // Other requests can record a failure, suspend the user, or change the
    // password during bcrypt. Read current state before the synchronous write.
    const user = get(loginUserSql, [username.trim()]);
    if (!user || user.id !== checkedUser.id || user.password_hash !== checkedUser.password_hash || user.session_version !== checkedUser.session_version) return invalidLogin(res);
    const nowUnavailable = loginUnavailable(user, res);
    if (nowUnavailable) return nowUnavailable;

    if (!valid) {
      const attempts = user.locked_until ? 1 : user.failed_login_attempts + 1;
      const lockUntil = attempts >= lockoutAttempts ? new Date(Date.now() + lockoutMs).toISOString() : null;
      transaction(() => run('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?', [attempts, lockUntil, user.id]));
      if (lockUntil) {
        return res.status(429).json({ error: 'Too many failed attempts. Account locked for 15 minutes.' });
      }
      return invalidLogin(res);
    }

    // Successful login — reset lockout counters and track last login
    transaction(() => run("UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?", [user.id]));

    const token = createToken(user);
    // emailVerified must be present here too — the client uses it to warn that
    // email alerts won't fire, and its absence read as "unverified" for the whole
    // session after a fresh login.
    res.json({ token, user: { id: user.id, username: user.username, email: user.email || null, emailVerified: !!user.email_verified, isAdmin: !!user.is_admin } });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

router.get('/me', requireAuth, (req, res) => {
  const user = get('SELECT id, username, email, is_admin, can_invite, created_at, last_login_at, email_verified FROM users WHERE id = ?', [req.user.userId]);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json({ user: { id: user.id, username: user.username, email: user.email || null, isAdmin: !!user.is_admin, canInvite: !!user.can_invite, createdAt: user.created_at, lastLoginAt: user.last_login_at || null, emailVerified: !!user.email_verified } });
});

// Change password (requires current password)
router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (typeof currentPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required' });
    }
    const pwError = validatePassword(newPassword);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    const user = get('SELECT * FROM users WHERE id = ?', [req.user.userId]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const valid = await verifyPassword(currentPassword, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
    }

    const hash = await hashPassword(newPassword);
    const changed = transaction(() => {
      const update = run("UPDATE users SET password_hash = ?, password_changed_at = datetime('now'), session_version = session_version + 1 WHERE id = ? AND password_hash = ? AND session_version = ? AND suspended = 0", [hash, user.id, user.password_hash, user.session_version]);
      if (update.changes) run('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0', [user.id]);
      return update.changes;
    });
    if (!changed) return res.status(409).json({ error: 'The account changed while saving the password. Please try again.' });
    invalidateAuthCache(user.id);

    // Issue a new token so the current session stays valid
    const freshUser = get('SELECT * FROM users WHERE id = ?', [user.id]);
    const token = createToken(freshUser);

    res.json({ success: true, token });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// Update email
router.put('/email', requireAuth, async (req, res) => {
  try {
    const { email } = req.body;

    if (email !== null && email !== '') {
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Invalid email address' });
      }
      if (email.length > 254) {
        return res.status(400).json({ error: 'Email too long' });
      }

      const existing = get('SELECT id FROM users WHERE email = ? AND id != ?', [email.toLowerCase(), req.user.userId]);
      if (existing) {
        return res.status(409).json({ error: 'Email already in use by another account' });
      }

    }
    const userId = req.user.userId;
    const address = email ? email.toLowerCase() : null;
    const sendVerification = address && isEmailConfigured();
    const token = transaction(() => {
      run('UPDATE users SET email = ?, email_verified = 0 WHERE id = ?', [address, userId]);
      run('DELETE FROM email_verification_tokens WHERE user_id = ?', [userId]);
      run('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0', [userId]);
      return sendVerification ? issueVerification(userId) : null;
    });
    if (token) await sendVerificationEmail(address, token);

    const user = get('SELECT id, username, email, email_verified, created_at FROM users WHERE id = ?', [req.user.userId]);
    res.json({ user: { id: user.id, username: user.username, email: user.email || null, emailVerified: !!user.email_verified, createdAt: user.created_at } });
  } catch (err) {
    console.error('Update email error:', err);
    res.status(500).json({ error: 'Failed to update email' });
  }
});

// Verify email with token
router.post('/verify-email', async (req, res) => {
  try {
    const { token } = req.body;
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required' });
    }
    // Same guard as reset-password: hashing a non-string would throw a 500.
    if (typeof token !== 'string' || token.length > 128) {
      return res.status(400).json({ error: 'Invalid token' });
    }

    const tokenHash = hashToken(token);
    const verified = get(verificationTokenSql, [tokenHash]) && transaction(() => {
      const record = get(verificationTokenSql, [tokenHash]);
      if (!record) return false;
      run('UPDATE users SET email_verified = 1 WHERE id = ?', [record.user_id]);
      run('DELETE FROM email_verification_tokens WHERE user_id = ?', [record.user_id]);
      return true;
    });
    if (!verified) {
      return res.status(400).json({ error: 'Invalid or expired verification link.' });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({ error: 'Failed to verify email' });
  }
});

// Resend verification email
router.post('/resend-verification', requireAuth, async (req, res) => {
  try {
    const user = get('SELECT id, email, email_verified FROM users WHERE id = ?', [req.user.userId]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (!user.email) {
      return res.status(400).json({ error: 'No email address on file' });
    }
    if (user.email_verified) {
      return res.status(400).json({ error: 'Email is already verified' });
    }
    if (!isEmailConfigured()) {
      return res.status(503).json({ error: 'Email is not configured on this server.' });
    }

    const token = transaction(() => {
      run('DELETE FROM email_verification_tokens WHERE user_id = ?', [user.id]);
      return issueVerification(user.id);
    });
    await sendVerificationEmail(user.email, token);

    res.json({ success: true });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({ error: 'Failed to resend verification email' });
  }
});

// Forgot password — send reset email
router.post('/forgot-password', authLimiter, async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }
    if (typeof email !== 'string' || email.length > 254) {
      return res.status(400).json({ error: 'Invalid email' });
    }

    if (!isEmailConfigured()) {
      return res.status(503).json({ error: 'Email is not configured on this server. Contact your admin to reset your password.' });
    }

    // Always return success to prevent email enumeration
    const user = get('SELECT * FROM users WHERE email = ?', [email.toLowerCase()]);
    if (user && user.email_verified) {
      // Only send reset email if email is verified
      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour
      transaction(() => {
        run('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0', [user.id]);
        run('INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES (?, ?, ?)', [user.id, hashToken(token), expiresAt]);
      });

      await sendPasswordResetEmail(email.toLowerCase(), token);
    }

    res.json({ success: true, message: 'If an account with that email exists, a reset link has been sent.' });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Failed to process password reset request' });
  }
});

// Reset password with token
router.post('/reset-password', authLimiter, async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Token and new password are required' });
    }
    if (typeof token !== 'string' || token.length > 128) {
      return res.status(400).json({ error: 'Invalid token' });
    }
    const pwError = validatePassword(newPassword);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    const tokenHash = hashToken(token);
    if (!get(resetTokenSql, [tokenHash])) {
      return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
    }

    const hash = await hashPassword(newPassword);
    const userId = transaction(() => {
      const resetToken = get(resetTokenSql, [tokenHash]);
      if (!resetToken) return null;
      run("UPDATE users SET password_hash = ?, password_changed_at = datetime('now'), session_version = session_version + 1 WHERE id = ?", [hash, resetToken.user_id]);
      run('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0', [resetToken.user_id]);
      return resetToken.user_id;
    });
    if (!userId) {
      return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
    }
    invalidateAuthCache(userId);

    res.json({ success: true });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Delete account
router.delete('/account', requireAuth, async (req, res) => {
  try {
    const { confirmUsername } = req.body;

    if (typeof confirmUsername !== 'string' || !confirmUsername) {
      return res.status(400).json({ error: 'Username confirmation is required' });
    }

    const user = get('SELECT * FROM users WHERE id = ?', [req.user.userId]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (confirmUsername.toLowerCase() !== user.username.toLowerCase()) {
      return res.status(400).json({ error: 'Username does not match' });
    }

    purgeUserPrintJobs(user.id, () => run('DELETE FROM users WHERE id = ?', [user.id]));
    invalidateAuthCache(user.id);
    res.json({ success: true });
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ error: err.message });
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

// Check if email is configured (public endpoint for UI)
router.get('/email-configured', (_req, res) => {
  res.json({ configured: isEmailConfigured() });
});

// Check if registration is open (public endpoint for UI)
router.get('/registration-status', (_req, res) => {
  const mode = registrationMode();
  // Return both new and legacy format for backward compat
  res.json({ registrationMode: mode, registrationEnabled: mode !== 'closed' });
});

// Public app settings (non-sensitive settings for UI behavior)
router.get('/app-settings', (_req, res) => {
  const priceSetting = get("SELECT value FROM server_settings WHERE key = 'price_display_enabled'");
  res.json({ priceDisplayEnabled: priceSetting?.value !== 'false' });
});

// --- Invite Code Management ---

// Create invite code (requires can_invite or is_admin)
router.post('/invite', requireAuth, (req, res) => {
  try {
    const user = get('SELECT id, username, is_admin, can_invite FROM users WHERE id = ?', [req.user.userId]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.is_admin && !user.can_invite) {
      return res.status(403).json({ error: 'You do not have permission to create invite codes' });
    }

    const { maxUses } = req.body;
    const max = parseInt(maxUses, 10) || 1;
    if (max < 1 || max > 100) {
      return res.status(400).json({ error: 'Max uses must be 1-100' });
    }

    const code = crypto.randomBytes(6).toString('hex'); // 12-char hex code
    run('INSERT INTO invite_codes (code, created_by_user_id, max_uses) VALUES (?, ?, ?)',
      [code, user.id, max]);

    const invite = get('SELECT * FROM invite_codes WHERE code = ?', [code]);
    res.status(201).json({ invite });
  } catch (err) {
    console.error('Create invite error:', err);
    res.status(500).json({ error: 'Failed to create invite code' });
  }
});

// List own invite codes
router.get('/my-invites', requireAuth, (req, res) => {
  try {
    const user = get('SELECT id, is_admin, can_invite FROM users WHERE id = ?', [req.user.userId]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.is_admin && !user.can_invite) {
      return res.status(403).json({ error: 'You do not have permission to manage invite codes' });
    }

    const invites = all(
      'SELECT * FROM invite_codes WHERE created_by_user_id = ? ORDER BY created_at DESC',
      [user.id]
    );
    res.json({ invites });
  } catch (err) {
    console.error('Get invites error:', err);
    res.status(500).json({ error: 'Failed to retrieve invite codes' });
  }
});

// Delete own invite code (or any if admin)
router.delete('/invite/:id', requireAuth, (req, res) => {
  try {
    const inviteId = requireIntParam(req, res, 'id');
    if (inviteId === null) return;

    const user = get('SELECT id, is_admin FROM users WHERE id = ?', [req.user.userId]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const invite = get('SELECT * FROM invite_codes WHERE id = ?', [inviteId]);
    if (!invite) return res.status(404).json({ error: 'Invite code not found' });

    // Must be owner or admin
    if (invite.created_by_user_id !== user.id && !user.is_admin) {
      return res.status(403).json({ error: 'Not authorized to delete this invite code' });
    }

    run('DELETE FROM invite_codes WHERE id = ?', [inviteId]);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete invite error:', err);
    res.status(500).json({ error: 'Failed to delete invite code' });
  }
});

export default router;
