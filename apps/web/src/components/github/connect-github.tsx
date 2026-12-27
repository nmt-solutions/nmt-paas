"use client";

import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useTRPC } from "@/trpc/client";
import toast from "../toast/toast";
import { Button } from "../ui/button";

// Keep only a navigation hint in this tab. The callback verifies the user
// and the project list determines which services they may open.
const sourceKey = "github.sourceService";

export function githubReturnPath() {
  try {
    const serviceId = sessionStorage.getItem(sourceKey);
    sessionStorage.removeItem(sourceKey);
    if (serviceId) {
      return `/projects?source=${encodeURIComponent(serviceId)}`;
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return "/projects/new?source=github";
}

const ConnectGithub = ({ serviceId }: { serviceId?: string }) => {
  const trpc = useTRPC();
  const { mutate: connectGithub, isPending } = useMutation(
    trpc.github.connectGithub.mutationOptions(),
  );

  const handleConnect = () => {
    connectGithub(undefined, {
      onError: () => {
        toast({
          title: "Couldn’t connect to GitHub",
          description: "Please try again in a moment.",
        });
      },
      onSuccess: (res) => {
        if (res.redirect) {
          try {
            if (serviceId) {
              sessionStorage.setItem(sourceKey, serviceId);
            } else {
              sessionStorage.removeItem(sourceKey);
            }
          } catch {
            // GitHub authorization still works without tab storage.
          }
          window.location.href = res.url;
        }
      },
    });
  };

  return (
    <Button
      disabled={isPending}
      className="flex gap-2 items-center justify-center"
      onClick={handleConnect}
    >
      {isPending && <Loader2 data-slot="icon" className="animate-spin" />}
      <span>Connect GitHub</span>
    </Button>
  );
};

export default ConnectGithub;
