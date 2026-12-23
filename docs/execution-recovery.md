# Execution recovery

## Approved acceptance boundaries

- The primary [console journey](console-status-and-logs.md) signs in as the
  customer and the node operator. It checks a partition, an unanswered stop,
  alerts after reload, verified recovery and a competing request taking the
  returned capacity. The loopback runtime cannot establish machine isolation.
- Project and operator operations against disposable PostgreSQL check ownership,
  concurrent claims, stale reports, timing and continued exclusion of other
  work. These contracts cannot establish browser presentation.
- The SDK and signed node endpoint check generation, lease and operation scope,
  duplicate delivery and cleanup evidence. A signed test report cannot prove
  physical termination.
- The native adapter with disposable resources checks restart, local expiry
  without management and delayed commands. Only the separately approved
  Kata host can establish real process, guest and storage fencing.
- The isolated routing adapters check that uncertain service authority cuts
  off traffic. They cannot establish production attachment or DNS readiness.

## Incident response

Under **Projects → Hardware**, a lost response changes the check to
**Recovery required · Hardware held**. Reloading, cancelling the request,
retiring the project or reaching the local deadline cannot return the
reservation. Inspect the same VM or request a stop. After a stop request,
a running report cannot restore authority.

The node's operator sees the incident in **Admin → Execution recovery**.
Match the generation, execution ID and last heartbeat in **Execution details**.
Choose **Stop and verify** and complete recent verification. This requests
cleanup of that exact check. It cannot power off the host, replace a writer,
restart an attempt or override a missing receipt. If communication fails,
restore the private management link and retry. After a lost acknowledgment
the node can attest its durable stop again. The last verified recovery and
timestamp survive reload. A waiting request can then take the capacity.

Revoked nodes cannot submit new evidence. Keep the machine isolated and
the reservation held. Preserve the original ledger, node journal, independent
identity and storage evidence for incident review. There is no manual
release for missing or untrusted evidence.

## Authority and timing

Deploy the console, database package, SDK and native manager together.
Drain earlier diagnostics before upgrade. A pre-upgrade hold without a
generation stays quarantined. The existing ResourceStarts execution JSON
stores the lease alongside the capacity hold. The service lock serializes
the next generation for that workload. Commit each command's sequence and
fresh operation ID before network I/O. The node signs the whole command and
observation. Only a matching, timely receipt from the enrolled, unrevoked
node can change the current operation. Store the cleanup receipt privately.

The catalog grants a five-minute lease, subject to the earlier immutable
[diagnostic deadline](bounded-executions.md). The entire allowed interval
already fits the owner's remaining monthly compute. The coordinator requests
a signed heartbeat every ten seconds and renews every thirty seconds after
checking admission again. Missed contact or a stale heartbeat withdraws
the running observation. The coordinator attempts one automatic stop at the
deadline. A command has a thirty-second confirmation window. An interrupted
operation never becomes permission to replay a start. An inspection or
second stop cannot supersede a stop awaiting confirmation. After the window
expires, the operator can retry the same execution.

On Linux the manager journals the current generation per service and
workload under a file lock. A higher generation cannot supersede an
unconfirmed guest. The guest and its systemd unit enforce the earlier
deadline locally. The manager checks the journal independently of
management and after restart. It retains terminal tombstones, including
when a stop preceded the start. A recovered stop intent alone cannot confirm
cleanup. The manager checks that the guest and its resources are absent
before issuing or repeating a receipt. A diagnostic has no network authority.
Hosted ingress and private forwarding recheck service holds on existing
connections as well as new ones.

## Remaining acceptance

Public admission stays closed. Issues #52, #53 and #54 retain their separate
approval requirements. No customer runtime or database writer is enabled.
The only admitted payload here is the isolated diagnostic. It always ends
before a full five-minute lease can elapse. Verify the complete partition,
lost reply, reboot, process and volume matrix on the approved separate Kata
host before real acceptance. Fixtures cannot validate a production lease,
a persistent writer, live routing, a provider or hardware support.
