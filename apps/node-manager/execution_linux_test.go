//go:build linux && amd64

package main

import (
	"context"
	"errors"
	"os"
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
	// A stop arriving before the first start must fence that delayed start too.
	stop.ExecutionID = "877aec51-b5bb-4189-8efa-65e26f128c41"
	if result, err := run(stop); err != nil || !result.Cleaned {
		t.Fatal("cannot fence undelivered start")
	}
	stop.Action = "start"
	if result, _ := run(stop); result.State == "running" || len(vm.active) != 1 {
		t.Fatal("late start won")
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
