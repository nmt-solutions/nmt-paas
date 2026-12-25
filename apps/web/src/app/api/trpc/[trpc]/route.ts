import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import activation from "@/config/activation.json";
import { createTRPCContext } from "@/trpc/init";
import { appRouter } from "@/trpc/routers/_app";

// Hosted sign-in (P15) and public workload admission (#122) are independent.
const workloadRequests = new Set([
  "project.requestStart",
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
        !activation.publicWorkloads &&
        info.calls.some(({ path }) => workloadRequests.has(path))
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
