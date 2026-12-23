"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import type { SecretList } from "@/services/scoped-secrets";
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

export function SecretSettings({
  projectId,
  service,
}: {
  projectId: number;
  service: { id: string; name: string };
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Secrets for ${service.name}`}
        >
          Secrets
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere text-xl font-semibold">
            {service.name} secrets
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Production · You can replace a saved value, but you can’t view it.
          </DialogDescription>
        </DialogHeader>
        <SecretForm
          url={`/api/projects/${projectId}/services/${service.id}/secrets`}
        />
      </DialogContent>
    </Dialog>
  );
}

type Item = SecretList["items"][number];

function SecretForm({ url }: { url: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<Item>();
  const [editing, setEditing] = useState<Item>();
  const pastedValue = useRef<string | null>(null);
  const [multiline, setMultiline] = useState(false);
  const { data, isError, refetch } = useQuery({
    queryKey: ["secrets", url],
    async queryFn(): Promise<SecretList> {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Secrets unavailable");
      return response.json();
    },
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  if (isError)
    return (
      <p role="alert">
        Secrets are unavailable. Reopen the service to try again.
      </p>
    );
  if (!data)
    return <p className="text-sm text-muted-foreground">Loading secrets…</p>;

  function clearPaste() {
    pastedValue.current = null;
    setMultiline(false);
  }

  function edit(item?: Item) {
    clearPaste();
    setEditing(item);
    setError("");
    setVerified(undefined);
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    const text = event.clipboardData.getData("text/plain");
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    const length = field.value.length - (end - start) + text.length;
    if (length > field.maxLength) {
      event.preventDefault();
      field.setCustomValidity("Use a value of up to 16,384 characters.");
      field.reportValidity();
      return;
    }
    if (!/[\r\n]/.test(text)) return;

    // Password fields strip newlines. Keep this paste outside the rendered
    // form and discard it on submit, cancellation or a change of secret.
    event.preventDefault();
    pastedValue.current =
      field.value.slice(0, start) + text + field.value.slice(end);
    setMultiline(true);
  }

  async function submit(body: string, check?: Item) {
    setPending(true);
    setError("");
    setVerified(undefined);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        redirect: "error",
      });
      if (response.status === 204) {
        setVerified(check);
      } else if (check) {
        setError("Could not verify this version. Check access and try again.");
      } else if (response.status === 409) {
        setError(
          editing
            ? "This version changed. Review the latest version before updating."
            : "That name is already in use.",
        );
      } else {
        setError("Could not save this secret.");
      }
    } catch {
      setError(
        check
          ? "Could not verify this version."
          : "Could not confirm the save. Check the version before retrying.",
      );
    } finally {
      if (!check) setEditing(undefined);
      await refetch();
      setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const action = editing
      ? { action: "update", id: editing.id, version: editing.version }
      : { action: "create", name: fields.get("name") };
    // Send directly without putting the value in React state or a mutation cache.
    const body = JSON.stringify({
      ...action,
      environmentId: data.environmentId,
      value: pastedValue.current ?? fields.get("value"),
    });
    clearPaste();
    form.reset();
    void submit(body);
  }

  return (
    <div className="min-w-0 space-y-4 text-sm">
      {data.items.length === 0 ? (
        <p>No secrets yet</p>
      ) : (
        <ul className="divide-y">
          {data.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center gap-2 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium wrap-anywhere">{item.name}</p>
                <p className="text-xs text-muted-foreground">
                  Version {item.version}
                </p>
                {verified?.id === item.id &&
                  verified.version === item.version && (
                    <p role="status" className="text-xs text-success">
                      Version {item.version} verified
                    </p>
                  )}
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                aria-label={`Check ${item.name}`}
                onClick={() =>
                  submit(
                    JSON.stringify({
                      action: "verify",
                      id: item.id,
                      version: item.version,
                      environmentId: data.environmentId,
                    }),
                    item,
                  )
                }
              >
                Check
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                aria-label={`Update ${item.name}`}
                onClick={() => edit(item)}
              >
                Update
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        key={editing?.id ?? "create"}
        method="post"
        autoComplete="off"
        className="grid gap-3 border-t pt-4"
        onSubmit={save}
      >
        {editing ? (
          <p className="font-medium wrap-anywhere">Update {editing.name}</p>
        ) : (
          <label className="grid min-w-0 gap-1">
            Secret name
            <Input
              name="name"
              required
              disabled={pending}
              pattern="[A-Za-z_][A-Za-z0-9_]*"
              maxLength={128}
              placeholder="API_TOKEN"
              spellCheck={false}
            />
          </label>
        )}
        {multiline ? (
          <div className="flex items-center justify-between gap-2">
            <p role="status">Multiline value pasted</p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={clearPaste}
            >
              Clear
            </Button>
          </div>
        ) : (
          <label className="grid min-w-0 gap-1">
            Secret value
            <Input
              name="value"
              required
              disabled={pending}
              type="password"
              autoComplete="new-password"
              maxLength={16_384}
              onPaste={paste}
              onInput={(event) => event.currentTarget.setCustomValidity("")}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {editing && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => edit()}
            >
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={pending}>
            {editing ? "Save new version" : "Save secret"}
          </Button>
        </div>
      </form>
    </div>
  );
}
