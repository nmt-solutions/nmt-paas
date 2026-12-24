import { TaskRun } from "@/components/projects/task-run";

export default async function RunPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  return <TaskRun key={runId} runId={runId} />;
}
