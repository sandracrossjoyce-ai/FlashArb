import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { ArbEngine } from '../engine';
import type { BotConfig } from '../config';
import { logger } from '../logger';

export class ApiServer {
  private readonly app: FastifyInstance;

  constructor(
    private readonly engine: ArbEngine,
    private readonly config: BotConfig,
  ) {
    this.app = Fastify({ logger: false, trustProxy: false });
    this.registerRoutes();
  }

  private registerRoutes(): void {
    this.app.addHook('onSend', async (_request, reply, payload) => {
      reply.header('cache-control', 'no-store');
      return payload;
    });

    this.app.get('/api/health', async () => ({ ok: true, ts: Date.now() }));

    this.app.get('/api/dashboard', async () => this.engine.getDashboard());

    this.app.get('/api/status', async () => this.engine.getStatus());

    this.app.get('/api/opportunities', async () => {
      const dashboard = this.engine.getDashboard();
      return { items: dashboard.opportunities };
    });

    this.app.get('/api/trades', async () => {
      const dashboard = this.engine.getDashboard();
      return { items: dashboard.trades };
    });

    this.app.post('/api/control/pause', async (request, reply) => {
      if (!this.authorized(request)) {
        return reply.code(401).send({ ok: false, error: 'unauthorized' });
      }
      return { ok: true, status: this.engine.pause('manual') };
    });

    this.app.post('/api/control/resume', async (request, reply) => {
      if (!this.authorized(request)) {
        return reply.code(401).send({ ok: false, error: 'unauthorized' });
      }
      return { ok: true, status: this.engine.resume() };
    });
  }

  private authorized(request: FastifyRequest): boolean {
    const configured = this.config.api.adminToken;
    const header = request.headers['x-admin-token'];
    const token = Array.isArray(header) ? header[0] : header;

    if (configured) {
      return typeof token === 'string' && token === configured;
    }

    return (
      request.ip === '127.0.0.1' ||
      request.ip === '::1' ||
      request.ip === '::ffff:127.0.0.1'
    );
  }

  async start(): Promise<void> {
    await this.app.listen({
      host: this.config.api.host,
      port: this.config.api.port,
    });
    logger.info(
      { host: this.config.api.host, port: this.config.api.port },
      'Bot API listening',
    );
  }

  async close(): Promise<void> {
    await this.app.close();
  }
}
