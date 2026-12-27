import config from "../../apps/web/next.config.ts";

// Next loads this only in the disposable copy under the workspace root.
export default {
  ...config,
  devIndicators: false,
  logging: { incomingRequests: false },
};
