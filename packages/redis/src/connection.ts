import env from "./env/vars";

// Pass options to BullMQ so each consumer owns both of its sockets.
export const workerConnection = {
  host: env.variables.REDIS_HOST,
  port: env.variables.REDIS_PORT,
  password: env.variables.REDIS_PASSWORD,
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
};
