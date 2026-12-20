import cookieParser from 'cookie-parser';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { env } from './config/env.js';
import routes from './routes/index.js';
import { notFound, errorHandler } from './middleware/errors.js';

const app = express();

// Trust Render reverse proxy
app.set('trust proxy', 1);

const origins = env.CLIENT_ORIGINS.split(',').map(v => v.trim());

app.disable('x-powered-by');

app.use(helmet());

// CORS Configuration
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

// Rate Limiting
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

app.use(cookieParser());

app.use(
  express.json({
    limit: '1mb',
    verify: (req, res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

// Health Check Route
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Giftora API is running successfully',
  });
});

// API Routes
app.use('/api/v1', routes);

// Error Handling
app.use(notFound);
app.use(errorHandler);

export default app;