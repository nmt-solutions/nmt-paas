import NewProject from "@/components/repositories/new-project";
import { CreateProject } from "@/components/projects/create-project";

export default function NewProjectPage() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <CreateProject />
      <div className="glass-panel p-2 sm:p-4">
        <NewProject />
      </div>
    </div>
  );
}
