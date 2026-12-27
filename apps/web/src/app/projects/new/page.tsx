import GitHubImport from "@/components/repositories/new-project";
import { privateImports } from "@/config/deployment-mode";
import { CreateProject } from "@/components/projects/create-project";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default async function NewProjectPage({
  searchParams,
}: PageProps<"/projects/new">) {
  const { source } = await searchParams;
  if (!privateImports) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4">
        {source === "github" && (
          <section className="glass-panel p-5 sm:p-7">
            <GitHubImport />
          </section>
        )}
        <p className="text-sm text-muted-foreground">
          Create a project, then connect GitHub under Source for each service.
        </p>
        <CreateProject />
      </div>
    );
  }

  return (
    <Tabs
      defaultValue={source === "github" ? "github" : "services"}
      className="mx-auto w-full max-w-3xl gap-4"
    >
      <TabsList aria-label="New project" className="w-full sm:w-fit">
        <TabsTrigger value="services" className="sm:px-4">
          Choose services
        </TabsTrigger>
        <TabsTrigger value="github" className="sm:px-4">
          Import from GitHub
        </TabsTrigger>
      </TabsList>
      {/* Keep the draft in memory, but load repositories only on request. */}
      <TabsContent
        value="services"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        <CreateProject />
      </TabsContent>
      <TabsContent value="github" className="glass-panel p-5 sm:p-7">
        <GitHubImport />
      </TabsContent>
    </Tabs>
  );
}
