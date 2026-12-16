import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';

import healthRoute from './routes/health.js';

const app = express();
const PORT = process.env.PORT || 5000;

// --- Security middleware (applied before any route) ---

// Sets secure HTTP headers: CSP, HSTS, X-Frame-Options, etc.
app.use(helmet());

// Only allow requests from our actual frontend, never '*'.
// In production FRONTEND_URL must be set (e.g. https://vibeops.vercel.app).
if (!process.env.FRONTEND_URL && process.env.NODE_ENV === 'production') {
  throw new Error('FRONTEND_URL must be set in production');
}
app.use(
  cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true, // needed so the browser sends our httpOnly cookie
  })
);

// General rate limit on everything. Specific routes (auth, analyze) will
// get stricter limits added later, on top of this one.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(generalLimiter);

app.use(express.json({ limit: '100kb' })); // cap body size, avoid giant payloads
app.use(cookieParser());

// --- Routes ---
app.use('/health', healthRoute);

// --- Fallback error handler (never leak stack traces to the client) ---
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`VibeOps API listening on port ${PORT}`);
});