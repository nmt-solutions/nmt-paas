# Resize a production app

## Approved acceptance boundaries

- Drive the authenticated Release dialog in Chromium. Check the saved size
  after reload and read a marker through the selected guest's loopback route.
  The isolated node can show which guest serves and which disk it uses.
  It cannot demonstrate real CPU, memory or filesystem enforcement.
- Exercise the owner API and disposable database with competing requests,
  stale identities and limited allowance. Check persistent reservations,
  usage transitions and recovery. These checks cannot verify presentation.
- Use signed node replies to check the selected limits and exclusive volume
  handoff across lost responses and failures. Production storage, guest
  isolation and physical capacity require separate Linux acceptance.

## Owner workflow

In **Projects**, open **Release** for the running frontend or backend.
Choose **Resize**, select a new CPU and memory profile, then **Resize app**.
The list includes only profiles verified for this service kind, plan and
existing volume size. This operation keeps the volume capacity fixed.
Expect a brief interruption. The previous writer must stop before the next
guest can attach the same volume.

The console checks current ownership, service revision, release, GitHub
installation and build inputs. A resize reuses the serving image even if
the branch has moved. It does not build a new version or change job holds.
The new size becomes the saved choice only when the guest is ready.

For a stopped app, choose CPU and memory in **Hardware**. Saving keeps the
app stopped and the disk size fixed. Open **Release** to check the saved
size, then choose **Start service** to reopen the same image and volume.
An older Start request cannot select a different size.

If a reply is lost, use **Check service** to recover the pending operation.
**Cancel resize** withdraws the new start while the original stop finishes.
After a failed replacement, wait for cleanup to be confirmed. **Start
service** then uses the previous size and the retained volume.

## Admission

The account and node locks cover the resize until its stop intent and
reservation commit together. Each physical limit and the active and steady
CU caps must fit the larger requirement during handoff. There is one writer
and no parallel compute for this app. The remaining shared allowance must
cover the current guest's lease, the new initial lease and other holds.
Dispatch checks capacity again on the same node after verified cleanup.
If capacity falls during cleanup, the request waits for the selected
size on that node until the usual capacity deadline. **Stop service**
withdraws the pending start.

## App usage and rollout

Drain earlier service grants before deploying the node manager, SDK,
console, database package and `20261223155812_app_resize` migration together.
The node journals the running interval per execution. Its signed cleanup
report must include the retained volume and integer running milliseconds
within the lease. The SDK rejects new cleanup replies without duration.
The cleanup transaction records the duration and adds it at the original
guest's milli-CU rate to the owner's original UTC grant. A later inspection
uses the same interval. Unissued reservations, stopped time and the delay
before confirmation add no usage. The next guest has its own rate.
This covers app cleanup. Account-wide live metering and quota suspension
remain separate work.

Public activation stays closed. The isolated console uses synthetic
Starter evidence. Repeat the native tests and storage, isolation, resource
enforcement and lease checks on approved Linux infrastructure before use.
