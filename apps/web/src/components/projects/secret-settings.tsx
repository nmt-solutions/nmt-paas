"use client";

import { FormLoading } from "@/components/console-loading";

import { useQuery } from "@tanstack/react-query";
import { EllipsisVerticalIcon } from "lucide-react";
import { useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import type { SecretList } from "@/services/scoped-secrets";
import { allowedConsumers, buildCanaryName } from "@/utils/secret-consumers";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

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
          variant="ghost"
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
            Production · Saved secrets stay hidden.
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
type Confirmation = { action: "rotate" | "revoke" | "recover"; item: Item };

const recoveryLabels = {
  saved: "Backed up",
  required: "Recovery required",
  unavailable: "Backup unavailable",
  recovered: "Recovered",
  revoked: "Revoked",
};
const accessLabels = {
  none: "No access",
  build: "Build only",
  runtime: "Server runtime",
  job: "Job tasks",
};

function confirmationCopy({ action, item }: Confirmation) {
  if (action === "recover") {
    const consumer = accessLabels[item.backup?.consumer ?? "none"];
    return {
      title: `Recover ${item.name}?`,
      description: `Restore the latest encrypted backup. Saved access will be ${consumer}.`,
      button: `Recover version ${item.backup?.version}`,
    };
  }
  if (action === "rotate") {
    return {
      title: `Rotate the key for ${item.name}?`,
      description:
        "The value and saved access stay the same. The old version stops working.",
      button: "Confirm rotation",
    };
  }
  const consumer = item.backup?.consumer ?? item.consumer;
  const impact = consumer ? accessLabels[consumer] + " will lose access. " : "";
  return {
    title: `Revoke ${item.name} version ${item.backup?.version ?? item.version}?`,
    description:
      impact +
      "This cannot be undone. Revoke the credential at its issuer too.",
    button: "Confirm revocation",
  };
}

function ConfirmSecretChange({
  change,
  pending,
  onCancel,
  onConfirm,
}: {
  change: Confirmation;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const copy = confirmationCopy(change);
  return (
    <div className="space-y-3 border-t pt-4">
      <p className="font-medium wrap-anywhere">{copy.title}</p>
      <p className="text-muted-foreground">
        {copy.description} No running workloads use this secret.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant={change.action === "revoke" ? "destructive" : "default"}
          disabled={pending}
          onClick={onConfirm}
        >
          {copy.button}
        </Button>
      </div>
    </div>
  );
}

// Native inputs silently drop line breaks and truncate long pastes.
function validatePaste(event: ClipboardEvent<HTMLInputElement>) {
  const field = event.currentTarget;
  const text = event.clipboardData.getData("text/plain");
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  const length = field.value.length - (end - start) + text.length;
  const multiline = /[\r\n]/.test(text);
  field.setCustomValidity("");
  if (length > field.maxLength) {
    const limit = field.maxLength.toLocaleString("en-US");
    field.setCustomValidity(`Use up to ${limit} characters.`);
  } else if (multiline && field.type !== "password") {
    field.setCustomValidity("Use a single line.");
  } else if (multiline) {
    event.preventDefault();
    return field.value.slice(0, start) + text + field.value.slice(end);
  } else {
    return;
  }
  event.preventDefault();
  field.reportValidity();
}

function clearValidation(event: FormEvent<HTMLInputElement>) {
  event.currentTarget.setCustomValidity("");
}

function SecretForm({ url }: { url: string }) {
  const [showPublic, setShowPublic] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<Item>();
  const [editing, setEditing] = useState<Item>();
  const [binding, setBinding] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>();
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
  if (!data) return <FormLoading label="Loading secrets…" />;

  function clearPaste() {
    pastedValue.current = null;
    setMultiline(false);
  }

  const options = allowedConsumers(data.kind);

  function edit(item?: Item, access = false) {
    clearPaste();
    setConfirmation(undefined);
    setEditing(item);
    setBinding(access);
    setError("");
    setVerified(undefined);
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    const value = validatePaste(event);
    if (value === undefined) return;

    // Password fields strip newlines. Keep this paste outside the rendered
    // form and discard it on submit, cancellation or a change of secret.
    pastedValue.current = value;
    setMultiline(true);
  }

  function confirm(action: Confirmation["action"], item: Item) {
    edit();
    setConfirmation({ action, item });
  }

  async function submit(
    body: string,
    check?: Item,
    updating = Boolean(editing),
  ) {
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
          updating
            ? "This version changed. Review the latest version before updating."
            : "That name is already in use.",
        );
      } else {
        setError(
          confirmation
            ? "Could not confirm this change. Review the current version and try again."
            : "Could not save this value.",
        );
      }
    } catch {
      setError(
        check
          ? "Could not verify this version."
          : "Could not confirm the save. Check the version before retrying.",
      );
    } finally {
      if (!check) {
        setConfirmation(undefined);
        setEditing(undefined);
        setBinding(false);
      }
      await refetch();
      setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const selected = fields.get("consumer");
    const consumer = selected === "none" ? null : selected;
    const name = editing?.name ?? fields.get("name");
    if (consumer === "build" && name === buildCanaryName) {
      setError("This name is reserved for builds. Choose another name.");
      return;
    }
    const action = editing
      ? {
          action: binding ? "bind" : "update",
          id: editing.id,
          version: editing.version,
        }
      : { action: "create", name };
    // Send directly without putting the value in React state or a mutation cache.
    const body = JSON.stringify({
      ...action,
      environmentId: data.environmentId,
      consumer: binding ? consumer : (consumer ?? undefined),
      value: binding ? undefined : (pastedValue.current ?? fields.get("value")),
    });
    clearPaste();
    form.reset();
    void submit(body);
  }

  return (
    <div className="min-w-0 space-y-4 text-sm">
      {data.kind === "frontend" && (
        <div className="flex flex-wrap gap-1">
          {[
            { label: "Private secrets", isPublic: false },
            { label: "Public configuration", isPublic: true },
          ].map(({ label, isPublic }) => (
            <Button
              key={label}
              aria-pressed={showPublic === isPublic}
              variant={showPublic === isPublic ? "secondary" : "ghost"}
              size="sm"
              disabled={pending}
              onClick={() => {
                edit();
                setShowPublic(isPublic);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {showPublic && data.kind === "frontend" ? (
        <PublicForm data={data} pending={pending} submit={submit} />
      ) : (
        <>
          {data.items.length === 0 ? (
            <p>No secrets yet</p>
          ) : (
            <ul className="divide-y">
              {data.items.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-1 py-2"
                >
                  <div className="min-w-0 basis-full space-y-0.5 sm:flex-1">
                    <p className="font-medium wrap-anywhere">{item.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Version {item.version}
                      {item.keyVersion && " · Key " + item.keyVersion} ·{" "}
                      {recoveryLabels[item.recovery]}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {accessLabels[item.consumer ?? "none"]}
                    </p>
                    {(item.recovery === "saved" ||
                      item.recovery === "recovered") &&
                      verified?.id === item.id &&
                      verified.version === item.version && (
                        <p role="status" className="text-xs text-success">
                          Version {item.version} verified
                        </p>
                      )}
                  </div>
                  {item.backup && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        aria-label={`Recover ${item.name}`}
                        onClick={() => confirm("recover", item)}
                      >
                        Recover
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        aria-label={`Revoke ${item.name}`}
                        onClick={() => confirm("revoke", item)}
                      >
                        Revoke
                      </Button>
                    </>
                  )}
                  {(item.recovery === "saved" ||
                    item.recovery === "recovered") && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        aria-label={`Check ${item.name}`}
                        onClick={() =>
                          submit(
                            JSON.stringify({
                              action: item.consumer ? "check" : "verify",
                              consumer: item.consumer ?? undefined,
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
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={pending}
                            aria-label={`More actions for ${item.name}`}
                            title="More actions"
                          >
                            <EllipsisVerticalIcon />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {options.length > 0 && (
                            <DropdownMenuItem onSelect={() => edit(item, true)}>
                              Access
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onSelect={() => confirm("rotate", item)}
                          >
                            Rotate key
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => confirm("revoke", item)}
                          >
                            Revoke
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {confirmation ? (
            <ConfirmSecretChange
              change={confirmation}
              pending={pending}
              onCancel={() => edit()}
              onConfirm={() => {
                const { action, item } = confirmation;
                const body = JSON.stringify({
                  action,
                  id: item.id,
                  version: item.version,
                  backupVersion: item.backup?.version,
                  environmentId: data.environmentId,
                });
                void submit(body, undefined, true);
              }}
            />
          ) : (
            <form
              key={
                binding ? "access-" + editing?.id : (editing?.id ?? "create")
              }
              method="post"
              autoComplete="off"
              className="grid gap-3 border-t pt-4"
              onSubmit={save}
            >
              {editing ? (
                <p className="font-medium wrap-anywhere">
                  {binding ? "Access for" : "Update"} {editing.name}
                </p>
              ) : (
                <label className="grid min-w-0 gap-1">
                  Secret name
                  <Input
                    name="name"
                    required
                    disabled={pending}
                    pattern="[A-Za-z_][A-Za-z0-9_]*"
                    maxLength={128}
                    onPaste={validatePaste}
                    onInput={clearValidation}
                    placeholder="API_TOKEN"
                    spellCheck={false}
                  />
                </label>
              )}
              {options.length > 0 && (binding || !editing) && (
                <label className="grid min-w-0 gap-1">
                  Used by
                  <select
                    name="consumer"
                    disabled={pending}
                    defaultValue={editing?.consumer ?? "none"}
                    className="h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base md:text-sm"
                  >
                    <option value="none">No access</option>
                    {options.map((key) => (
                      <option key={key} value={key}>
                        {accessLabels[key]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {binding ? (
                <p className="text-muted-foreground">
                  Saving access creates a new version with the same private
                  value.
                </p>
              ) : multiline ? (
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
                    onInput={clearValidation}
                  />
                </label>
              )}
              <p className="text-xs text-muted-foreground">
                Access is limited to this service. NMT credentials stay
                separate.
              </p>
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
                  {binding
                    ? "Save access"
                    : editing
                      ? "Save new version"
                      : "Save secret"}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function PublicForm({
  data,
  pending,
  submit,
}: {
  data: SecretList;
  pending: boolean;
  submit: (body: string, check?: Item, updating?: boolean) => Promise<void>;
}) {
  const [editing, setEditing] = useState<SecretList["publicValues"][number]>();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const action = editing
      ? { action: "updatePublic", id: editing.id, version: editing.version }
      : { action: "createPublic", name: fields.get("name") };
    void submit(
      JSON.stringify({
        ...action,
        environmentId: data.environmentId,
        value: fields.get("value"),
      }),
      undefined,
      Boolean(editing),
    );
    form.reset();
    setEditing(undefined);
  }

  return (
    <>
      <p className="text-muted-foreground">
        These values can be visible to visitors. Keep credentials private.
      </p>
      <ul className="divide-y">
        {data.publicValues.map((item) => (
          <li key={item.id} className="flex items-center gap-2 py-2">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="font-medium">{item.name}</p>
              <p className="text-muted-foreground">{item.value}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              aria-label={`Edit ${item.name}`}
              onClick={() => setEditing(item)}
            >
              Edit
            </Button>
          </li>
        ))}
      </ul>
      <form
        key={editing?.id ?? "new"}
        method="post"
        className="grid gap-3 border-t pt-4"
        onSubmit={save}
      >
        {editing ? (
          <p className="font-medium wrap-anywhere">Edit {editing.name}</p>
        ) : (
          <label className="grid min-w-0 gap-1">
            Public name
            <Input
              required
              name="name"
              pattern="[A-Za-z_][A-Za-z0-9_]*"
              maxLength={128}
              onPaste={validatePaste}
              onInput={clearValidation}
              disabled={pending}
            />
          </label>
        )}
        <label className="grid min-w-0 gap-1">
          Public value
          <Input
            required
            name="value"
            defaultValue={editing?.value}
            maxLength={16_384}
            onPaste={validatePaste}
            onInput={clearValidation}
            disabled={pending}
          />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          {editing && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setEditing(undefined)}
            >
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={pending}>
            Save public value
          </Button>
        </div>
      </form>
    </>
  );
}
