//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"time"
)

func slotPath(base string, cmd executionCommand) string {
	return filepath.Join(base, cmd.ServiceID+"-"+cmd.Workload+".lease")
}

func (cmd executionCommand) deadline() int64 {
	return min(cmd.ExpiresAt, cmd.LeaseExpiresAt)
}

func sameExecution(original, cmd executionCommand) bool {
	cmd.Action = original.Action
	cmd.OperationID = original.OperationID
	cmd.Sequence = original.Sequence
	cmd.LeaseIssuedAt = original.LeaseIssuedAt
	cmd.LeaseExpiresAt = original.LeaseExpiresAt
	return reflect.DeepEqual(cmd, original)
}

func (current executionCommand) accepts(cmd executionCommand, now int64) bool {
	if current.Sequence >= cmd.Sequence {
		return reflect.DeepEqual(current, cmd)
	}
	if cmd.Action == "stop" {
		// Management may have committed a renewal that never reached this node.
		return true
	}
	if current.Action == "stop" || cmd.Action == "start" {
		return false
	}
	if cmd.Action == "renew" {
		return now < current.deadline() && cmd.LeaseIssuedAt >= current.LeaseIssuedAt+30000
	}
	return cmd.LeaseIssuedAt == current.LeaseIssuedAt && cmd.LeaseExpiresAt == current.LeaseExpiresAt
}

func readLease(path string) (executionCommand, error) {
	var cmd executionCommand
	raw, err := os.ReadFile(path)
	if err != nil {
		return cmd, err
	}
	if !strictJSON(bytes.NewReader(raw), &cmd) || !cmd.valid(cmd.LeaseIssuedAt) || slotPath(filepath.Dir(path), cmd) != path {
		return executionCommand{}, errUnconfirmed
	}
	return cmd, nil
}

func finished(base string, cmd executionCommand) bool {
	raw, err := os.ReadFile(filepath.Join(base, cmd.ExecutionID+".done"))
	return err == nil && (string(raw) == "stopped" || string(raw) == "failed")
}

// The slot lock serializes publishers. Sync the new file and its directory
// before granting authority. A crash leaves either complete revision usable.
func persistLease(path string, cmd executionCommand) error {
	data, err := json.Marshal(cmd)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".lease-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	if _, err = temp.Write(data); err != nil {
		return err
	}
	if err = temp.Sync(); err != nil {
		return err
	}
	if err = os.Rename(temp.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// The guest and the per-VM systemd unit enforce the hard deadline even if
// management and this process disappear. Reap remaining local resources on
// restart. Never synthesize a receipt or issue a new start during recovery.
func expireExecutions(ctx context.Context, base string, vm sandbox, now int64) {
	paths, err := filepath.Glob(filepath.Join(base, "*.lease"))
	if err != nil {
		return
	}
	for _, path := range paths {
		cmd, err := readLease(path)
		if err != nil || now < cmd.deadline() || finished(base, cmd) {
			continue
		}
		// Never follow a copied journal onto another machine or operate on
		// the OS disk after the dedicated capacity mount disappears.
		if base == executionBase {
			node, err := readPreflightIdentity("/")
			if err != nil || node.NodeID != cmd.NodeID || node.HostID != cmd.HostID || node.OwnerID != cmd.OperatorID {
				continue
			}
			var evidence preflightEvidence
			measureStorage("/var/lib/nmt/capacity", &evidence)
			if !evidence.Storage {
				continue
			}
		}
		cmd.Action = "stop"
		cmd.Sequence++
		bounded, cancel := context.WithTimeout(ctx, 30*time.Second)
		_, _ = manageAt(bounded, base, vm, cmd, now)
		cancel()
	}
}

func superviseExecutions() {
	for {
		expireExecutions(context.Background(), executionBase, kataAdapter{base: executionBase}, time.Now().UnixMilli())
		time.Sleep(time.Second)
	}
}
