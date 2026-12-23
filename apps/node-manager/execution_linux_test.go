//go:build linux && amd64

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type disposableVM struct {
	active    map[string]string
	uncertain bool
}

func (vm disposableVM) absent(ctx context.Context, cmd executionCommand) bool {
	_, active := vm.active[cmd.ExecutionID]
	return !active
}

func (vm disposableVM) start(ctx context.Context, cmd executionCommand) error {
	vm.active[cmd.ExecutionID] = cmd.VolumeID
	return nil
}

func (vm disposableVM) inspect(ctx context.Context, cmd executionCommand) (observation, error) {
	if vm.active[cmd.ExecutionID] != cmd.VolumeID {
		return observation{}, errUnconfirmed
	}
	return observation{State: "running", BootID: "777aec51-b5bb-4189-8efa-65e26f128c41"}, nil
}

func (vm disposableVM) stop(ctx context.Context, cmd executionCommand) error {
	if vm.uncertain {
		return errors.New("lost contact")
	}
	if vm.active[cmd.ExecutionID] == cmd.VolumeID {
		delete(vm.active, cmd.ExecutionID)
	}
	return nil
}

func TestExecutionRestartAndCleanup(t *testing.T) {
	root := t.TempDir()
	vm := disposableVM{active: map[string]string{"other": "unrelated"}}
	run := func(cmd executionCommand) (observation, error) {
		return manageExecution(context.Background(), root, vm, cmd)
	}
	cmd := sampleCheck()
	started, err := run(cmd)
	if err != nil || started.State != "running" || len(vm.active) != 2 {
		t.Fatal("no independent guest")
	}
	another := cmd
	another.OwnerID = "other"
	another.Action = "stop"
	if _, err := run(another); err == nil || len(vm.active) != 2 {
		t.Fatal("foreign control")
	}
	stop := cmd
	stop.Action = "stop"
	stop.Sequence++
	vm.uncertain = true
	if result, err := run(stop); err == nil || result.Cleaned {
		t.Fatal("released an uncertain hold")
	}
	vm.uncertain = false
	stopped, err := run(stop)
	if err != nil || !stopped.Cleaned || len(vm.active) != 1 || vm.active["other"] != "unrelated" {
		t.Fatal("wrong cleanup")
	}
	if result, _ := run(cmd); result.State == "running" || len(vm.active) != 1 {
		t.Fatal("late duplicate revived stopped VM")
	}
	// A restored terminal journal must agree with current physical evidence.
	vm.active[cmd.ExecutionID] = cmd.VolumeID
	if result, err := run(stop); err == nil || result.Cleaned {
		t.Fatal("old tombstone certified a surviving guest")
	}
	delete(vm.active, cmd.ExecutionID)
	// A stop arriving before the first start must fence that delayed start too.
	stop.ExecutionID = "877aec51-b5bb-4189-8efa-65e26f128c41"
	stop.Generation++
	if result, err := run(stop); err != nil || !result.Cleaned {
		t.Fatal("cannot fence undelivered start")
	}
	stop.Action = "start"
	stop.Sequence = 1
	if result, _ := run(stop); result.State == "running" || len(vm.active) != 1 {
		t.Fatal("late start won")
	}
}

func TestInterruptedStopCannotCertifyASurvivingGuest(t *testing.T) {
	root := t.TempDir()
	vm := disposableVM{active: make(map[string]string)}
	stop := sampleCheck()
	stop.Action = "stop"
	stop.Sequence++
	run := func() (observation, error) {
		return manageExecution(context.Background(), root, vm, stop)
	}
	if result, err := run(); err != nil || !result.Cleaned {
		t.Fatal("cannot fence an undelivered start")
	}

	// A restored journal can contain the stop intent but no final receipt.
	if err := os.Remove(filepath.Join(root, stop.ExecutionID+".done")); err != nil {
		t.Fatal(err)
	}
	vm.active[stop.ExecutionID] = stop.VolumeID
	if result, err := run(); err == nil || result.Cleaned {
		t.Fatal("stop intent certified a surviving guest")
	}
	delete(vm.active, stop.ExecutionID)
	if result, err := run(); err != nil || !result.Cleaned {
		t.Fatal("cannot confirm the stop after independent cleanup")
	}
}

func TestLeaseRenewalAndLocalExpiry(t *testing.T) {
	root := t.TempDir()
	vm := disposableVM{active: map[string]string{"other": "unrelated"}}
	start := sampleCheck()
	now := start.IssuedAt
	run := func(cmd executionCommand) (observation, error) {
		return manageAt(context.Background(), root, vm, cmd, now)
	}
	if _, err := run(start); err != nil {
		t.Fatal("start failed")
	}
	next := start
	next.ExecutionID = "877aec51-b5bb-4189-8efa-65e26f128c41"
	next.VolumeID = "a77aec51-b5bb-4189-8efa-65e26f128c41"
	next.Generation++
	if _, err := run(next); err == nil || len(vm.active) != 2 {
		t.Fatal("higher generation displaced an unfenced VM")
	}
	beat := start
	beat.Action = "heartbeat"
	beat.Sequence++
	now += 10000
	if result, err := run(beat); err != nil || result.State != "running" {
		t.Fatal("heartbeat failed")
	}
	renew := beat
	renew.Action = "renew"
	renew.Sequence++
	renew.LeaseIssuedAt += 30000
	renew.LeaseExpiresAt += 30000
	if _, err := run(renew); err == nil {
		t.Fatal("early renewal")
	}
	now += 20000
	if result, err := run(renew); err != nil || result.State != "running" {
		t.Fatal("renewal failed")
	}
	if _, err := run(beat); err == nil {
		t.Fatal("accepted stale observation")
	}
	// A restarted manager has only the durable journal and its own clock.
	now = start.ExpiresAt
	expireExecutions(context.Background(), root, vm, now)
	if len(vm.active) != 1 || vm.active["other"] != "unrelated" {
		t.Fatal("partition did not enforce the earlier diagnostic deadline")
	}
	renew.Sequence++
	if result, _ := run(renew); result.State == "running" {
		t.Fatal("late renewal resurrected expired authority")
	}
	next.IssuedAt = now
	next.ExpiresAt = now + 120000
	next.LeaseIssuedAt = now
	next.LeaseExpiresAt = now + 300000
	if result, err := run(next); err != nil || result.State != "running" {
		t.Fatal("fenced slot could not admit the next generation")
	}
	if _, err := run(start); err == nil || len(vm.active) != 2 {
		t.Fatal("old generation revived")
	}
}

func TestUnapprovedKataCannotStart(t *testing.T) {
	root := t.TempDir()
	cmd := sampleCheck()
	adapter := kataAdapter{base: root}
	if err := adapter.start(context.Background(), cmd); err == nil {
		t.Fatal("missing approval")
	}
	items, err := os.ReadDir(root)
	if err != nil || len(items) > 0 {
		t.Fatal("resource leak")
	}
	cmd.IssuedAt = time.Now().Add(-time.Minute).UnixMilli()
	if cmd.valid(time.Now().UnixMilli()) {
		t.Fatal("stale grant")
	}
}

func TestMissingVMDirectoryDoesNotProveTermination(t *testing.T) {
	adapter := kataAdapter{base: t.TempDir()}
	cmd := sampleCheck()
	cmd.Action = "stop"
	if err := adapter.stop(context.Background(), cmd); err == nil {
		t.Fatal("an absent directory cannot certify an issued execution")
	}
}

func TestExecutionLimitsRequireReview(t *testing.T) {
	cmd := sampleCheck()
	review := executionApproval{Bundle: cmd.BundleDigest, Passed: []string{"P02", "P03", "P07"}, Profiles: []executionLimits{cmd.executionLimits}}
	if !review.permits(cmd) {
		t.Fatal("exact profile denied")
	}
	for _, missing := range []string{"P02", "P03", "P07"} {
		copy := review
		copy.Passed = nil
		for _, gate := range review.Passed {
			if gate != missing {
				copy.Passed = append(copy.Passed, gate)
			}
		}
		if copy.permits(cmd) {
			t.Fatal("missing gate accepted")
		}
	}
	cmd.CPU++
	if review.permits(cmd) {
		t.Fatal("unmeasured size accepted")
	}
	cmd.Workload = "build"
	review.Profiles = []executionLimits{cmd.executionLimits}
	if review.permits(cmd) {
		t.Fatal("build without P05")
	}
}

func TestMissingJournalCannotReleaseExistingGuest(t *testing.T) {
	root := t.TempDir()
	cmd := sampleCheck()
	cmd.Action = "stop"
	vm := disposableVM{active: map[string]string{cmd.ExecutionID: cmd.VolumeID}}
	if result, err := manageExecution(context.Background(), root, vm, cmd); err == nil || result.Cleaned {
		t.Fatal("missing journal cannot prove cleanup")
	}
	if len(vm.active) != 1 {
		t.Fatal("unidentified guest was changed")
	}
}
