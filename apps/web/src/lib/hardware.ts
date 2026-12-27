import type { ServiceHardware } from "@repo/database/schema";

export function capacity(bytes: number) {
  if (bytes < 1_000_000_000) {
    return bytes / 1_000_000 + " MB";
  }

  return bytes / 1_000_000_000 + " GB";
}

export function sizeLabel(
  size: Pick<ServiceHardware, "cpuMillicores" | "memoryBytes" | "milliCu">,
) {
  return `${size.cpuMillicores / 1000} vCPU · ${capacity(size.memoryBytes)} · ${size.milliCu / 1000} CU`;
}
