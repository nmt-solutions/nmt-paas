"use client";

import { useLinkStatus } from "next/link";
import type { ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";

// The route skeleton may itself still be in flight when the link is clicked.
export function LinkFeedback({
  children,
  label,
}: {
  children?: ReactNode;
  label: string;
}) {
  const { pending } = useLinkStatus();
  if (!pending) return children;
  return (
    <span
      role="status"
      aria-label={label}
      className="inline-flex shrink-0 items-center"
    >
      <Spinner />
    </span>
  );
}
