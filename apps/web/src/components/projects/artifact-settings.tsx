"use client";

import { FormLoading } from "@/components/console-loading";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import settings from "@/config/artifacts.json";

const labels = {
  reserved: "Waiting for upload",
  uploading: "Uploading",
  ready: "Ready",
  failed: "Upload failed",
  unknown: "Check needed",
  removing: "Removal pending",
  removed: "Removed",
};
type Item = {
  id: string;
  name: string;
  bytes: number;
  sha256: string;
  state: keyof typeof labels;
  expired: boolean;
};

export function ArtifactSettings({
  projectId,
  service,
}: {
  projectId: number;
  service: { id: string; name: string };
}) {
  if (
    !settings.enabled ||
    !settings.passed.some((gate: string) => gate === "P10")
  )
    return null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Artifacts for ${service.name}`}
        >
          Artifacts
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold wrap-anywhere">
            {service.name} artifacts
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Private files for production
          </DialogDescription>
        </DialogHeader>
        <ArtifactFiles
          url={`/api/projects/${projectId}/services/${service.id}/artifacts`}
        />
      </DialogContent>
    </Dialog>
  );
}

async function sha256(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function message(status: number) {
  if (status === 409)
    return "This upload is pending. Check its status before trying again.";
  if (status === 410) return "Access expired. Try again.";
  if (status === 413) return "Choose a file between 1 byte and 8 MiB.";
  if (status === 429)
    return "Monthly transfer limit reached. Try again after the UTC reset.";
  if (status === 507)
    return "Artifact storage is full. Free up space to save more files.";
  if (status === 422) return "The file changed. Choose it again.";
  if (status === 400) return "Check the file name and try again.";
  if (status === 401 || status === 403 || status === 404)
    return "Access unavailable. Refresh the page.";
  return "Storage unavailable. Check the file status and try again.";
}

async function command(url: string, input: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    redirect: "error",
  });
  if (!response.ok) throw response.status;
  return response.json();
}

function ArtifactFiles({ url }: { url: string }) {
  const input = useRef<HTMLInputElement>(null);
  // Keep the same intent on a network retry, including a lost success reply.
  const requestId = useRef<string | null>(null);
  const [before, setBefore] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { data, isError, refetch } = useQuery<{
    items: Item[];
    more: boolean;
    uploadLimit: number;
  }>({
    queryKey: ["artifacts", url, before],
    queryFn: () => command(url, { action: "list", before }),
    gcTime: 0,
    retry: false,
  });

  async function transfer(item?: Item, check = false) {
    setBusy(true);
    setError("");
    try {
      if (item && check) {
        await command(url, { action: "check", id: item.id });
      } else if (!item) {
        const file = input.current?.files?.[0];
        if (!file || !data || !file.size || file.size > data.uploadLimit)
          throw 413;
        const hash = await sha256(await file.arrayBuffer());
        requestId.current ??= crypto.randomUUID();
        const grant = await command(url, {
          action: "upload",
          requestId: requestId.current,
          name: file.name,
          bytes: file.size,
          sha256: hash,
        });
        if (!grant.completed) {
          const response = await fetch(url, {
            method: "PUT",
            headers: {
              Authorization: "Bearer " + grant.token,
              "Content-Type": "application/octet-stream",
            },
            body: file,
            redirect: "error",
          });
          if (!response.ok) {
            if ([410, 413, 422, 502].includes(response.status))
              requestId.current = null;
            throw response.status;
          }
        }
        requestId.current = null;
        setBefore(undefined);
        if (input.current) input.current.value = "";
      } else {
        const grant = await command(url, { action: "download", id: item.id });
        const response = await fetch(url, {
          headers: { Authorization: "Bearer " + grant.token },
          redirect: "error",
        });
        if (!response.ok) throw response.status;
        const bytes = await response.arrayBuffer();
        if (
          bytes.byteLength !== item.bytes ||
          (await sha256(bytes)) !== item.sha256
        )
          throw 422;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([bytes], { type: "application/octet-stream" }),
        );
        link.download = item.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    } catch (reason) {
      setError(message(typeof reason === "number" ? reason : 503));
    } finally {
      await refetch();
      setBusy(false);
    }
  }

  if (isError)
    return (
      <div role="alert">
        Files unavailable.{" "}
        <Button variant="outline" onClick={() => refetch()}>
          Retry
        </Button>
      </div>
    );
  if (!data) return <FormLoading label="Loading files…" />;
  return (
    <>
      <form
        className="grid min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void transfer();
        }}
      >
        <label className="text-sm font-medium" htmlFor="artifact-file">
          Choose file{" "}
          <span className="text-muted-foreground">· Up to 8 MiB</span>
        </label>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Input
            id="artifact-file"
            className="h-10 flex-1 basis-48 text-sm"
            ref={input}
            onChange={() => {
              requestId.current = null;
              setError("");
            }}
            required
            disabled={busy}
            type="file"
          />
          <Button disabled={busy} type="submit">
            Upload
          </Button>
        </div>
      </form>
      {before && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setBefore(undefined)}
        >
          Latest files
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          Verifying file…
        </p>
      )}
      {!data.items.length ? (
        <p className="text-sm text-muted-foreground">No files yet</p>
      ) : (
        <ul className="min-w-0 divide-y">
          {data.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center gap-2 py-3 text-sm"
            >
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium wrap-anywhere">{item.name}</p>
                <p className="text-xs text-muted-foreground">
                  <span>
                    {item.state === "reserved" && item.expired
                      ? "Expired"
                      : labels[item.state]}
                  </span>{" "}
                  · {item.bytes.toLocaleString()} bytes
                </p>
                <details className="mt-1 text-xs text-muted-foreground">
                  <summary className="cursor-pointer">SHA-256</summary>
                  <code className="break-all">{item.sha256}</code>
                </details>
              </div>
              {(item.state === "unknown" ||
                (item.state === "uploading" && item.expired)) && (
                <Button
                  disabled={busy}
                  size="sm"
                  variant="outline"
                  aria-label={"Check " + item.name}
                  onClick={() => transfer(item, true)}
                >
                  Check
                </Button>
              )}
              {item.state === "ready" && (
                <Button
                  disabled={busy}
                  size="sm"
                  variant="outline"
                  aria-label={"Download " + item.name}
                  onClick={() => transfer(item)}
                >
                  Download
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.more && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setBefore(data.items.at(-1)?.id)}
        >
          Older files
        </Button>
      )}
    </>
  );
}
