import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';

import User from '../models/User.js';
import Admin from '../models/Admin.js';
import Session from '../models/Session.js';
import { env } from '../config/env.js';

// Environment
const isProduction = env.NODE_ENV === 'production';

// Error helper
const fail = (status, message) =>
  Object.assign(new Error(message), { status });

// Token hash
const hash = (token) =>
  createHash('sha256').update(token).digest('hex');

// Cookie configuration
const options = {
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? 'none' : 'lax',
  path: '/api/v1',
};

// Token expiration
const ttl = 7 * 86400000;

// Contact helpers
const emailCheck = z.string().trim().email().toLowerCase();
export function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}
const isValidPhone = (value) => /^\d{10}$/.test(normalizePhone(value));

export function resolveContact(data) {
  const rawEmail = data.email?.trim() || '';
  const rawPhone = data.phone?.trim() || '';
  const rawId = data.identifier?.trim() || '';
  let email;
  let phone;
  if (rawEmail) email = rawEmail.toLowerCase();
  if (rawPhone) phone = normalizePhone(rawPhone);
  if (rawId && !email && !phone) {
    if (rawId.includes('@')) {
      email = rawId.toLowerCase();
    } else {
      phone = normalizePhone(rawId);
    }
  }
  return { email, phone };
}

function validateContact(data, ctx) {
  const rawEmail = data.email?.trim() || '';
  const rawPhone = data.phone?.trim() || '';
  const rawId = data.identifier?.trim() || '';
  if (!rawEmail && !rawPhone && !rawId) {
    ctx.addIssue({ code: 'custom', message: 'Enter an email address or 10-digit mobile number' });
    return;
  }
  if (rawEmail && !emailCheck.safeParse(rawEmail).success) {
    ctx.addIssue({ code: 'custom', message: 'Enter a valid email address' });
  }
  if (rawPhone && !isValidPhone(rawPhone)) {
    ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit mobile number' });
  }
  if (rawId && !rawEmail && !rawPhone) {
    if (rawId.includes('@')) {
      if (!emailCheck.safeParse(rawId).success) {
        ctx.addIssue({ code: 'custom', message: 'Enter a valid email address' });
      }
    } else if (!isValidPhone(rawId)) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid email address or 10-digit mobile number' });
    }
  }
}

// Password validation
const password = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(72)
  .refine((v) => Buffer.byteLength(v) <= 72, 'Password is too long');

const loginPassword = z
  .string()
  .min(1, 'Password is required')
  .max(72)
  .refine((v) => Buffer.byteLength(v) <= 72, 'Password is too long');

// Admin login validation
const adminLogin = z
  .object({
    email: emailCheck,
    password: loginPassword,
  })
  .strict();

// Customer login validation (email OR mobile number)
const customerLogin = z
  .object({
    identifier: z.string().trim().max(200).optional(),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    password: loginPassword,
  })
  .strict()
  .superRefine(validateContact);

// Customer registration validation (email OR mobile number, any one)
const registration = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
    identifier: z.string().trim().max(200).optional(),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    password,
  })
  .strict()
  .superRefine(validateContact);

// Parse request body
function parse(schema, body) {
  const result = schema.safeParse(body);

  if (!result.success) {
    throw fail(400, result.error.issues[0]?.message || 'Invalid input');
  }

  return result.data;
}

// Select account model
const model = (kind) => (kind === 'admin' ? Admin : User);

// Public account response
const publicAccount = (account, kind) => ({
  id: account.id,
  name: account.name,
  email: account.email || null,
  role: kind === 'admin' ? account.role : 'customer',

  ...(kind === 'customer'
    ? {
        phone: account.phone || null,
        addresses: account.addresses,
      }
    : {}),
});

// JWT secret
function secret(type) {
  const value =
    type === 'access'
      ? env.JWT_ACCESS_SECRET
      : env.JWT_REFRESH_SECRET;

  if (
    !value ||
    value.length < 32 ||
    env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET
  ) {
    throw fail(503, 'Authentication is not configured');
  }

  return value;
}

// Generate JWT token
function sign(type, accountId, kind, sessionId) {
  return jwt.sign(
    {
      kind,
      sid: sessionId,
      type,
    },
    secret(type),
    {
      algorithm: 'HS256',
      subject: String(accountId),
      jwtid: randomUUID(),
      issuer: 'giftora',
      audience: type,
      expiresIn: type === 'access' ? '15m' : '7d',
    }
  );
}

// Verify JWT token
function verify(type, token, kind) {
  if (!token) {
    throw fail(401, `${type} token missing`);
  }

  let payload;

  try {
    payload = jwt.verify(token, secret(type), {
      algorithms: ['HS256'],
      issuer: 'giftora',
      audience: type,
    });
  } catch (error) {
    if (error.status === 503) {
      throw error;
    }

    if (error.name === 'TokenExpiredError') {
      throw fail(401, `${type} token expired`);
    }

    throw fail(401, 'Invalid or expired session');
  }

  if (
    typeof payload !== 'object' ||
    payload.kind !== kind ||
    payload.type !== type ||
    !payload.sid ||
    !payload.sub
  ) {
    throw fail(401, 'Invalid session token');
  }

  return payload;
}

// Set authentication cookies
function cookies(res, kind, access, refresh) {
  res.cookie(`${kind}_access`, access, {
    ...options,
    maxAge: 15 * 60 * 1000,
  });

  res.cookie(`${kind}_refresh`, refresh, {
    ...options,
    maxAge: ttl,
  });
}

// Create new session
async function issue(res, account, kind) {
  const session = new Session({
    accountId: account.id,
    kind,
    expiresAt: new Date(Date.now() + ttl),
  });

  const refresh = sign(
    'refresh',
    account.id,
    kind,
    session.id
  );

  const access = sign(
    'access',
    account.id,
    kind,
    session.id
  );

  session.tokenHash = hash(refresh);

  await session.save();

  cookies(res, kind, access, refresh);
}

// Authentication middleware
export const requireAuth = (kind) =>
  async (req, res, next) => {
    try {
      const token = req.cookies?.[`${kind}_access`];

      const payload = verify('access', token, kind);

      const session = await Session.exists({
        _id: payload.sid,
        accountId: payload.sub,
        kind,
        expiresAt: {
          $gt: new Date(),
        },
      });

      const account =
        session &&
        (await model(kind).findOne({
          _id: payload.sub,
          active: true,
        }));

      if (!account) {
        throw fail(401, 'Session expired');
      }

      req.account = account;

      next();
    } catch (error) {
      next(error);
    }
  };

// Role authorization middleware
export const requireRole =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.account?.role)) {
      return next(fail(403, 'Forbidden'));
    }

    next();
  };

// Find account using token
async function findAccount(type, token, kind) {
  if (!token) return null;

  try {
    const payload = verify(type, token, kind);

    const filter = {
      _id: payload.sid,
      accountId: payload.sub,
      kind,
      expiresAt: {
        $gt: new Date(),
      },
    };

    if (type === 'refresh') {
      filter.tokenHash = hash(token);
    }

    const session = await Session.exists(filter);

    if (!session) return null;

    return await model(kind).findOne({
      _id: payload.sub,
      active: true,
    });
  } catch (error) {
    if (error.status === 503) {
      throw error;
    }

    return null;
  }
}

const router = Router();

// Allowed frontend origins
const allowedOrigins = env.CLIENT_ORIGINS
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// Request validation
router.use((req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');

    if (origin && !allowedOrigins.includes(origin)) {
      return next(fail(403, 'Origin not allowed'));
    }

    if (!req.is('application/json')) {
      return next(fail(415, 'JSON required'));
    }
  }

  next();
});

// Authentication rate limiter
const limit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many attempts. Please try again later.',
  },
});

// ==========================================
// CUSTOMER REGISTRATION
// ==========================================

router.post('/customer/register', limit, async (req, res, next) => {
  try {
    secret('access');
    secret('refresh');

    const parsed = parse(registration, req.body);
    const { email, phone } = resolveContact(parsed);

    let account;

    try {
      account = await User.create({
        name: parsed.name,
        ...(email ? { email } : {}),
        ...(phone ? { phone } : {}),
        passwordHash: await bcrypt.hash(parsed.password, 12),
      });
    } catch (error) {
      if (error.code === 11000) {
        if (error.keyPattern?.phone) {
          throw fail(409, 'Mobile number already registered');
        }
        if (error.keyPattern?.email) {
          throw fail(409, 'Email already registered');
        }
        throw fail(409, 'Email or mobile number already registered');
      }

      throw error;
    }

    await issue(res, account, 'customer');

    res.status(201).json({
      success: true,
      data: publicAccount(account, 'customer'),
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// ADMIN & CUSTOMER AUTHENTICATION
// ==========================================

for (const kind of ['customer', 'admin']) {
  // LOGIN
  router.post(`/${kind}/login`, limit, async (req, res, next) => {
    try {
      let query;
      let plainPassword;
      if (kind === 'admin') {
        const parsed = parse(adminLogin, req.body);
        query = { email: parsed.email, active: true };
        plainPassword = parsed.password;
      } else {
        const parsed = parse(customerLogin, req.body);
        const { email, phone } = resolveContact(parsed);
        query = email
          ? { email, active: true }
          : { phone, active: true };
        plainPassword = parsed.password;
      }

      const account = await model(kind)
        .findOne(query)
        .select('+passwordHash');

      if (
        !account ||
        !(await bcrypt.compare(
          plainPassword,
          account.passwordHash
        ))
      ) {
        throw fail(401, 'Invalid credentials');
      }

      await issue(res, account, kind);

      res.json({
        success: true,
        data: publicAccount(account, kind),
      });
    } catch (error) {
      next(error);
    }
  });

  // REFRESH TOKEN
  router.post(`/${kind}/refresh`, async (req, res, next) => {
    try {
      const token = req.cookies?.[`${kind}_refresh`];

      const payload = verify('refresh', token, kind);

      const account = await model(kind).findOne({
        _id: payload.sub,
        active: true,
      });

      if (!account) {
        throw fail(401, 'Invalid session');
      }

      const refresh = sign(
        'refresh',
        account.id,
        kind,
        payload.sid
      );

      const access = sign(
        'access',
        account.id,
        kind,
        payload.sid
      );

      const session = await Session.findOneAndUpdate(
        {
          _id: payload.sid,
          accountId: account.id,
          kind,
          tokenHash: hash(token),
          expiresAt: {
            $gt: new Date(),
          },
        },
        {
          $set: {
            tokenHash: hash(refresh),
            expiresAt: new Date(Date.now() + ttl),
          },
        }
      );

      if (!session) {
        throw fail(401, 'Refresh token already used or expired');
      }

      cookies(res, kind, access, refresh);

      res.json({
        success: true,
        data: publicAccount(account, kind),
      });
    } catch (error) {
      next(error);
    }
  });

  // LOGOUT
  router.post(`/${kind}/logout`, async (req, res, next) => {
    try {
      const token = req.cookies?.[`${kind}_refresh`];

      if (token) {
        await Session.deleteOne({
          kind,
          tokenHash: hash(token),
        });
      }

      for (const type of ['access', 'refresh']) {
        res.clearCookie(`${kind}_${type}`, options);
      }

      res.json({
        success: true,
        message: 'Logged out successfully',
      });
    } catch (error) {
      next(error);
    }
  });

  // CHECK SESSION
  router.get(`/${kind}/session`, async (req, res, next) => {
    try {
      const account = await findAccount(
        'access',
        req.cookies?.[`${kind}_access`],
        kind
      );

      if (account) {
        return res.json({
          success: true,
          data: publicAccount(account, kind),
          refreshable: false,
        });
      }

      const refreshable = Boolean(
        await findAccount(
          'refresh',
          req.cookies?.[`${kind}_refresh`],
          kind
        )
      );

      res.json({
        success: true,
        data: null,
        refreshable,
      });
    } catch (error) {
      next(error);
    }
  });

  // GET CURRENT ACCOUNT
  router.get(
    `/${kind}/me`,
    requireAuth(kind),
    (req, res) => {
      res.json({
        success: true,
        data: publicAccount(req.account, kind),
      });
    }
  );

  // UPDATE ACCOUNT
  router.patch(
    `/${kind}/me`,
    requireAuth(kind),
    async (req, res, next) => {
      try {
        const data = parse(
          z
            .object({
              name: z.string().trim().min(2).max(100),
            })
            .strict(),
          req.body
        );

        req.account.name = data.name;

        await req.account.save();

        res.json({
          success: true,
          data: publicAccount(req.account, kind),
        });
      } catch (error) {
        next(error);
      }
    }
  );
}

export default router;