import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { createApp } from './app';
import { env } from './config/env';
import { initSocketHub } from './lib/socketHub';
import { prisma } from './lib/prisma';
import { getCorsOriginValidator } from './middleware/security';
import { startScheduledBackups } from './services/backupService';
import { ensureAccountingConfigColumn } from './services/accountingNormalizer';

const app = createApp();
const server = http.createServer(app);

export const io = new SocketIOServer(server, {
  cors: {
    origin: getCorsOriginValidator(),
    credentials: true,
  },
});

initSocketHub(io);

server.listen(env.PORT, () => {
  console.log(`Server listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  void ensureAccountingConfigColumn();
  startScheduledBackups();
});

// Never let one failed background task (e.g. the database briefly unreachable) stop the server.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
});

// Release PostgreSQL pooler connections promptly during Render rolling deploys/restarts
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, closing HTTP server and database connections...`);
  io.close();
  server.close(async () => {
    try {
      await prisma.$disconnect();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(async () => {
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  }, 5_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
