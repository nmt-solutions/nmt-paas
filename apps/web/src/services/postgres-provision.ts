import "server-only";
import { catalog } from "./platform-catalog";
import type { PostgresReview } from "./postgres-admission";

// Only new volumes use the provisioning default. A retained volume always
// reopens on its own pin unless an upgrade has passed the handoff checks.
export function initialEngine(review: PostgresReview) {
  return { version: catalog.runtime.postgresql, image: review.image };
}
