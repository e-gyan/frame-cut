import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { SERVER_PORT, ensureStorageDirectories } from './server/config/constants.ts';
import { authRouter } from './server/routes/auth.ts';
import { channelsRouter } from './server/routes/channels.ts';
import { creatorRouter } from './server/routes/creator.ts';
import { driveRouter } from './server/routes/drive.ts';
import { mediaRouter } from './server/routes/media.ts';
import { projectsRouter } from './server/routes/projects.ts';
import { channelStore } from './server/repositories/channelRepository.ts';
import { projectStore } from './server/repositories/projectRepository.ts';
import { publishStore } from './server/repositories/publishRepository.ts';

async function bootstrapServer() {
  ensureStorageDirectories();
  await Promise.all([projectStore.init(), channelStore.init(), publishStore.init()]);

  const app = express();
  const httpServer = http.createServer(app);

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'framecut-studio',
      maxClipDurationSec: 300,
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/media', mediaRouter);
  app.use('/api/channels', channelsRouter);
  app.use('/api/creator', creatorRouter);
  app.use('/api/drive', driveRouter);

  // Global error handler returning structured JSON for API failures (including Multer upload limits)
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      res.status(400).json({ error: err.message || 'Request failed.' });
      return;
    }
    next(err);
  });

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(SERVER_PORT, '0.0.0.0', () => {
    console.log(`FrameCut server listening on http://0.0.0.0:${SERVER_PORT}`);
  });
}

bootstrapServer().catch((err) => {
  console.error('Failed to start FrameCut server:', err);
  process.exit(1);
});
