import { createApp } from "./app.factory.js";
import { JsonLogger } from "./common/logger.js";
import { ConfigError, loadConfig } from "./config/app-config.js";

async function bootstrap(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    // Configuration problems are reported without echoing values (they may contain secrets).
    const problems = error instanceof ConfigError ? error.problems : [String(error)];
    new JsonLogger("error").event("error", "config_invalid", { problems });
    process.exit(1);
  }

  const logger = new JsonLogger(config.logLevel);
  const app = await createApp(config, logger);
  await app.listen(config.port);
  logger.event("info", "api_listening", {
    port: config.port,
    env: config.nodeEnv,
    docs: config.docsEnabled ? `http://localhost:${config.port}/api/docs` : "disabled",
  });
}

bootstrap().catch((error: unknown) => {
  new JsonLogger("error").event("error", "bootstrap_failed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
