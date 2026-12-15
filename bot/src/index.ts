import { loadConfig } from './config';
import { ArbEngine } from './engine';
import { logger } from './logger';

async function main(): Promise<void> {
  const config = loadConfig();
  logger.info(
    {
      mode: config.mode,
      chain: config.chainName,
      dryRun: config.dryRun,
      minProfitUsd: config.strategy.minProfitUsd,
      maxLoanUsd: config.strategy.maxLoanUsd,
      preferredProvider: config.strategy.preferredProvider,
      storage: config.databaseUrl ? 'postgres' : 'json',
      cache: config.redisUrl ? 'redis' : 'none',
    },
    'Starting flash arb bot',
  );

  const engine = new ArbEngine(config);
  await engine.start();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    await engine.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason: String(reason) }, 'Unhandled rejection');
  });
}

main().catch((error) => {
  logger.error(
    { error: error instanceof Error ? error.stack ?? error.message : String(error) },
    'Fatal startup error',
  );
  process.exit(1);
});
