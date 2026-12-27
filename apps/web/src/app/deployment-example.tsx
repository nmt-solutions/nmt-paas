import { Box, Check, GitBranch, GitCommitHorizontal } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const steps = [
  { label: "Repository cloned", duration: "2s" },
  { label: "Dependencies installed", duration: "14s" },
  { label: "Build completed", duration: "8s" },
  { label: "Container started", duration: "1s" },
];

const buildOutput = [
  "$ npm run build",
  "Building for production…",
  "128 modules transformed",
  "Writing files to dist/",
  "Build completed in 8s",
];

const runtimeOutput = [
  "$ npm start",
  "Starting storefront",
  "Listening on port 3000",
  "GET /         200   18ms",
  "GET /products 200   26ms",
];

function ExampleLogs({ lines }: { lines: string[] }) {
  return (
    <pre className="rounded-xl border bg-card px-4 py-3 font-mono text-xs leading-7 whitespace-pre-wrap text-foreground sm:text-[13px]">
      {lines.map((line, index) => (
        <span key={line} className={index === 0 ? "text-primary" : undefined}>
          {line}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

export function DeploymentExample() {
  return (
    <section
      id="example"
      aria-label="Example deployment"
      className="glass-panel min-w-0 scroll-mt-28 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
        <h2 className="flex items-center gap-2.5 font-brand text-sm font-semibold tracking-tight">
          <span className="grid size-7 place-items-center rounded-lg bg-primary text-white dark:bg-[#354ed9]">
            <Box className="size-4" />
          </span>
          Deployment
        </h2>
        <span className="text-xs text-muted-foreground">Example project</span>
      </div>
      <Tabs defaultValue="overview" className="gap-5 p-4 sm:p-6">
        <TabsList aria-label="Example deployment" className="w-full">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="build">Build logs</TabsTrigger>
          <TabsTrigger value="runtime">Runtime</TabsTrigger>
        </TabsList>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-brand text-lg font-medium tracking-tight">
            storefront
          </span>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <GitBranch className="size-3.5" />
              main
            </span>
            <span className="flex items-center gap-1 font-mono">
              <GitCommitHorizontal className="size-4" />
              4d81b2c
            </span>
          </div>
        </div>
        <TabsContent value="overview">
          <ol className="divide-y rounded-xl border bg-card px-4">
            {steps.map(({ label, duration }) => (
              <li
                key={label}
                className="flex min-h-11 items-center gap-3 text-[13px] font-medium"
              >
                <span className="grid size-5 place-items-center rounded-full bg-success/10 text-success">
                  <Check className="size-3.5" strokeWidth={2.5} />
                </span>
                {label}
                <span className="ml-auto font-mono text-xs text-muted-foreground">
                  {duration}
                </span>
              </li>
            ))}
          </ol>
        </TabsContent>
        <TabsContent value="build">
          <ExampleLogs lines={buildOutput} />
        </TabsContent>
        <TabsContent value="runtime">
          <ExampleLogs lines={runtimeOutput} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
