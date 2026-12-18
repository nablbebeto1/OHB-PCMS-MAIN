import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { initDb } from './server/db/client.ts';
import { ensureSchema } from './server/db/schema.ts';
import { seedDatabase } from './server/db/seed.ts';
import { createAuthRouter } from './server/routes/auth.ts';
import { createCampaignsRouter } from './server/routes/campaigns.ts';
import { createGeographyRouter } from './server/routes/geography.ts';
import { createImportsRouter } from './server/routes/imports.ts';
import { createAdminRouter, createTeamsAndSocMobRouter, createZeroDoseRouter } from './server/routes/modules.ts';
import { createBrandingRouter } from './server/routes/branding.ts';
import { createExcelSyncRouter } from './server/routes/excelSync.ts';
import { createReportsRouter } from './server/routes/reports.ts';
import { createSecurityAreasRouter } from './server/routes/securityAreas.ts';
import { createSmtpRouter } from './server/routes/smtp.ts';
import { createSurveillanceRouter } from './server/routes/surveillance.ts';
import { createUsersRouter } from './server/routes/users.ts';
import { createVaccinesRouter } from './server/routes/vaccines.ts';
import { createAdminStructuresRouter } from './server/routes/adminStructures.ts';
import { startScheduledBackupWorker } from './server/services/backupService.ts';

function getAllowedCorsOrigins(): string[] {
  const raw = process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || '';
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (process.env.APP_URL) parsed.push(process.env.APP_URL.trim());
  return Array.from(new Set(parsed));
}

async function startServer() {
  if (process.env.TIMEZONE) {
    process.env.TZ = process.env.TIMEZONE;
  }

  const db = await initDb();
  await ensureSchema(db);
  await seedDatabase(db);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: `${Math.max(10, Number(process.env.MAX_UPLOAD_SIZE_MB || 25))}mb` }));

  // Environment-based CORS handling for split local development & production domains
  const allowedOrigins = getAllowedCorsOrigins();
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Requested-With');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  const mountApi = (prefix: string) => {
    app.get(`${prefix}/health`, (_req: Request, res: Response) => {
      res.json({
        status: 'ok',
        app: process.env.APP_NAME || 'OHB-PCMS',
        env: process.env.APP_ENV || process.env.NODE_ENV || 'development',
        dialect: db.dialect,
        timezone: process.env.TIMEZONE || 'Africa/Addis_Ababa',
        timestamp: new Date().toISOString(),
      });
    });

    app.use(`${prefix}/auth`, createAuthRouter(db));
    app.use(`${prefix}/users`, createUsersRouter(db));
    app.use(`${prefix}/geography`, createGeographyRouter(db));
    app.use(`${prefix}/campaigns`, createCampaignsRouter(db));
    app.use(`${prefix}/reports`, createReportsRouter(db));
    app.use(`${prefix}/vaccines`, createVaccinesRouter(db));
    app.use(`${prefix}/security-areas`, createSecurityAreasRouter(db));
    app.use(`${prefix}/surveillance`, createSurveillanceRouter(db));
    app.use(`${prefix}/zero-dose`, createZeroDoseRouter(db));
    app.use(`${prefix}/operations`, createTeamsAndSocMobRouter(db));
    app.use(`${prefix}/imports`, createImportsRouter(db));
    app.use(`${prefix}/excel-sync`, createExcelSyncRouter(db));
    app.use(`${prefix}/admin`, createAdminRouter(db));
    app.use(`${prefix}/smtp`, createSmtpRouter(db));
    app.use(`${prefix}/branding`, createBrandingRouter(db));
    app.use(`${prefix}/admin-structures`, createAdminStructuresRouter(db));
  };

  // Prevent browser/CDN caching of live API responses
  app.use(['/api', '/api/v1'], (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // Mount both /api/v1 (canonical) and /api (matching VITE_API_BASE_URL=http://127.0.0.1:4949/api)
  mountApi('/api/v1');
  mountApi('/api');

  // API error handler (never leaks raw SQL/stack traces)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (process.env.DEBUG === 'true') {
      console.error('[API Error]', err);
    }
    res.status(500).json({ detail: 'An internal server error occurred while processing your request.' });
  });

  const standaloneBackend = process.env.BACKEND_MODE === 'standalone';
  if (!standaloneBackend) {
    if (process.env.NODE_ENV !== 'production') {
      const hmrDisabled = process.env.ENABLE_HMR !== 'true';
      if (hmrDisabled) {
        app.get('/@vite/client', (_req: Request, res: Response) => {
          res.type('application/javascript').send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {
  constructor(err) {
    if (err && console && console.error) console.error('[Vite Error]', err);
  }
}
`);
        });
      }
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          ...(hmrDisabled ? { hmr: false, ws: false } : {}),
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(
        express.static(distDir, {
          setHeaders(res, filePath) {
            if (filePath.endsWith('index.html') || filePath.endsWith('.csv')) {
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            }
          },
        })
      );
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const host = standaloneBackend ? (process.env.BACKEND_HOST || '127.0.0.1') : '0.0.0.0';
  const port = standaloneBackend
    ? Number(process.env.BACKEND_PORT || 4949)
    : Number(process.env.PORT || 3000);

  startScheduledBackupWorker(db);

  app.listen(port, host, () => {
    console.log(
      `${process.env.APP_NAME || 'OHB-PCMS'} server running on http://${host}:${port} (env=${process.env.APP_ENV || 'development'}, db=${db.dialect})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start OHB-PCMS server:', err);
  process.exit(1);
});
