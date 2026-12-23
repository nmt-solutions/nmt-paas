//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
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

// Only report this after both the sandbox and the broker attachment
// have been checked, including when repeating an earlier receipt.
func cleanupObservation(cmd executionCommand, state string) observation {
	result := observation{State: state, Cleaned: true}
	if cmd.isService() {
		result.RetainedVolumeID = cmd.VolumeID
	}
	return result
}

// Retain the original scope even after cleanup. In particular, a stop racing
// an undelivered start creates a tombstone before returning a receipt.
func manageExecution(ctx context.Context, base string, vm sandbox, cmd executionCommand) (observation, error) {
	return manageAt(ctx, base, vm, cmd, time.Now().UnixMilli())
}

func manageAt(ctx context.Context, base string, vm sandbox, cmd executionCommand, now int64) (observation, error) {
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
	if terminal, err := os.ReadFile(id + ".done"); err == nil {
		state := string(terminal)
		if (state != "stopped" && state != "failed") || !vm.absent(ctx, cmd) {
			return observation{}, errUnconfirmed
		}
		result := cleanupObservation(cmd, state)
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
			}
			if err == nil {
				var current observation
				current, err = vm.inspect(ctx, cmd)
				if err == nil && current.State == "running" && current.Publication == nil {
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
	if err = durableFile(id+".done", []byte(state)); err != nil {
		return observation{}, err
	}
	result := cleanupObservation(cmd, state)
	result.Publication = published
	return result, nil
}
