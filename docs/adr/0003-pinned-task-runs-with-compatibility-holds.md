# Pin task code and hold future attempts for compatibility review

Task runs keep their immutable job release across queueing, retries,
and durable waits, preserving their accepted implementation while newer
code is released. Job releases and explicitly linked NMT-managed
backend/API releases place subsequent attempts of affected older job
versions on compatibility hold, with an email asking the owner to review
compatibility and explicitly resume them. Already-running attempts
are not interrupted by a compatibility hold itself; this chooses user
review over silently moving old runs to new code or assuming that pinned
code guarantees API compatibility.

Force apply and automatic branch releases do not resume held versions.
After a successful new release, new unversioned submissions and future
schedule occurrences use that release while existing runs keep their
original version. Owners manually flag compatibility changes for APIs
outside NMT; automatic external deployment detection is outside the
first-release scope.

Acknowledgment is scoped to one job release, environment, and current
dependency versions, so a later backend release creates a hold that an
old acknowledgment cannot clear. Automatic retries require an explicit
retry-safety declaration and bounded policy; durable waits restart a
checkpoint-aware handler using serializable progress rather than
preserving an arbitrary JavaScript call stack.

Customer failure/cancellation hooks remain pinned to the original job
release and use the owner's allowance, waiting behind applicable quota
and compatibility holds. Their bounded executions are tracked
separately, so NMT's mandatory cleanup does not depend on a hook running
or succeeding. Pre-production-change release failures preserve the
previous compatibility state; possible production changes retain fresh
holds through rollback until review.
