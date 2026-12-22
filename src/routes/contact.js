import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { ContactMessage, StoreSettings } from '../models/index.js';
import { env } from '../config/env.js';
import { requireAuth, requireRole, normalizePhone } from './auth.js';

const router = Router();
const admin = Router();

const fail = (status, message) => Object.assign(new Error(message), { status });
const id = z.string().regex(/^[a-f0-9]{24}$/i);

const allowedOrigins = env.CLIENT_ORIGINS
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

function checkOriginAndJson(req, res, next) {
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
}

const contactLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many messages sent. Please try again in a few minutes.'
  }
});

const contactSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    subject: z.string().trim().min(2, 'Please select a subject').max(120),
    orderNumber: z.string().trim().max(100).optional(),
    message: z.string().trim().min(10, 'Message must be at least 10 characters').max(2000)
  })
  .strict()
  .superRefine((data, ctx) => {
    const rawEmail = data.email?.trim() || '';
    const rawPhone = data.phone?.trim() || '';
    if (!rawEmail && !rawPhone) {
      ctx.addIssue({ code: 'custom', message: 'Provide an email address or 10-digit mobile number' });
      return;
    }
    if (rawEmail && !z.string().email().safeParse(rawEmail).success) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid email address' });
    }
    if (rawPhone && !/^\d{10}$/.test(normalizePhone(rawPhone))) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit mobile number' });
    }
  });

function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw fail(400, result.error.issues[0]?.message || 'Invalid input');
  }
  return result.data;
}

router.get('/store/contact', async (req, res, next) => {
  try {
    const settings = await StoreSettings.findOne({ key: 'store' })
      .select('name email phone')
      .lean();
    res.json({
      success: true,
      data: {
        name: settings?.name || 'Heergift Collection',
        email: settings?.email || 'hello@heergiftcollection.com',
        phone: settings?.phone || '+91 00000 00000',
        location: 'New Delhi, Delhi – 110024, India',
        hours: 'Mon – Sat, 10:00 AM – 7:00 PM IST'
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/contact', contactLimit, checkOriginAndJson, async (req, res, next) => {
  try {
    const data = parse(contactSchema, req.body);
    const cleanEmail = data.email?.trim() ? data.email.trim().toLowerCase() : undefined;
    const cleanPhone = data.phone?.trim() ? normalizePhone(data.phone) : undefined;
    const doc = await ContactMessage.create({
      name: data.name,
      ...(cleanEmail ? { email: cleanEmail } : {}),
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      subject: data.subject,
      ...(data.orderNumber ? { orderNumber: data.orderNumber } : {}),
      message: data.message
    });
    res.status(201).json({
      success: true,
      data: {
        id: doc.id,
        status: doc.status,
        createdAt: doc.createdAt
      },
      message: 'Thank you for reaching out! Our team will get back to you within 24 hours.'
    });
  } catch (error) {
    next(error);
  }
});

admin.use(requireAuth('admin'), requireRole('admin', 'superadmin'), checkOriginAndJson);

admin.get('/contact-messages', async (req, res, next) => {
  try {
    const query = parse(
      z.object({
        status: z.enum(['new', 'in_progress', 'resolved']).optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20)
      }),
      req.query
    );
    const filter = query.status ? { status: query.status } : {};
    const [data, total] = await Promise.all([
      ContactMessage.find(filter)
        .sort({ createdAt: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean(),
      ContactMessage.countDocuments(filter)
    ]);
    res.json({
      success: true,
      data,
      pagination: { page: query.page, total, pages: Math.ceil(total / query.limit) }
    });
  } catch (error) {
    next(error);
  }
});

admin.patch('/contact-messages/:id', async (req, res, next) => {
  try {
    const messageId = parse(id, req.params.id);
    const { status } = parse(
      z.object({ status: z.enum(['new', 'in_progress', 'resolved']) }).strict(),
      req.body
    );
    const updated = await ContactMessage.findByIdAndUpdate(
      messageId,
      { $set: { status } },
      { new: true, runValidators: true }
    );
    if (!updated) throw fail(404, 'Message not found');
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

router.use('/admin', admin);

export default router;
