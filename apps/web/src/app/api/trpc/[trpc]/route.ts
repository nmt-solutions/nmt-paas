import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import activation from "@/config/activation.json";
import { privateImports } from "@/config/deployment-mode";
import { createTRPCContext } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";

const privateRequests = new Set([
  "deployment.deploy",
  "deployment.retryPublication",
  "app.redeploy",
]);

const handler = (req: Request) =>
  fetchRequestHandler({
    endpoint: "/api/trpc",
    req,
    router: appRouter,
    createContext: async ({ info, resHeaders }) => {
      const context = await createTRPCContext();
      if (
        context.userInfo.user &&
        !privateImports &&
        info.calls.some(({ path }) => privateRequests.has(path))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Use the service release action to deploy.",
        });
      }
      if (
        context.userInfo.user &&
        !activation.publicWorkloads &&
        info.calls.some(({ path }) => path === "project.requestStart")
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Public workload admission is closed.",
        });
      }
      return { ...context, resHeaders };
    },
  });

export { handler as GET, handler as POST };
