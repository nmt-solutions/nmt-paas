export function CapacityNotice({ queued = false }: { queued?: boolean }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-sm"
    >
      <strong>We’re at capacity.</strong>{" "}
      {queued
        ? "Your request is waiting for a worker."
        : "You can still save your settings and queue a request."}
    </p>
  );
}
