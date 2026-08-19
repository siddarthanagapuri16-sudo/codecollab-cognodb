/**
 * Owns exactly one Neo4j driver instance for the whole process.
 *
 * CognoDB speaks the Bolt protocol and openCypher, so we talk to it with the
 * official `neo4j-driver` package — no custom SDK needed. A single `driver`
 * manages a connection pool internally; we must NOT create a new driver per
 * request, only new *sessions* (sessions are cheap, drivers are not).
 */
require('dotenv').config();
const neo4j = require('neo4j-driver');

const URI = process.env.COGNODB_URI;
const USER = process.env.COGNODB_USER || 'cognodb';
const PASSWORD = process.env.COGNODB_PASSWORD;
const DATABASE = process.env.COGNODB_DATABASE || undefined; // undefined -> driver default

if (!URI || !PASSWORD) {
  // We don't throw here — the server should still boot so /api/health can
  // report a clear "misconfigured" error instead of crashing on import.
  console.warn(
    '[db] COGNODB_URI / COGNODB_PASSWORD are not set. Copy .env.example to .env and fill them in.'
  );
}

const driver = neo4j.driver(URI, neo4j.auth.basic(USER, PASSWORD || ''), {
  maxConnectionPoolSize: 50,
  connectionAcquisitionTimeout: 15000, // ms
  disableLosslessIntegers: false, // keep Neo4j Integer type; we convert explicitly (see utils/neo4jMappers.js)
});

/** Throws if the driver cannot reach CognoDB. Used at startup and in /api/health. */
async function verifyConnectivity() {
  await driver.verifyConnectivity();
}

/** Call once, on process shutdown. */
async function closeDriver() {
  await driver.close();
}

/**
 * Get a new session. Sessions are lightweight and NOT thread-safe/shared —
 * open one per logical unit of work (usually: per request) and always close
 * it in a `finally` block.
 *
 * @param {'READ'|'WRITE'} mode
 */
function getSession(mode = 'READ') {
  return driver.session({
    defaultAccessMode: mode === 'WRITE' ? neo4j.session.WRITE : neo4j.session.READ,
    database: DATABASE,
  });
}

module.exports = { driver, getSession, verifyConnectivity, closeDriver, neo4j };
