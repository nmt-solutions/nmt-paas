import type { hook, resources, retryPolicy } from "./contract.js";

export class TaskWait {
  constructor(
    readonly seconds: number,
    readonly checkpoint: unknown,
  ) {}
}

export type TaskContext<Progress = unknown> = {
  checkpoint: Progress | undefined;
  waitFor: (seconds: number, progress: Progress) => TaskWait;
};

type Hook<Input> = typeof hook.Type & {
  run: (payload: Input, context: { runId: string }) => void | Promise<void>;
};

type Task<Input, Output, Progress> = {
  id: string;
  run: (
    payload: Input,
    context: TaskContext<Progress>,
  ) => Output | TaskWait | Promise<Output | TaskWait>;
  resources?: typeof resources.Type;
  retry?: typeof retryPolicy.Type;
  onFailure?: Hook<Input>;
  onCancel?: Hook<Input>;
  serialization?: "json";
};

// Only values created by this SDK instance are definitions. Plain objects
// with matching fields and ordinary helpers must stay ordinary exports.
export const definitions = new WeakSet<object>();

export function task<Input, Output, Progress = unknown>(
  options: Task<Input, Output, Progress>,
) {
  const definition = Object.freeze({ ...options });
  definitions.add(definition);
  return definition;
}
