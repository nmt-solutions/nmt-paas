"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import toast from "@/components/toast/toast";
import type { submissionResult } from "@/services/deployment-dispatch";
import {
  clearDeploymentSubmissionId,
  getDeploymentSubmissionId,
} from "./deployment-submission";

export type DeploymentSubmissionResult = ReturnType<typeof submissionResult>;

// Both admission screens share lookup, identity lifetime and safe presentation.
// Mutation inputs and navigation stay with the screen that owns them.
export function useDeploymentSubmission(scope: string, acceptedTitle: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [isResolving, setIsResolving] = useState(false);
  const unconfirmed = () =>
    toast({
      title: "Could not confirm deployment",
      description:
        "Try again to check the same request without creating a duplicate.",
      variant: "warning",
    });
  const resolve = async () => {
    const submissionId = getDeploymentSubmissionId(scope);
    setIsResolving(true);
    try {
      const result = await queryClient.fetchQuery({
        ...trpc.deployment.submission.queryOptions({ submissionId }),
        staleTime: 0,
      });
      return { submissionId, result };
    } catch {
      unconfirmed();
      return undefined;
    } finally {
      setIsResolving(false);
    }
  };
  const present = (result: DeploymentSubmissionResult) => {
    if (result.outcome !== "uncertain") clearDeploymentSubmissionId(scope);
    const titles = {
      accepted: acceptedTitle,
      rejected: "Deployment rejected",
      uncertain: "Deployment saved",
      superseded: "A newer deployment was requested",
    };
    toast({
      title: titles[result.outcome],
      description: result.message,
      variant: result.outcome === "accepted" ? "success" : "warning",
    });
  };
  return { resolve, present, unconfirmed, isResolving };
}
