// Learn more: https://docs.expo.dev/guides/customizing-metro/
const fs = require('fs');
const http = require('http');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

/**
 * Development only: reach the API and object storage through the Metro server.
 *
 * A phone running Expo Go (often through `--tunnel`) cannot open localhost:4000
 * or localhost:9000 on this computer, but it can always reach Metro, so Metro
 * forwards these two prefixes:
 *
 *   /api/v1/*     -> the API             (DEV_API_TARGET, default http://127.0.0.1:4000)
 *   /__storage/*  -> object storage       (DEV_STORAGE_TARGET, default http://localhost:9000)
 *
 * Storage requests keep the storage host in the Host header so presigned upload
 * URLs still match their signature. Production builds never use this: they
 * talk to EXPO_PUBLIC_API_URL directly.
 */
const API_TARGET = new URL(process.env.DEV_API_TARGET || 'http://127.0.0.1:4000');
const STORAGE_TARGET = new URL(process.env.DEV_STORAGE_TARGET || 'http://localhost:9000');
/**
 * One line per forwarded request, to see what a phone is asking for:
 * DEV_PROXY_LOG=1 writes to the terminal, DEV_PROXY_LOG=<file> appends to a file.
 * (Expo's terminal UI swallows console.log from middleware, so write directly.)
 */
const LOG_TARGET = process.env.DEV_PROXY_LOG;
function log(line) {
  if (!LOG_TARGET) return;
  const text = `${new Date().toISOString()} [dev-proxy] ${line}\n`;
  if (LOG_TARGET === '1') process.stderr.write(text);
  else fs.appendFile(LOG_TARGET, text, () => {});
}

function forward(target, req, res, path) {
  const started = Date.now();
  const upstream = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path,
      headers: { ...req.headers, host: target.host },
    },
    (response) => {
      log(`${req.method} ${req.url} -> ${response.statusCode} (${Date.now() - started}ms) ua=${req.headers['user-agent'] || '-'}`);
      res.writeHead(response.statusCode || 502, response.headers);
      response.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    log(`${req.method} ${req.url} -> unreachable: ${err.message}`);
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: false,
        error: { code: 'DEV_PROXY_UNREACHABLE', message: `Metro could not reach ${target.origin}: ${err.message}`, requestId: 'dev-proxy' },
      }),
    );
  });
  req.pipe(upstream);
}

const previousEnhance = config.server && config.server.enhanceMiddleware;

config.server = {
  ...config.server,
  enhanceMiddleware: (metroMiddleware, server) => {
    const next = previousEnhance ? previousEnhance(metroMiddleware, server) : metroMiddleware;
    return (req, res, done) => {
      const url = req.url || '';
      if (url.startsWith('/api/v1/')) return forward(API_TARGET, req, res, url);
      if (url.startsWith('/__storage/')) return forward(STORAGE_TARGET, req, res, url.slice('/__storage'.length));
      return next(req, res, done);
    };
  },
};

module.exports = config;
