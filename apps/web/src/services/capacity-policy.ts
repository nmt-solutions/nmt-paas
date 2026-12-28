import "server-only";
import * as Schema from "effect/Schema";
import type {
  PhysicalReservation,
  ResourceStarts,
  NodeOccupancy,
} from "@repo/database/schema";
import { approvedReports, reviewedProfiles } from "./hardware-profiles";
import { catalog, planTerms } from "./platform-catalog";

type Start = typeof ResourceStarts.$inferSelect;
type HardwareRequest = Pick<Start, "plan" | "workload" | "hardware">;
type Inventory = typeof NodeOccupancy.$inferSelect;

const defaults = catalog.admissionDefaults;
const amount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const readResizeCu = Schema.decodeUnknownSync(
  Schema.Int.check(Schema.isGreaterThan(0)),
);
const readAllocation = Schema.decodeUnknownSync(
  Schema.Struct({
    cpuMillicores: amount,
    memoryBytes: amount,
    dataBytes: amount,
    scratchBytes: amount,
    filesystemBytes: amount,
    protectedBytes: amount,
    imageBytes: amount,
    cacheBytes: amount,
  }),
);
function margin(value: number, floor = 0) {
  return Math.max(
    floor,
    Math.ceil((value * (100 + defaults.measuredOverheadSafetyPercent)) / 100),
  );
}

// Kata rounds guest RAM up, while the Linux manager rounds the outer
// cgroup limit down. Reserve whole pages for both parts on the x86_64 host.
function pageBytes(bytes: number) {
  return Math.ceil(bytes / 4096) * 4096;
}

// The writer and successor never run together. Hold enough of each resource
// for either one, including a possibly larger measured sandbox overhead.
export function resizeAllocation(
  current: PhysicalReservation,
  next: PhysicalReservation,
) {
  const held = readAllocation(current);
  return {
    cpuMillicores: Math.max(held.cpuMillicores, next.cpuMillicores),
    memoryBytes: Math.max(held.memoryBytes, next.memoryBytes),
    dataBytes: Math.max(held.dataBytes, next.dataBytes),
    scratchBytes: Math.max(held.scratchBytes, next.scratchBytes),
    imageBytes: Math.max(held.imageBytes, next.imageBytes),
    cacheBytes: Math.max(held.cacheBytes, next.cacheBytes),
    filesystemBytes: Math.max(held.filesystemBytes, next.filesystemBytes),
    protectedBytes: Math.max(held.protectedBytes, next.protectedBytes),
  };
}

function totals(items: PhysicalReservation[]) {
  let cpu = 0;
  let memory = 0;
  let persistent = 0;
  let scratch = 0;
  let images = 0;
  let cache = 0;
  for (const item of items) {
    cpu += item.cpuMillicores;
    memory += item.memoryBytes;
    persistent += item.dataBytes + item.protectedBytes + item.filesystemBytes;
    images += item.imageBytes;
    cache += item.cacheBytes;
    scratch += item.scratchBytes;
  }
  return {
    cpu,
    memory,
    persistent,
    cache,
    disk: persistent + images + scratch,
  };
}

// Both admission and Account include committed and uncertain reservations.
// Only signed runtime measurements contribute to billed CU-hours.
export function accountAllocation(held: Start[]) {
  let active = 0;
  let steady = 0;
  let scratch = 0;
  let builds = 0;
  let attempts = 0;
  let maintenance = 0;
  let overlaps = 0;
  const apps = new Map<string, number>();
  for (const item of held) {
    if (item.workload === "maintenance") {
      maintenance++;
      continue;
    }
    const resize = item.execution?.resizeHold;
    const milliCu = resize
      ? Math.max(item.hardware.milliCu, readResizeCu(resize.milliCu))
      : item.hardware.milliCu;
    active += milliCu;
    switch (item.workload) {
      case "build":
        builds++;
        scratch += item.hardware.storageBytes;
        break;
      case "task-attempt":
      case "customer-hook-attempt":
        attempts++;
        scratch += item.hardware.storageBytes;
        break;
      case "frontend":
      case "backend": {
        // Charge both allocations to active compute and the host. The
        // larger of the two sizes still occupies one steady service.
        const previous = apps.get(item.serviceId) ?? 0;
        if (previous) overlaps++;
        const size = Math.max(previous, milliCu);
        steady += size - previous;
        apps.set(item.serviceId, size);
        break;
      }
      default:
        steady += milliCu;
    }
  }
  return { active, steady, scratch, builds, attempts, maintenance, overlaps };
}

export function accountFits(held: Start[], request: Start) {
  const terms = planTerms(request.plan);
  const { active, steady, scratch, builds, attempts, maintenance, overlaps } =
    accountAllocation([...held, request]);
  return (
    active <= terms.maxActiveCu * 1000 &&
    overlaps <= catalog.executionDefaults.maxReplacementOverlapPerOwner &&
    steady <= terms.maxSteadyLongLivedCu * 1000 &&
    scratch <= terms.maxActiveScratchBytes &&
    builds <= terms.maxConcurrentBuilds &&
    attempts <= terms.maxConcurrentTasksAndHooks &&
    maintenance <= catalog.executionDefaults.maxConcurrentMaintenancePerOwner
  );
}

export function startDemands(request: HardwareRequest, evidence: unknown) {
  const profiles = reviewedProfiles(evidence);
  const { hardware, workload } = request;
  const platformWork = workload === "build" || workload === "maintenance";
  const reports = approvedReports(
    profiles,
    workload,
    hardware.profileId,
    platformWork ? undefined : hardware.storageBytes,
  );
  const demands = [];
  for (const report of reports) {
    if (
      !report.measurements ||
      report.cpuMillicores !== hardware.cpuMillicores ||
      report.memoryBytes !== hardware.memoryBytes ||
      report.storageBytes !== hardware.storageBytes
    )
      continue;
    demands.push(
      physicalDemand(
        request,
        profiles,
        report.measurements,
        report.passed.includes("P07"),
      ),
    );
  }
  return demands;
}

type Profiles = ReturnType<typeof reviewedProfiles>;

function physicalDemand(
  request: HardwareRequest,
  profiles: Profiles,
  measurements: NonNullable<Profiles[number]["measurements"]>,
  storageVerified: boolean,
) {
  const terms = planTerms(request.plan);
  const { hardware, workload } = request;
  const { p99 } = measurements;
  // Platform work is shared. A light profile must not lower the safety
  // reserve measured for the same node during a heavier workload mix.
  const platform = { cpuMillicores: 0, memoryBytes: 0, diskBytes: 0 };
  for (const profile of profiles) {
    const sample = profile.measurements;
    if (
      sample?.hostId !== measurements.hostId ||
      sample.bundleDigest !== measurements.bundleDigest
    )
      continue;
    platform.cpuMillicores = Math.max(
      platform.cpuMillicores,
      margin(sample.p99.platformCpuMillicores),
    );
    platform.memoryBytes = Math.max(
      platform.memoryBytes,
      margin(sample.p99.platformMemoryBytes),
    );
    platform.diskBytes = Math.max(
      platform.diskBytes,
      margin(sample.p99.platformDiskBytes),
    );
  }

  const temporary =
    workload === "task-attempt" ||
    workload === "customer-hook-attempt" ||
    workload === "build" ||
    workload === "maintenance";
  const memoryOverhead = margin(
    p99.memoryBytes,
    defaults.perSandboxMemoryOverheadFloorBytes,
  );
  const allocation = {
    cpuMillicores:
      hardware.cpuMillicores +
      margin(p99.cpuMillicores, defaults.perSandboxCpuOverheadFloorMillicores),
    memoryBytes: pageBytes(hardware.memoryBytes) + pageBytes(memoryOverhead),
    dataBytes: temporary ? 0 : hardware.storageBytes,
    scratchBytes: temporary ? hardware.storageBytes : 0,
    filesystemBytes: margin(
      p99.filesystemBytes,
      defaults.instanceFilesystemOverheadFloorBytes,
    ),
    protectedBytes: margin(
      p99.protectedBytes,
      workload === "database" ? defaults.databaseProtectedStorageFloorBytes : 0,
    ),
    // No digest is pinned yet. Budget simultaneous compressed and expanded
    // copies plus measured staging overhead until publication can bound them.
    imageBytes:
      terms.maxOciArchiveBytes +
      terms.maxUnpackedImageBytes +
      margin(p99.imageBytes),
    // This subset of the image allocation also counts against the cache cap.
    cacheBytes: terms.maxUnpackedImageBytes,
  };

  return {
    storageVerified,
    hostId: measurements.hostId,
    bundleDigest: measurements.bundleDigest,
    platform,
    allocation,
  };
}

export function nodeFits(
  available: {
    cpuMillicores: number;
    memoryBytes: number;
    storageBytes: number;
  },
  request: Start,
  allocation: PhysicalReservation,
  heldOnNode: Pick<Start, "allocation" | "plan" | "workload">[],
  inventory: Inventory[],
) {
  const { workload } = request;
  const all = [allocation];
  const free =
    request.plan === "Free" && workload !== "maintenance" ? [allocation] : [];
  for (const held of heldOnNode) {
    const allocation = readAllocation(held.allocation);
    all.push(allocation);
    if (held.plan === "Free" && held.workload !== "maintenance")
      free.push(allocation);
  }

  for (const item of inventory) {
    const hold = {
      cpuMillicores: item.cpuMillicores,
      memoryBytes: item.memoryBytes,
      dataBytes: item.dataBytes,
      protectedBytes: item.systemBytes,
      filesystemBytes: 0,
      scratchBytes: 0,
      imageBytes: item.cacheBytes,
      cacheBytes: item.cacheBytes,
    };
    all.push(hold);
    if (item.freePool) free.push(hold);
  }
  const used = totals(all);
  const pooled = totals(free);
  const freeShare = defaults.freePoolCpuAndMemoryPercentMaximum / 100;
  if (
    used.cpu > available.cpuMillicores ||
    used.memory > available.memoryBytes ||
    used.disk > available.storageBytes ||
    used.cache > defaults.nodeImageCacheMaximumBytes ||
    pooled.cpu > available.cpuMillicores * freeShare ||
    pooled.memory > available.memoryBytes * freeShare ||
    pooled.persistent >
      (available.storageBytes *
        defaults.freePoolPersistentStoragePercentMaximum) /
        100
  ) {
    return false;
  }

  return true;
}
