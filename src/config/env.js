import 'dotenv/config';
import { z } from 'zod';
export const env = z.object({
  NODE_ENV: z.enum(['development','test','production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  JWT_ACCESS_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
  CLIENT_ORIGINS: z.string().default('http://localhost:3000'),
  MONGODB_URI: z.string().optional(),
  REQUIRE_DATABASE: z.enum(['true','false']).default('false').transform(v => v === 'true'),
  CLOUDINARY_CLOUD_NAME: z.string().trim().optional(),
  CLOUDINARY_API_KEY: z.string().trim().optional(),
  CLOUDINARY_API_SECRET: z.string().trim().optional(),
  CLOUDINARY_FOLDER: z.string().trim().default('giftora'),
  CASHFREE_APP_ID: z.string().trim().optional(),
  CASHFREE_SECRET_KEY: z.string().trim().optional(),
  CASHFREE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  CASHFREE_API_VERSION: z.string().trim().default('2023-08-01')
}).parse(process.env);
