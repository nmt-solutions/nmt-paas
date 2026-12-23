"use client";

import { AppWindow, Database, ListChecks, Server } from "lucide-react";
import type { ProjectServices } from "@repo/database/schema";
import { Input } from "@/components/ui/input";

export type Service = Pick<
  typeof ProjectServices.$inferSelect,
  "kind" | "name"
>;

const options = [
  { kind: "frontend", label: "Frontend", icon: AppWindow },
  { kind: "backend", label: "Backend", icon: Server },
  { kind: "database", label: "Database", icon: Database },
  { kind: "job", label: "Job service", icon: ListChecks },
] as const;

export function ServiceFields({
  taken,
  services,
  onChange,
}: {
  taken?: ReadonlySet<Service["kind"]>;
  services: Service[];
  onChange: (services: Service[]) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-3 text-sm font-medium">
        {taken ? "Services" : "Services (optional)"}
      </legend>
      <div
        className={
          taken
            ? "grid grid-cols-2 gap-2"
            : "grid grid-cols-2 gap-2 sm:grid-cols-4"
        }
      >
        {options.map(({ kind, label, icon: Icon }) => {
          const disabled = taken?.has(kind);
          return (
            <label
              key={kind}
              className="flex cursor-pointer items-center gap-2 rounded-lg border bg-card px-2 py-3 text-sm hover:bg-muted has-checked:border-primary has-checked:bg-primary/5 has-disabled:cursor-default has-disabled:border-border has-disabled:bg-muted has-disabled:text-muted-foreground sm:px-3"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                disabled={disabled}
                checked={
                  disabled || services.some((service) => service.kind === kind)
                }
                onChange={(event) => {
                  if (event.target.checked) {
                    onChange([...services, { kind, name: label }]);
                  } else {
                    onChange(
                      services.filter((service) => service.kind !== kind),
                    );
                  }
                }}
              />
              <Icon className="hidden size-4 text-muted-foreground sm:block" />
              {label}
            </label>
          );
        })}
      </div>
      {services.map((service) => {
        const option = options.find(({ kind }) => kind === service.kind);
        return (
          <label
            key={service.kind}
            className="mt-3 grid items-center gap-2 text-sm sm:grid-cols-[9rem_1fr]"
          >
            {option?.label} name
            <Input
              required
              maxLength={80}
              value={service.name}
              onChange={(event) => {
                const name = event.target.value;
                onChange(
                  services.map((item) =>
                    item === service ? { ...item, name } : item,
                  ),
                );
              }}
            />
          </label>
        );
      })}
    </fieldset>
  );
}

export function ServiceRow({ service }: { service: Service }) {
  const option = options.find(({ kind }) => kind === service.kind);
  if (!option) return null;

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3 py-3">
      <option.icon className="size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="font-brand font-medium">{service.name}</p>
        {service.name !== option.label && (
          <p className="text-xs text-muted-foreground">{option.label}</p>
        )}
      </div>
      <span className="text-xs text-muted-foreground">Not running</span>
    </div>
  );
}
