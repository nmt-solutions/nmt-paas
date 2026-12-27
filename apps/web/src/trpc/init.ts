import { initTRPC, TRPCError } from "@trpc/server";
import {
  ConsoleIdentity,
  readConsoleSession,
} from "@/services/console-session";
import { hasVerification } from "@/services/admin-verification";
import { managementLimit, rateMessage } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import superjson from "superjson";

// ConsoleIdentity reads the session from the current Next request.
export const createTRPCContext = () => {
  const context = Effect.gen(function* () {
    const userInfo = (yield* readConsoleSession) ?? { user: null };
    if (userInfo.user && userInfo.permissions?.includes("admin")) {
      return {
        userInfo,
        verified: yield* hasVerification(userInfo),
      };
    }
    return { userInfo };
  });
  return Effect.runPromise(context.pipe(Effect.provide(ConsoleIdentity.layer)));
};

// Avoid exporting the entire t-object
// since it's not very descriptive.
// For instance, the use of a t variable
// is common in i18n libraries.
const t = initTRPC
  .context<
    Awaited<ReturnType<typeof createTRPCContext>> & { resHeaders?: Headers }
  >()
  .create({
    /**
     * @see https://trpc.io/docs/server/data-transformers
     */
    transformer: superjson,
  });

// Base router and procedure helpers
export const createTRPCRouter = t.router;
export const baseProcedure = t.procedure;

export const authenticatedProcedure = t.procedure.use(async (opts) => {
  const {
    ctx: { userInfo },
  } = opts;

  if (!userInfo?.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Your session ended. Log in again.",
    });
  }

  // A batch invokes the middleware once for every logical request.
  const refusal = await Effect.runPromise(managementLimit(userInfo.user.id));
  if (refusal) {
    const retry = refusal.headers.get("Retry-After");
    if (retry) opts.ctx.resHeaders?.set("Retry-After", retry);
    throw new TRPCError({
      code: retry ? "TOO_MANY_REQUESTS" : "SERVICE_UNAVAILABLE",
      message: retry ? rateMessage : "Account unavailable.",
    });
  }

  return opts.next({
    ...opts,
    ctx: { ...opts.ctx, userInfo },
  });
});

export const adminProcedure = authenticatedProcedure.use(async (opts) => {
  if (!opts.ctx.userInfo.permissions?.includes("admin")) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Operator access required.",
    });
  }
  if (opts.type === "mutation" && !opts.ctx.verified) {
    throw verificationRequired();
  }

  return opts.next(opts);
});

export function verificationRequired() {
  return new TRPCError({
    code: "PRECONDITION_REQUIRED",
    message: "Verify your identity to continue.",
  });
}
