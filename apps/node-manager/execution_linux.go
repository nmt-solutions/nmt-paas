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

// Retain the original scope even after cleanup. In particular, a stop racing
// an undelivered start creates a tombstone before returning a receipt.
func manageExecution(ctx context.Context, base string, vm sandbox, cmd executionCommand) (observation, error) {
	if !cmd.valid(time.Now().UnixMilli()) {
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
		if cmd.Action == "inspect" || !vm.absent(ctx, cmd) {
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
	target := cmd
	target.OperationID = original.OperationID
	target.Action = original.Action
	if target != original {
		return observation{}, errUnconfirmed
	}
	if terminal, err := os.ReadFile(id + ".done"); err == nil {
		state := string(terminal)
		if state != "stopped" && state != "failed" {
			return observation{}, errUnconfirmed
		}
		return observation{State: state, Cleaned: true}, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return observation{}, err
	}
	state := "stopped"
	if original.Action == "start" {
		if cmd.Action != "stop" && time.Now().UnixMilli() < cmd.ExpiresAt {
			if first {
				err = vm.start(ctx, cmd)
			}
			if err == nil {
				var current observation
				current, err = vm.inspect(ctx, cmd)
				if err == nil {
					return current, nil
				}
			}
			// A failed health or limit check is never reported as running.
			state = "failed"
		}
		if !first || !errors.Is(err, errNotIssued) {
			if err = vm.stop(ctx, cmd); err != nil {
				return observation{}, err
			}
		}
	}
	if err = durableFile(id+".done", []byte(state)); err != nil {
		return observation{}, err
	}
	return observation{State: state, Cleaned: true}, nil
}
