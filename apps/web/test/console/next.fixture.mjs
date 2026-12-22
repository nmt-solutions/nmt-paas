import config from "../apps/web/next.config.ts";

// Next loads this only in the disposable copy at the root of the workspace.
export default {
  ...config,
  devIndicators: false,
  logging: { incomingRequests: false },
};
