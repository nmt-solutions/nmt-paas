"use client";

import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useTRPC } from "@/trpc/client";
import toast from "../toast/toast";
import { Button } from "../ui/button";

const ConnectGithub = () => {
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
