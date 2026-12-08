import 'reflect-metadata';

import { createApp } from '../common/bootstrap';
import { GatewayEnv, loadConfig } from '../common/config';
import { createLogger } from '../common/observability';
import { GatewayModule } from './gateway.module';

async function main() {
  const config = loadConfig(GatewayEnv);
  const logger = createLogger(config.LOG_LEVEL, 'map-api-gateway');
  const app = await createApp({
    module: GatewayModule.forRoot(config),
    config,
    logger,
    prefix: 'api',
    cors: true,
    swagger: {
      title: 'Jalat Map API',
      path: 'api/docs',
      apiKey: true,
      description:
        'Maps, geocoding (Khmer and English) and routing for Cambodia, built from OpenStreetMap.\n\n' +
        'Send your key in the `x-api-key` header. Every response is `{statusCode, message, data, meta}`; errors are ' +
        '`{statusCode, message, errorCode, details?, requestId}`. `meta.datasetVersion` names the OSM snapshot the answer ' +
        'was computed on.\n\nMap data © OpenStreetMap contributors (ODbL). Administrative boundaries: OCHA COD-AB Cambodia.'
    }
  });
  await app.listen(config.PORT, '0.0.0.0');
  logger.log(`map-api-gateway listening on :${config.PORT}`, 'Bootstrap');
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
