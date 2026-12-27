import AppDetails from "@/components/apps/app-details";

export default async function AppPage({
  params,
}: {
  params: Promise<{ projectId: string; appId: string }>;
}) {
  const { projectId, appId } = await params;
  return <AppDetails projectId={Number(projectId)} appId={Number(appId)} />;
}
