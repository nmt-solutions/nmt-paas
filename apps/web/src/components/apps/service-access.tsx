"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { deploymentStatusLabel } from "@/utils/deployment-status";
import type { Command } from "@/services/service-credentials";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Scope = {
  projectId: number;
  projectName: string;
  serviceId: number;
  serviceName: string;
};

type Credential = {
  id: string;
  expiresAt: string;
  lastUsedAt: string | null;
  rotatedAt: string | null;
  expired: boolean;
  revokedAt: string | null;
};

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

export function ServiceAccess({
  projectId,
  projectName,
  serviceId,
  serviceName,
}: Scope) {
  const service = `/api/projects/${projectId}/services/${serviceId}`;
  const endpoint = `${service}/credential`;
  const statusPath = `${service}/production/status`;
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["credential", projectId, serviceId],
    queryFn: async ({ signal }): Promise<Credential | null> => {
      const response = await fetch(endpoint, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Access unavailable");
      return (await response.json()).credential;
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [confirmation, setConfirmation] = useState<{
    action: "rotate" | "revoke";
    id: string;
  }>();
  const rotating = confirmation?.action === "rotate";

  // Keep the one-time response out of query and mutation caches.
  async function change(command: typeof Command.Type) {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!response.ok) throw new Error();
      setSecret((await response.json()).secret);
    } catch {
      setFailed(true);
    } finally {
      setConfirmation(undefined);
      await refetch();
      setPending(false);
    }
  }

  return (
    <section
      aria-label="Client credential"
      className="glass-panel space-y-5 p-5 text-sm sm:p-6"
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Client credential</h2>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending || isFetching}
            onClick={() => {
              setFailed(false);
              void refetch();
            }}
          >
            <RefreshCw className={isFetching ? "animate-spin" : ""} />
            Refresh
          </Button>
        </div>
        <p className="mt-1 break-words text-muted-foreground">
          {projectName} · Production · {serviceName}
        </p>
        <p className="mt-1 font-medium">Read deployment status</p>
      </div>
      {isError ? (
        <p role="alert">Access unavailable. Reload to try again.</p>
      ) : data === undefined ? (
        <p role="status">Checking access…</p>
      ) : (
        data && (
          <dl className="grid gap-4 border-t pt-4 sm:grid-cols-2 lg:grid-cols-4 [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:font-medium">
            <div>
              <dt>Status</dt>
              <dd>
                {data.revokedAt
                  ? "Revoked"
                  : data.expired
                    ? "Expired"
                    : "Active"}
              </dd>
            </div>
            <div>
              <dt>{data.revokedAt ? "Revoked on" : "Expires"}</dt>
              <dd>
                <Timestamp value={data.revokedAt ?? data.expiresAt} />
              </dd>
            </div>
            <div>
              <dt>Last used</dt>
              <dd>
                {data.lastUsedAt ? (
                  <Timestamp value={data.lastUsedAt} />
                ) : (
                  "Never"
                )}
              </dd>
            </div>
            {data.rotatedAt && (
              <div>
                <dt>Rotated</dt>
                <dd>
                  <Timestamp value={data.rotatedAt} />
                </dd>
              </div>
            )}
          </dl>
        )
      )}
      {!isError &&
        data !== undefined &&
        (data && !data.revokedAt && !data.expired ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmation({ action: "rotate", id: data.id })}
            >
              Rotate
            </Button>
            <Button
              variant="outline"
              className="text-destructive"
              disabled={pending}
              onClick={() => setConfirmation({ action: "revoke", id: data.id })}
            >
              Revoke
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={pending}
              onClick={() => change({ action: "issue", id: data?.id })}
            >
              Issue credential
            </Button>
            <p className="text-muted-foreground">Expires in 30 days.</p>
          </div>
        ))}
      {failed && (
        <p role="alert">
          Could not confirm the change. Check access before retrying.
        </p>
      )}
      <details className="text-muted-foreground">
        <summary className="w-fit cursor-pointer font-medium text-foreground">
          API details
        </summary>
        <p className="mt-2">
          Send the secret as a bearer token in the Authorization header.
        </p>
        <code className="mt-2 block break-all text-xs">GET {statusPath}</code>
      </details>
      {confirmation && (
        <ConfirmDialog
          open
          onOpenChange={() => setConfirmation(undefined)}
          title={rotating ? "Rotate credential?" : "Revoke credential?"}
          description={
            rotating
              ? "The current secret will stop working immediately. The new secret expires in 30 days."
              : "Clients using this secret will lose access immediately."
          }
          confirmLabel={rotating ? "Rotate credential" : "Revoke credential"}
          pending={pending}
          onConfirm={() => change(confirmation)}
        />
      )}
      {secret && (
        <OneTimeSecret
          secret={secret}
          statusPath={statusPath}
          close={() => {
            setSecret(undefined);
            void refetch();
          }}
        />
      )}
    </section>
  );
}

function OneTimeSecret({
  secret,
  statusPath,
  close,
}: {
  secret: string;
  statusPath: string;
  close: () => void;
}) {
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    try {
      const response = await fetch(statusPath, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: { Authorization: `Bearer ${secret}` },
      });
      if (response.status === 403) {
        setMessage("Access denied.");
        return;
      }
      if (!response.ok) throw new Error();
      const { deployment } = await response.json();
      setMessage(
        deployment
          ? `Deployment #${deployment.deploymentId} · ${deploymentStatusLabel(deployment.status)}`
          : "Access confirmed. No deployments yet.",
      );
    } catch {
      setMessage("Could not check access. Try again.");
    } finally {
      setChecking(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setMessage("Copied");
    } catch {
      setMessage("Allow clipboard access and try again.");
    }
  }

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">
            Save your secret
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Copy it to your secret manager now. You can’t retrieve it after
            closing this window.
          </DialogDescription>
        </DialogHeader>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Done
          </Button>
          <Button variant="outline" onClick={check} disabled={checking}>
            Check access
          </Button>
          <Button onClick={copy}>
            <Copy />
            Copy secret
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
