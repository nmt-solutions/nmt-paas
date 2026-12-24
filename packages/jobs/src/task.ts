import type { resources, retryPolicy } from "./contract.js";

type Task<Input, Output> = {
  id: string;
  run: (payload: Input) => Output | Promise<Output>;
  resources?: typeof resources.Type;
  retry?: typeof retryPolicy.Type;
  serialization?: "json";
};

// Only values created by this SDK instance are definitions. Plain objects
// with matching fields and ordinary helpers must stay ordinary exports.
export const definitions = new WeakSet<object>();

export function task<Input, Output>(options: Task<Input, Output>) {
  const definition = Object.freeze({ ...options });
  definitions.add(definition);
  return definition;
}
