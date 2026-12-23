"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTRPC } from "@/trpc/client";
import { ServiceFields, type Service } from "./service-fields";

export function CreateProject() {
  const [name, setName] = useState("");
  const [services, setServices] = useState<Service[]>([]);
  const trpc = useTRPC();
  const router = useRouter();
  const create = useMutation(
    trpc.project.create.mutationOptions({
      onSuccess: () => router.push("/projects"),
    }),
  );

  return (
    <form
      className="glass-panel space-y-5 p-5 sm:p-7"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate({ name, services });
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="project-name" className="text-sm font-medium">
          Project name
        </Label>
        <Input
          id="project-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={80}
        />
      </div>
      <ServiceFields services={services} onChange={setServices} />
      <p className="text-sm text-muted-foreground">
        Creating projects and services is free. Nothing starts running.{" "}
        <Link
          href="/account"
          className="font-medium text-primary hover:underline"
        >
          Shared limits
        </Link>
      </p>
      {create.isError && (
        <p role="alert">
          {create.error.data?.code === "TOO_MANY_REQUESTS"
            ? create.error.message
            : "Couldn’t create the project. Check your projects before retrying."}
        </p>
      )}
      <Button
        type="submit"
        disabled={
          !name.trim() ||
          services.some((service) => !service.name.trim()) ||
          create.isPending ||
          create.isSuccess
        }
      >
        {create.isPending ? "Creating…" : "Create project"}
      </Button>
    </form>
  );
}
