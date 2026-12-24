//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

const executionBase = "/var/lib/nmt/capacity/checks"

type sandbox interface {
	absent(context.Context, executionCommand) bool
	start(context.Context, executionCommand) error
	inspect(context.Context, executionCommand) (observation, error)
	stop(context.Context, executionCommand) error
}

func installedExecution() gin.HandlerFunc {
	return executionHandler(func() (preflightIdentity, error) { return readPreflightIdentity("/") },
		func(ctx context.Context, cmd executionCommand) (observation, error) {
			var storage preflightEvidence
			measureStorage("/var/lib/nmt/capacity", &storage)
			if !storage.Storage {
				return observation{}, errUnconfirmed
			}
			return manageExecution(ctx, executionBase, kataAdapter{base: executionBase}, cmd)
		})
}

func durableFile(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err = file.Write(data); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	parent, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}

// The service lock serializes the first observation and every recheck.
// Persist both boundaries so a repeated stop cannot bill time spent offline.
func recordServiceTime(path string, now int64) error {
	err := durableFile(path, []byte(strconv.FormatInt(now, 10)))
	if errors.Is(err, os.ErrExist) {
		return nil
	}
	return err
}

func serviceTime(path string) (int64, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(string(raw), 10, 64)
}

// Only report this after both the sandbox and the broker attachment
// have been checked, including when repeating an earlier receipt.
func cleanupObservation(cmd executionCommand, id, state string) (observation, error) {
	result := observation{State: state, Cleaned: true}
	if cmd.metered() {
		end, err := serviceTime(id + ".ended")
		if err != nil {
			return observation{}, errUnconfirmed
		}
		var elapsed int64
		start, err := serviceTime(id + ".running")
		if err == nil {
			if start < cmd.IssuedAt || start > end || start > cmd.deadline() {
				return observation{}, errUnconfirmed
			}
			elapsed = min(cmd.deadline(), end) - start
		} else if !errors.Is(err, os.ErrNotExist) {
			return observation{}, errUnconfirmed
		}
		// A stop that won the race with start has no running interval.
		result.RunningMs = &elapsed
		if cmd.isService() {
			result.RetainedVolumeID = cmd.VolumeID
		}
	}
	return result, nil
}

// Retain the original scope even after cleanup. In particular, a stop racing
// an undelivered start creates a tombstone before returning a receipt.
func manageExecution(ctx context.Context, base string, vm sandbox, cmd executionCommand) (observation, error) {
	return manageWithClock(ctx, base, vm, cmd, func() int64 { return time.Now().UnixMilli() })
}

func manageAt(ctx context.Context, base string, vm sandbox, cmd executionCommand, now int64) (observation, error) {
	return manageWithClock(ctx, base, vm, cmd, func() int64 { return now })
}

func manageWithClock(ctx context.Context, base string, vm sandbox, cmd executionCommand, clock func() int64) (observation, error) {
	now := clock()
	if !cmd.valid(now) {
		return observation{}, errUnconfirmed
	}
	slot := slotPath(base, cmd)
	lockPath := filepath.Join(base, cmd.ServiceID+"-"+cmd.Workload+".lease.lock")
	guard, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return observation{}, err
	}
	defer guard.Close()
	if err = syscall.Flock(int(guard.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return observation{}, err
	}
	if err := checkPeerSlot(ctx, base, vm, cmd); err != nil {
		return observation{}, err
	}
	current, err := readLease(slot)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return observation{}, err
	}
	if current.Generation != 0 && cmd.Generation != current.Generation {
		// A newer grant alone cannot evict a writer.
		if cmd.Generation < current.Generation || !finished(base, current) || !vm.absent(ctx, current) {
			return observation{}, errUnconfirmed
		}
	} else if current.Generation != 0 && !sameExecution(current, cmd) {
		return observation{}, errUnconfirmed
	}
	id := filepath.Join(base, cmd.ExecutionID)
	lock, err := os.OpenFile(id+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return observation{}, err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return observation{}, err
	}

	raw, err := os.ReadFile(id + ".scope")
	first := errors.Is(err, os.ErrNotExist)
	if first {
		if (cmd.Action != "start" && cmd.Action != "stop") || !vm.absent(ctx, cmd) {
			return observation{}, errUnconfirmed
		}
		raw, err = json.Marshal(cmd)
		if err != nil {
			return observation{}, err
		}
		if err = durableFile(id+".scope", raw); err != nil {
			return observation{}, err
		}
	} else if err != nil {
		return observation{}, err
	}
	var original executionCommand
	if !strictJSON(bytes.NewReader(raw), &original) {
		return observation{}, errUnconfirmed
	}
	if !sameExecution(original, cmd) {
		return observation{}, errUnconfirmed
	}
	// A stop may carry a renewal committed by management but never delivered.
	// Preserve the local cutoff in the stop journal, including across retries.
	// The HTTP handler signs the original command and the measured duration.
	local := cmd
	if current.Generation == cmd.Generation && current.deadline() < cmd.deadline() {
		local.LeaseIssuedAt = current.LeaseIssuedAt
		local.LeaseExpiresAt = current.LeaseExpiresAt
		local.TaskGraceUntil = min(local.TaskGraceUntil, local.deadline())
	}
	if terminal, err := os.ReadFile(id + ".done"); err == nil {
		state := string(terminal)
		if (state != "stopped" && state != "failed") || !vm.absent(ctx, cmd) {
			return observation{}, errUnconfirmed
		}
		result, err := cleanupObservation(local, id, state)
		if err != nil {
			return observation{}, err
		}
		if state == "stopped" && cmd.Release != nil && cmd.Workload == "build" && cmd.Action != "stop" {
			raw, err := os.ReadFile(id + ".publication")
			if err == nil {
				var published publication
				if !strictJSON(bytes.NewReader(raw), &published) || !published.valid(cmd) {
					return observation{}, errUnconfirmed
				}
				result.Publication = &published
			} else if !errors.Is(err, os.ErrNotExist) {
				return observation{}, err
			}
		}
		return result, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return observation{}, err
	}
	if cmd.Action == "stop" {
		cmd = local
	}
	if cmd.Generation == current.Generation {
		if !current.accepts(cmd, now) {
			return observation{}, errUnconfirmed
		}
		// A missing scope after a journal restore must never replay a start.
		first = false
	} else if cmd.Action != "start" && cmd.Action != "stop" {
		return observation{}, errUnconfirmed
	}
	if err := persistLease(slot, cmd); err != nil {
		return observation{}, err
	}
	state := "stopped"
	var published *publication
	if original.Action == "start" {
		if cmd.Action != "stop" && now < cmd.deadline() {
			if first {
				err = vm.start(ctx, cmd)
				if err == nil && cmd.metered() {
					err = recordServiceTime(id+".running", max(clock(), cmd.IssuedAt))
				}
			}
			if err == nil {
				var current observation
				current, err = vm.inspect(ctx, cmd)
				if err == nil && current.State == "running" && current.Publication == nil {
					if cmd.metered() {
						// The manager owns the timer. Never sign a duration supplied
						// by the guest or publication broker.
						observed := max(clock(), cmd.IssuedAt)
						if !first {
							if err = recordServiceTime(id+".running", observed); err != nil {
								return observation{}, errUnconfirmed
							}
						}
						start, err := serviceTime(id + ".running")
						if err != nil || start < cmd.IssuedAt || start > observed || observed >= cmd.deadline() {
							return observation{}, errUnconfirmed
						}
						elapsed := observed - start
						current.RunningMs = &elapsed
					}
					return current, nil
				}
				if err == nil && current.State == "stopped" && current.Publication != nil && current.Publication.valid(cmd) {
					published = current.Publication
				}
			}
			// A failed health or limit check is never reported as running.
			if published == nil {
				state = "failed"
			}
		}
		if !first || !errors.Is(err, errNotIssued) {
			if err = vm.stop(ctx, cmd); err != nil {
				return observation{}, err
			}
		}
	}
	// A restored stop intent can predate the final absence check. Require
	// current evidence even if this manager never saw the matching start.
	if !vm.absent(ctx, cmd) {
		return observation{}, errUnconfirmed
	}
	if published != nil {
		data, err := json.Marshal(published)
		if err != nil || durableFile(id+".publication", data) != nil {
			return observation{}, errUnconfirmed
		}
	}
	if cmd.metered() {
		if err = recordServiceTime(id+".ended", max(clock(), cmd.IssuedAt)); err != nil {
			return observation{}, errUnconfirmed
		}
	}
	if err = durableFile(id+".done", []byte(state)); err != nil {
		return observation{}, err
	}
	result, err := cleanupObservation(cmd, id, state)
	if err != nil {
		return observation{}, err
	}
	result.Publication = published
	return result, nil
}
