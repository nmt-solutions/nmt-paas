# NMT PaaS

NMT Deploy is the self-service platform as a service (PaaS) that NMT Solutions
is building and will operate. Customers manage projects containing independently
requested application, database, and background-job services.

## Language

**Project**:
An ownership, configuration, networking, and quota container for services
and their environments.
_Avoid_: deployed application, physical machine

**Service**:
An independently managed frontend app, backend app, database instance,
or job service belonging to a project.

**Service instance**:
An environment-specific realization of a project's service. Additional
environment instances do not occupy additional project service slots.

**Environment**:
A distinct context within a project with independent service instances,
secrets, and data.

**Production environment**:
The single production environment belonging to a project.

**Preview environment**:
One of a project's potentially multiple non-production environments.
Staging is another name for a preview environment.
_Avoid_: staging as a separate environment type

**Job service**:
An independently released task application containing one or more tasks
and schedules.

**Task definition**:
A named executable operation belonging to a job service.

**Job release**:
An immutable published version of a job service's task definitions and
implementations.

**Deployed branch**:
The repository branch selected for a service's production releases.
Pushes to that branch automatically request a new release within the
owner's allowance.

**Task run**:
An accepted request to execute a task definition using one immutable
job release, including its retries and durable waits.

**Compatibility hold**:
A restriction preventing future attempts of an affected job version,
including queued starts, retries, and checkpoint resumptions, pending
compatibility review and explicit resumption. Already-running attempts
are not interrupted by the compatibility hold itself.

**API dependency**:
A declared relationship identifying a backend/API whose compatibility
affects a job service's task executions.

**Compatibility acknowledgment**:
The user's approval to resume a specific job release in one environment
against its current dependency versions. Later dependency releases
require a fresh acknowledgment.

**Task checkpoint**:
Serializable task progress supplied to a restarted handler when a
durable wait resumes.

**Customer finalization hook**:
Optional customer-defined failure or cancellation logic associated with
a task and pinned to its original job release, separate from NMT's
mandatory cleanup.

**User account**:
The customer identity that owns projects, one plan, and a shared compute
allowance. Project and service usage is attributed to this account.

**Free-tier allowance**:
The included resource and compute-usage limits granted to one WorkOS
user across all their projects and environments.

**Compute allowance**:
An owner's shared entitlement to metered CU-hours across all their projects
and frontend, backend, database, build, task, and customer-hook workloads.

**Compute unit (CU)**:
A measure of allocated compute size determined by a workload's CPU/RAM
profile.

**CU-hour**:
Compute usage equal to one compute unit running for one hour. Running
but idle instances consume CU-hours; stopped compute does not.

**Instance profile**:
The CPU, RAM, and storage limits assigned to a workload instance. Its
CPU/RAM allocation determines its compute-unit size. Each instance selects
its profile independently while consuming the owner's shared allowance.

**Profile catalog**:
The versioned set of supported instance and build profiles, publishing
their resource allocations and CU weights.

**Plan version**:
A published definition of a tier's allowances and resource limits.
Purchased allowance retains the expiration and carry-forward terms
recorded when it was bought.

**Quota reset**:
The monthly UTC renewal of included compute allowance without carrying
unused included allowance forward.

**Compute extension**:
A purchased addition to compute allowance, consumed after included
allowance and governed by an explicit expiration and carry-forward
policy.

**Paid subscription**:
A calendar-month UTC entitlement to a paid tier's resource profiles and
included allowances, distinct from a one-time compute extension.

**Renewal grace**:
A bounded continuation of a previously paid tier while an authorized
renewal is pending. Its provisional included allowance shares the same
usage record and does not establish a captured payment.

**Quota suspension**:
An owner-wide stop of service compute and pause of accepted work after
the compute allowance is exhausted, pending a reset or purchased
extension. Retained data and essential account-management access remain
available under their separate limits.
