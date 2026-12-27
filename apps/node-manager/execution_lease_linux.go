//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"time"
)

func slotPath(base string, cmd executionCommand) string {
	if cmd.Release != nil && cmd.Release.Slot == "b" {
		return filepath.Join(base, cmd.ServiceID+"-"+cmd.Workload+"-b.lease")
	}
	return filepath.Join(base, cmd.ServiceID+"-"+cmd.Workload+".lease")
}

// Both slots use the same service lock. The older guest can continue
// serving, but the newer one cannot renew past the overlap while its
// predecessor may still exist. This survives manager restarts.
func checkPeerSlot(ctx context.Context, base string, vm sandbox, cmd executionCommand) error {
	if (cmd.Action != "start" && cmd.Action != "renew") || (cmd.Workload != "frontend" && cmd.Workload != "backend") {
		return nil
	}
	if cmd.Action == "start" && cmd.Release != nil && cmd.Release.Slot == "" {
		return errUnconfirmed
	}
	other := cmd
	other.Release = &releaseScope{Slot: "b"}
	if cmd.Release != nil && cmd.Release.Slot == "b" {
		other.Release = nil
	}
	peer, err := readLease(slotPath(base, other))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || peer.Generation == cmd.Generation || (cmd.Action == "start" && peer.Generation > cmd.Generation) {
		return errUnconfirmed
	}
	if finished(base, peer) {
		if !vm.absent(ctx, peer) {
			return errUnconfirmed
		}
		return nil
	}
	if cmd.Release == nil || peer.Release == nil || peer.Release.Slot == "" ||
		peer.OwnerID != cmd.OwnerID || peer.ProjectID != cmd.ProjectID || peer.EnvironmentID != cmd.EnvironmentID ||
		peer.NodeID != cmd.NodeID || peer.VolumeID == cmd.VolumeID || peer.ExecutionID == cmd.ExecutionID ||
		(cmd.Action == "start" && (peer.Action == "stop" || cmd.IssuedAt >= peer.deadline())) ||
		(cmd.Action == "renew" && cmd.Generation > peer.Generation) {
		return errUnconfirmed
	}
	return nil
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
	cmd.TaskGraceUntil = original.TaskGraceUntil
	return reflect.DeepEqual(cmd, original)
}

func (current executionCommand) accepts(cmd executionCommand, now int64) bool {
	if current.Sequence >= cmd.Sequence {
		return reflect.DeepEqual(current, cmd)
	}
	if cmd.Action == "stop" {
		// Management may have committed a renewal that never reached this node.
		return current.TaskGraceUntil == 0 ||
			(cmd.TaskGraceUntil > 0 && cmd.TaskGraceUntil <= current.TaskGraceUntil)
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
		if err != nil || finished(base, cmd) {
			continue
		}
		if now < cmd.deadline() && (cmd.TaskGraceUntil == 0 || now < cmd.TaskGraceUntil) {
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
