//go:build linux && amd64

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestPinnedTaskFencesAndMetersDisposableGuest(t *testing.T) {
	cmd := sampleCheck()
	// Use a fixed mid-month lease so the test does not cross a UTC grant.
	cmd.IssuedAt = 1705276800000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
	cmd.ExpiresAt = cmd.IssuedAt + 900000
	cmd.Workload = "task-attempt"
	cmd.Release = sampleBuild().Release
	cmd.Release.ID = "827aec51-b5bb-4189-8efa-65e26f128c41"
	cmd.Release.Image = "sha256:" + strings.Repeat("a", 64)
	cmd.Release.Port = 3000
	if cmd.valid(cmd.IssuedAt) {
		t.Fatal("task opened a serving port")
	}
	cmd.Release.Port = 0
	cmd.ExpiresAt = cmd.IssuedAt + 900001
	if cmd.valid(cmd.IssuedAt) {
		t.Fatal("task exceeded the Free attempt limit")
	}
	cmd.ExpiresAt = cmd.IssuedAt + 900000
	vm := disposableVM{active: map[string]string{}}
	root := t.TempDir()
	start := cmd
	if result, err := manageAt(context.Background(), root, vm, cmd, cmd.IssuedAt); err != nil || result.State != "running" {
		t.Fatal("no task VM")
	}
	cmd.Action = "stop"
	cmd.Sequence++
	cmd.TaskGraceUntil = cmd.IssuedAt + 30000
	if cmd.stopGraceAt(cmd.IssuedAt+5000) != 25*time.Second || cmd.stopGraceAt(cmd.TaskGraceUntil) != 0 {
		t.Fatal("task grace did not account for delivery delay")
	}
	if cmd.commandTimeoutAt(cmd.TaskGraceUntil) != 30*time.Second {
		t.Fatal("hard stop confirmation window changed")
	}
	retry := cmd
	retry.Sequence++
	retry.TaskGraceUntil++
	if cmd.accepts(retry, cmd.IssuedAt+6000) {
		t.Fatal("a repeated stop extended grace")
	}
	result, err := manageAt(context.Background(), root, vm, cmd, cmd.IssuedAt+5000)
	if err != nil || !result.Cleaned || result.RetainedVolumeID != "" || result.RunningMs == nil || *result.RunningMs != 5000 {
		t.Fatal("incorrect task cleanup")
	}
	if result, _ := manageAt(context.Background(), root, vm, start, start.IssuedAt+6000); result.State == "running" || len(vm.active) != 0 {
		t.Fatal("start replayed after cleanup")
	}
}

func TestHookUsesTierTimeoutAndDisposableStorage(t *testing.T) {
	for _, tier := range []struct{ archive, unpacked, seconds int64 }{
		{1000000000, 2000000000, 30},
		{4000000000, 8000000000, 60},
		{8000000000, 20000000000, 300},
	} {
		cmd := sampleCheck()
		cmd.IssuedAt = 1705276800000
		cmd.LeaseIssuedAt = cmd.IssuedAt
		cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
		cmd.ExpiresAt = cmd.IssuedAt + tier.seconds*1000
		cmd.Workload = "customer-hook-attempt"
		cmd.Release = sampleBuild().Release
		cmd.Release.ArchiveLimit = tier.archive
		cmd.Release.UnpackedLimit = tier.unpacked
		cmd.Release.ID = "827aec51-b5bb-4189-8efa-65e26f128c41"
		cmd.Release.Image = "sha256:" + strings.Repeat("a", 64)
		if !cmd.valid(cmd.IssuedAt) || cmd.isService() || !cmd.metered() {
			t.Fatal("expected a metered disposable hook")
		}
		cmd.ExpiresAt++
		if cmd.valid(cmd.IssuedAt) {
			t.Fatal("hook exceeded tier duration")
		}
		cmd.ExpiresAt--
		cmd.Release.Port = 3000
		if cmd.valid(cmd.IssuedAt) {
			t.Fatal("hook opened a serving port")
		}
	}
}

func TestTaskOutputOnlyAcceptsOneBoundedRegularFile(t *testing.T) {
	dir := t.TempDir()
	if data, err := taskOutput(dir); err != nil || data != nil {
		t.Fatal("a pending guest reported a result")
	}
	result := filepath.Join(dir, "result")
	other := filepath.Join(dir, "other")
	want := strings.Repeat("a", 64) + "\n42"
	if err := os.WriteFile(other, []byte(want), 0600); err != nil {
		t.Fatal(err)
	}
	for _, create := range []func() error{
		func() error { return os.Symlink(other, result) },
		func() error { return os.Link(other, result) },
		func() error { return syscall.Mkfifo(result, 0600) },
		func() error { return os.WriteFile(result, []byte("short"), 0600) },
		func() error { return allocate(result, 16000066) },
	} {
		if err := create(); err != nil {
			t.Fatal(err)
		}
		if data, err := taskOutput(dir); err == nil || data != nil {
			t.Fatal("accepted unsafe guest output")
		}
		if err := os.Remove(result); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Rename(other, result); err != nil {
		t.Fatal(err)
	}
	if data, err := taskOutput(dir); err != nil || string(data) != want {
		t.Fatal("did not collect the completed output")
	}
}

func TestTaskOutputOnlyDiscountsTheActualSummary(t *testing.T) {
	dir := t.TempDir()
	result := filepath.Join(dir, "result")
	credential := strings.Repeat("a", 64) + "\n"
	for _, header := range []string{"", "log:1:0:", "log:999999999:1:"} {
		file, err := os.Create(result)
		if err != nil {
			t.Fatal(err)
		}
		prefix := credential + header
		if _, err := file.WriteString(prefix); err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
		limit := int64(len(prefix) + 16000000)
		if err := os.Truncate(result, limit); err != nil {
			t.Fatal(err)
		}
		if data, err := taskOutput(dir); err != nil || int64(len(data)) != limit {
			t.Fatalf("rejected a full-size result with header %q", header)
		}
		if err := os.Truncate(result, limit+1); err != nil {
			t.Fatal(err)
		}
		if data, err := taskOutput(dir); err == nil || data != nil {
			t.Fatalf("accepted an oversized result with header %q", header)
		}
	}
}
