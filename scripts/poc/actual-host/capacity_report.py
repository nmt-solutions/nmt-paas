"""Generate planning classifications; never turn a fit calculation into acceptance."""

import datetime
import json
import math
import pathlib

REPOSITORY = pathlib.Path(__file__).resolve().parents[3]
DESTINATION = REPOSITORY / "docs/poc/evidence/2026-11-16-actual-host"
catalog = json.loads((REPOSITORY / "docs/config/platform-defaults.v1.json").read_text())
policy = catalog["admissionDefaults"]
memory = 16069545984
filesystem = 234039422976
cpu = 12000
audit = json.loads((DESTINATION / "owned-resource-audit.json").read_text())
disk_available = int(audit["cases"]["disk"]["stdout"].splitlines()[1].split()[3])
memory_reserve = max(
    policy["nodePlatformMemoryReserveMinimumBytes"],
    math.ceil(memory * policy["nodePlatformMemoryReservePercent"] / 100),
)
cpu_reserve = max(
    policy["nodePlatformCpuReserveMinimumMillicores"],
    math.ceil(cpu * policy["nodePlatformCpuReservePercent"] / 100),
)
disk_reserve = max(
    policy["nodeDiskReserveMinimumBytes"],
    math.ceil(filesystem * policy["nodeDiskReservePercent"] / 100),
)
eligible_memory = memory - memory_reserve
eligible_cpu = cpu - cpu_reserve
free_memory = eligible_memory * policy["freePoolCpuAndMemoryPercentMaximum"] // 100
free_cpu = eligible_cpu * policy["freePoolCpuAndMemoryPercentMaximum"] // 100
rows = []


def profile(kind, name, allocation, tested):
    reserved_memory = (
        math.ceil(allocation["memoryBytes"] / 4096) * 4096
        + policy["perSandboxMemoryOverheadFloorBytes"]
    )
    reserved_cpu = (
        allocation["cpuMillicores"] + policy["perSandboxCpuOverheadFloorMillicores"]
    )
    fits = reserved_memory <= eligible_memory and reserved_cpu <= eligible_cpu
    free_fits = reserved_memory <= free_memory and reserved_cpu <= free_cpu
    if not fits:
        status = "UNSUPPORTED_ON_THIS_HOST"
    elif name in ["free-256", "build-free", "pg-0.25-cu"]:
        status = "FAILED"
    else:
        status = "UNTESTED_FULL_PROFILE"
    rows.append(
        {
            "kind": kind,
            "id": name,
            **allocation,
            "minimumWholeSandboxReservation": {
                "memoryBytes": reserved_memory,
                "cpuMillicores": reserved_cpu,
            },
            "planningFitAfterNodeReserve": fits,
            "planningFitInDefaultFreePool": free_fits,
            "acceptance": status,
            "observedComponents": tested,
            "activationAllowed": False,
            "activationGate": "https://github.com/nmt-solutions/nmt-paas/issues/27",
        }
    )


for name, allocation in catalog["computeProfiles"].items():
    tested = "No full profile pressure test"
    if name == "free-256":
        tested = "50000/100000 CPU; memory.max 256000000; controlled OOM and FD test passed. Native guest PID limit failed; usable 256MB storage not accepted."
    profile("app-task-hook", name, allocation, tested)

for name, allocation in catalog["buildProfiles"].items():
    tested = "No real build at this profile"
    if name == "build-free":
        tested = "Actual rootless FE/BE/TS build, OCI export/import, execution and cancellation. Scratch available 2189979648 exceeds the 2000000000 selected bound; exact full profile not accepted."
    profile("build", name, allocation, tested)

for cu in catalog["postgresqlCatalog"]["fixedCuSizes"]:
    tested = "No full SQL/resource/pressure test at this size"
    if cu == 0.25:
        tested = "Full bounded SQL/connection/pgbench mix, 25000/100000 CPU; page-up memory.max 1000001536. Customer storage quota bypass failed."
    elif cu == 0.5:
        tested = "Fenced resize to page-up memory.max 2000003072 with acknowledged data preserved; no full pressure mix."
    elif cu == 2:
        tested = "Operator/paid-pool 8GB limit plus SQL reconnect smoke only; does not fit default Free RAM pool."
    profile(
        "postgresql",
        f"pg-{cu}-cu",
        {
            "cu": cu,
            "cpuMillicores": int(cu * 1000),
            "memoryBytes": int(cu * 4000000000),
            "pageAlignedMemoryRequestBytes": math.ceil(cu * 4000000000 / 4096) * 4096,
            "alwaysOn": cu > catalog["postgresqlCatalog"]["maximumAutoscalingCu"],
        },
        tested,
    )

storage = []
for kind in ["instance", "postgresql"]:
    values = set()
    for plan in catalog["plans"].values():
        source = plan["postgresql"] if kind == "postgresql" else plan
        values.update(source["instanceDataOptionsBytes"])
    for data_bytes in sorted(values):
        protected = (
            policy["databaseProtectedStorageFloorBytes"] if kind == "postgresql" else 0
        )
        minimum = (
            data_bytes + protected + policy["instanceFilesystemOverheadFloorBytes"]
        )
        # Use measured post-drain free space, then retain platform/cache floors.
        # This remains a planning bound rather than a live storage allocator.
        budget = disk_available - disk_reserve - policy["nodeImageCacheMaximumBytes"]
        status = "UNTESTED"
        if minimum > budget:
            status = "UNSUPPORTED_ON_THIS_HOST"
        elif kind == "postgresql" and data_bytes == 1000000000:
            status = "FAILED"
        storage.append(
            {
                "kind": kind,
                "customerDataBytes": data_bytes,
                "minimumReservationBytes": minimum,
                "acceptance": status,
                "activationAllowed": False,
                "reason": "pg_default bypass and advertised-byte shortfall"
                if status == "FAILED"
                else "Planning only; no complete usable-quota/foreign-volume acceptance",
            }
        )

report = {
    "generatedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "executor": "Codex agent",
    "catalogVersion": catalog["catalogVersion"],
    "hostBaseline": catalog["runtime"]["hostBaseline"],
    "target": "actual host supplied on 2026-11-16; endpoint and private SSH record excluded",
    "inventoryEvidence": "../../actual-host-preflight-2026-11-16.md",
    "assumptions": [
        "MAAS lab and all other POC workloads drained; planning for one profile at a time",
        "12 logical CPU scheduling units do not promise 12 physical cores of throughput",
        "No RAM/CPU overcommit; no swap counted as customer memory",
        "All activation remains blocked by failed core POCs; fitting does not mean validated",
        "Sandbox floor dominates the small-sample observed memory overhead estimate",
    ],
    "capacity": {
        "physicalMemoryBytes": memory,
        "logicalCpuMillicores": cpu,
        "nodeMemoryReserveBytes": memory_reserve,
        "nodeCpuReserveMillicores": cpu_reserve,
        "eligibleMemoryBytes": eligible_memory,
        "eligibleCpuMillicores": eligible_cpu,
        "freePoolMemoryBytes": free_memory,
        "freePoolCpuMillicores": free_cpu,
        "rootFilesystemBytes": filesystem,
        "postDrainAvailableRootDiskBytes": disk_available,
        "nodeDiskReserveBytes": disk_reserve,
        "perSandboxMemoryFloorBytes": policy["perSandboxMemoryOverheadFloorBytes"],
        "perSandboxCpuFloorMillicores": policy["perSandboxCpuOverheadFloorMillicores"],
    },
    "measuredOverhead": {
        "idleSamples": 5,
        "loadedSamples": 5,
        "idleSandboxRssPeakRangeBytes": [276234240, 276979712],
        "loadedEmpiricalP99PeakDifferenceBytes": 173363200,
        "selectedReservationFloorBytes": 1073741824,
        "qualification": "Difference of sampled highwater marks; not production p99, synchronized unique memory, or all kernel/cache overhead",
        "evidence": "workload-overhead.json",
    },
    "profiles": rows,
    "storageOptions": storage,
    "costInputs": {
        "productionInrPricesVerified": False,
        "reason": "No real provider price/account bindings or host cost invoice supplied; synthetic billing arithmetic is not pricing",
    },
}
DESTINATION.mkdir(parents=True, exist_ok=True)
(DESTINATION / "capacity-matrix.json").write_text(json.dumps(report, indent=2) + "\n")
print(
    json.dumps(
        {
            "profiles": len(rows),
            "storageOptions": len(storage),
            "activationAllowed": False,
        }
    )
)
