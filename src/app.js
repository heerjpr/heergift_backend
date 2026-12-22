import cookieParser from 'cookie-parser';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';

import { env } from './config/env.js';
import routes from './routes/index.js';
import {
  notFound,
  errorHandler,
} from './middleware/errors.js';

const app = express();


// Trust Render reverse proxy
app.set('trust proxy', 1);

// Allowed frontend origins
const origins = env.CLIENT_ORIGINS
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

app.disable('x-powered-by');

app.use(helmet());

// CORS configuration
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || origins.includes(origin)) {
        return cb(null, true);
      }

      cb(
        Object.assign(new Error('Origin not allowed'), {
          status: 403,
        })
      );
    },
    credentials: true,
  })
);

// Rate limiter
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 200,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many requests',
    },
  })
);

// Cookie parser
app.use(cookieParser());

// JSON parser
app.use(
  express.json({
    limit: '1mb',
    verify: (req, res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

// Health check
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Heergift Collection API is running successfully',
  });
});

// API routes
app.use('/api/v1', routes);

// Error handlers
app.use(notFound);
app.use(errorHandler);

export default app;