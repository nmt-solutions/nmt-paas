import { resolve } from "node:path";
import config from "../apps/web/next.config.ts";

// Next loads this only in the disposable copy at the root of the workspace.
export default {
  ...config,
  devIndicators: false,
  logging: { incomingRequests: false },
  webpack(options, { webpack }) {
    // Use local system fonts instead of downloading Google Fonts.
    options.plugins.push(
      new webpack.NormalModuleReplacementPlugin(
        /^next\/font\/google\/target\.css/,
        resolve("../apps/web/test/console/font.mjs"),
      ),
    );
    return options;
  },
};
