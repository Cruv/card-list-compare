import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import { initDb, persist, backupDb } from './db.js';
import { getJwtSecret } from './lib/jwtSecret.js';
import apiRateLimiter from './middleware/apiRateLimit.js';
import { requireJsonContentType, trimBody } from './middleware/validate.js';
import jsonBody from './middleware/jsonBody.js';
import authRoutes from './routes/auth.js';
import ownerRoutes from './routes/owners.js';
import deckRoutes from './routes/decks.js';
import snapshotRoutes from './routes/snapshots.js';
import sourceSyncRoutes from './routes/sourceSync.js';
import shareRoutes from './routes/share.js';
import sharedDeckRoutes from './routes/shared-decks.js';
import adminRoutes from './routes/admin.js';
import mpcRoutes from './routes/mpcautofill.js';
import printRoutes, { standalonePrintRouter, printBatchesRouter, printDownloadsRouter } from './routes/print.js';
import printProofRoutes from './routes/print-proofs.js';
import printStationRoutes from './routes/print-station.js';
import integrationTokenRoutes from './routes/integrationTokens.js';
import structuredDeckRoutes from './routes/structuredDecks.js';
import proposalRoutes from './routes/proposals.js';
import manasyncRouter, { startManaSyncRetryWorker } from './routes/manasync.js';
import { initIntegrationSchema } from './lib/integrationSchema.js';
import printStationManagementRoutes from './routes/print-station-management.js';
import { resetPrintStationManagement } from './lib/printStationManagement.js';
import { startNotificationScheduler } from './lib/notificationScheduler.js';
import { initDownloadQueue } from './lib/downloadQueue.js';
import { initializePrintGenerator } from './lib/printGenerator.js';
import { initPrintQueue } from './lib/printQueue.js';
import discordPrintBotRoutes, { discordPrintInteractionRouter } from './routes/discord-print-bot.js';
import { initDiscordPrintBotSchema } from './lib/discordPrintBot.js';

const app = express();
const PORT = process.env.PORT || 3001;
const startTime = Date.now();

// Resolve the JWT secret eagerly so a missing/weak secret is fatal at boot
// (in production) rather than silently signing forgeable tokens per-request.
try {
  getJwtSecret();
} catch (err) {
  console.error('FATAL:', err.message);
  process.exit(1);
}

// Trust first proxy (nginx/reverse proxy) for correct IP in rate limiting
app.set('trust proxy', 1);

// Gzip compression for API responses (before routes, after trust proxy)
app.use(compression({ level: 6, threshold: 512 }));

// Security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "https://card-images.archidekt.com", "https://cards.scryfall.io", "https://*.scryfall.io", "https://drive.google.com", "data:", "blob:"],
      connectSrc: ["'self'", "https://api.scryfall.com", "https://json.edhrec.com", "https://archidekt.com", "https://www.archidekt.com", "https://mpcfill.com"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// Rate-limit before parsing. Authenticated native station traffic has a separate
// bounded budget, so browser polling cannot starve receipts or recovery actions.
app.use('/api', apiRateLimiter);

// Input sanitization on /api routes
app.use('/api', requireJsonContentType);
app.use('/api/discord', discordPrintInteractionRouter);
app.use(jsonBody);
app.use('/api', trimBody);

// Health check (no auth; rate-limited by the global /api limiter above)
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: Math.floor((Date.now() - startTime) / 1000) });
});

app.use('/api/auth', authRoutes);
app.use('/api/owners', ownerRoutes);
app.use('/api/integrations/tokens', integrationTokenRoutes);
app.use('/api/integrations/v1', structuredDeckRoutes);
app.use('/api/decks', proposalRoutes);
app.use('/api/decks', sourceSyncRoutes);
app.use('/api/decks', deckRoutes);
app.use('/api/decks', snapshotRoutes);
app.use('/api/share', shareRoutes);
app.use('/api/shared-deck', sharedDeckRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/mpc', mpcRoutes);
// Station credentials are deliberately separate from user sessions.
app.use('/api/print-station', printStationRoutes);
app.use('/api/print-station-management', printStationManagementRoutes);
app.use('/api/print-station-management', discordPrintBotRoutes);
app.use('/api/decks', printRoutes);
app.use('/api/print-lists', standalonePrintRouter);
app.use('/api/print-batches', printBatchesRouter);
app.use('/api/print-downloads', printDownloadsRouter);
app.use('/api/print-proofs', printProofRoutes);
app.use('/api/manasync', manasyncRouter);

async function start() {
  await initDb();
  initIntegrationSchema();
  initDiscordPrintBotSchema();
  startManaSyncRetryWorker();
  resetPrintStationManagement();
  initDownloadQueue();
  initPrintQueue();
  // Preparing/updating Python must not delay the web app or break offline startup.
  if (process.env.PRINT_ENABLED !== 'false') {
    initializePrintGenerator().then(status => {
      console.log('[PrintGenerator]', status.available ? `Ready: ${status.revision}` : 'Unavailable', status.fallbackReason || '');
    }).catch(err => console.error('[PrintGenerator] Initialization failed:', err.message));
  }
  app.listen(PORT, () => {
    console.log(`CardListCompare server running on port ${PORT}`);
    startNotificationScheduler();
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

// Graceful shutdown: flush the in-memory DB and snapshot a backup before exit.
// (Data safety does not depend on this firing — persist() is atomic per write —
// but a clean stop refreshes the .bak. Effective once the container forwards
// signals to node; the entrypoint still needs a signal-forwarding init.)
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, flushing database before exit...`);
  try {
    persist();
    backupDb();
  } catch (err) {
    console.error('Error during shutdown flush:', err.message);
  }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
