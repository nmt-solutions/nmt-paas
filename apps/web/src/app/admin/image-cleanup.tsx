"use client";

import { VerifyIdentity } from "@/components/auth/verify-identity";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";

export function ImageCleanup() {
  const trpc = useTRPC();
  const plan = useQuery(
    trpc.admin.imageCleanup.queryOptions(undefined, {
      retry: false,
      refetchOnMount: "always",
    }),
  );
  const cleanup = useMutation({
    ...trpc.admin.removeImage.mutationOptions(),
    onSettled: () => plan.refetch(),
  });
  const selection = cleanup.variables;
  if (
    plan.isPending ||
    plan.error?.data?.code === "FORBIDDEN" ||
    plan.data?.length === 0
  )
    return null;
  return (
    <section
      aria-label="Image cleanup"
      className="glass-panel space-y-4 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Image cleanup</h2>
        <Button
          variant="outline"
          size="sm"
          disabled={plan.isFetching}
          onClick={() => void plan.refetch()}
        >
          Refresh
        </Button>
      </div>
      {plan.isError ? (
        <p role="alert">Images unavailable. Refresh to try again.</p>
      ) : (
        plan.data.map((item) => (
          <article
            key={item.revision}
            className="space-y-2 border-t pt-4 text-sm [overflow-wrap:anywhere]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold">
                  {item.project} / {item.service}{" "}
                  <span className="font-mono text-xs font-normal text-muted-foreground">
                    {item.image.slice(7, 19)}
                  </span>
                </h3>
                <p role="status">{item.reason}</p>
                {item.checkOnly && (
                  <p className="text-muted-foreground">
                    Storage is still counted.
                  </p>
                )}
              </div>
              {item.selection && (
                <Button
                  disabled={cleanup.isPending || plan.isFetching}
                  variant="outline"
                  size="sm"
                  onClick={() => cleanup.mutate(item.selection!)}
                >
                  {item.checkOnly
                    ? "Check removal"
                    : item.selection.previous
                      ? "Retry removal"
                      : "Remove image"}
                </Button>
              )}
            </div>
            <details className="text-muted-foreground">
              <summary className="cursor-pointer text-primary">
                Image details
              </summary>
              <p className="font-mono text-xs">{item.image}</p>
              <p>{item.bytes.toLocaleString()} bytes</p>
            </details>
          </article>
        ))
      )}
      {selection && cleanup.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={cleanup.reset}
          onVerified={() => cleanup.mutate(selection)}
        />
      ) : (
        cleanup.isError && (
          <p role="alert">The image may have changed. Refresh to check.</p>
        )
      )}
    </section>
  );
}
