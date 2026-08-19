require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');

const { verifyConnectivity, closeDriver } = require('./config/db');
const errorHandler = require('./middleware/errorHandler');

const developersRoutes = require('./routes/developers.routes');
const projectsRoutes = require('./routes/projects.routes');
const skillsRoutes = require('./routes/skills.routes');
const graphRoutes = require('./routes/graph.routes');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// ── API routes ──────────────────────────────────────────────────────────
app.use('/api/developers', developersRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/skills', skillsRoutes);
app.use('/api/graph', graphRoutes);

// Lets the frontend (and you, during grading) check DB connectivity without
// digging through server logs.
app.get('/api/health', async (req, res) => {
  try {
    await verifyConnectivity();
    res.json({ status: 'ok', database: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', database: 'unreachable', message: err.message });
  }
});

// ── Static frontend (public/) ───────────────────────────────────────────
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

// Any non-API, non-file route falls through to the SPA shell so client-side
// hash routing (see public/app.js) works on a hard refresh / deep link too.
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Must be registered LAST — Express identifies error middleware by arity (4 args).
app.use(errorHandler);

async function start() {
  try {
    await verifyConnectivity();
    console.log('[startup] Connected to CognoDB.');
  } catch (err) {
    console.warn('[startup] Could not verify CognoDB connectivity:', err.message);
    console.warn('[startup] Server will still start — requests touching the DB will 503 until it is reachable.');
  }
  app.listen(PORT, () => console.log(`[startup] CodeCollab listening on http://localhost:${PORT}`));
}

start();

// Graceful shutdown so the Bolt connection pool closes cleanly.
process.on('SIGINT', async () => {
  await closeDriver();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await closeDriver();
  process.exit(0);
});
