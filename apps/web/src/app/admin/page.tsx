import { DisposableTargets } from "./disposable-targets";
import { TestRuntimes } from "./test-runtimes";

export default function AdminPage() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <TestRuntimes />
      <DisposableTargets />
    </div>
  );
}
