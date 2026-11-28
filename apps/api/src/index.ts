// Must stay first: it loads .env before any module reads process.env.
import { env } from './lib/env';

import express from 'express';
import cors from 'cors';
import { isAllowedOrigin } from './lib/cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { authRouter } from './routes/auth';
import { gigRouter } from './routes/gigs';
import { workerRouter } from './routes/workers';
import { applicationRouter } from './routes/applications';
import { escrowRouter, escrowCallbackRouter } from './routes/escrow';
import { adminRouter } from './routes/admin';
import { reviewRouter } from './routes/reviews';
import { matchingRouter } from './routes/matching';
import { messageRouter } from './routes/messages';
import { notificationRouter } from './routes/notifications';
import { skillRouter } from './routes/skills';
import { errorHandler } from './middleware/errorHandler';
import { authMiddleware } from './middleware/auth';
import { authLimiter, apiLimiter } from './middleware/rateLimit';
import { startEngineKeepAlive } from './lib/engineKeepAlive';

const app = express();

// Rate limiting identifies clients by IP. Behind Railway's proxy the socket
// address is the proxy's, so the first X-Forwarded-For hop must be trusted —
// but only in production, where we know a proxy is actually in front. Trusting
// it in development would let any client spoof its own address.
if (env.nodeEnv === 'production') {
  app.set('trust proxy', 1);
}

// Global middleware
app.use(helmet());
app.use(
  cors({
    origin: (origin, callback) =>
      // callback(null, false), not an Error. Passing an Error makes the cors
      // middleware throw into the generic handler, so a disallowed origin came
      // back as "Internal server error" with a 500 -- which reads as the
      // server being broken rather than the request being refused, and would
      // send someone debugging the wrong thing. false simply omits the CORS
      // headers, which is what actually blocks the browser.
      callback(null, isAllowedOrigin(origin, env.corsOrigins)),
    // Every authenticated call carries an Authorization header, so the browser
    // preflights it. Without a max age it preflighted every single request,
    // doubling the round trips to a gateway in Frankfurt. Two hours is the
    // most Chrome will honour.
    maxAge: 7200,
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(morgan('dev'));

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'ayira-api', timestamp: new Date().toISOString() });
});

// Public routes — the only ones reachable without a token, so the strictest
// budget applies here.
app.use('/api/auth', authLimiter, authRouter);

// Safaricom calls this and carries no credential of ours, so it must sit
// outside authMiddleware. It is secured by only acting on a CheckoutRequestID
// that already exists on a pending escrow — see the handler.
app.use('/api/escrow/callback', escrowCallbackRouter);

// Protected routes
app.use('/api', apiLimiter);
app.use('/api/gigs', authMiddleware, gigRouter);
app.use('/api/workers', authMiddleware, workerRouter);
app.use('/api/applications', authMiddleware, applicationRouter);
app.use('/api/escrow', authMiddleware, escrowRouter);
app.use('/api/admin', authMiddleware, adminRouter);
app.use('/api/reviews', authMiddleware, reviewRouter);
app.use('/api/match', authMiddleware, matchingRouter);
app.use('/api/messages', authMiddleware, messageRouter);
app.use('/api/notifications', authMiddleware, notificationRouter);
app.use('/api/skills', authMiddleware, skillRouter);

// Unknown API paths should be a clean 404 rather than falling through.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Error handler
app.use(errorHandler);

app.listen(env.apiPort, () => {
  console.log(`🚀 Ayira API running on http://localhost:${env.apiPort}`);

  // Production only: locally the engine is started by hand and need not be
  // kept awake. ENGINE_KEEPALIVE_MS=0 turns it off.
  if (env.nodeEnv === 'production') {
    startEngineKeepAlive(env.aiEngineUrl, Number(process.env.ENGINE_KEEPALIVE_MS ?? 240_000));
  }
});

export default app;
