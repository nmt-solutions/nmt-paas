//go:build linux && amd64

package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestPrivateGuestDevicesAndCgroup(t *testing.T) {
	spec := checkSpec("/fixture", sampleCheck())
	linux := spec["linux"].(map[string]any)
	if linux["cgroupsPath"] != "/sandbox" {
		t.Fatal("expected a dedicated guest cgroup")
	}
	mounts := spec["mounts"].([]map[string]any)
	if mounts[0]["destination"] != "/proc" || mounts[len(mounts)-1]["destination"] != "/volume" {
		t.Fatal("unexpected build or storage mount order")
	}
	for _, mount := range mounts {
		if mount["destination"] != "/dev" {
			continue
		}
		opts := mount["options"].([]string)
		if mount["type"] != "tmpfs" || mount["source"] != "tmpfs" ||
			!slices.Contains(opts, "nosuid") || !slices.Contains(opts, "size=8m") {
			t.Fatal("guest devices must use a bounded private tmpfs")
		}
		return
	}
	t.Fatal("no private /dev")
}

func TestExecutionCgroupsRejectUnobservedProcesses(t *testing.T) {
	base := t.TempDir()
	write := func(dir, value string) {
		t.Helper()
		p := filepath.Join(base, dir)
		if err := os.MkdirAll(p, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "cgroup.procs"), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("", "")
	write("control", "21\n")
	write("sandbox", "22\n23\n24\n")
	if got := executionProcesses(base); !slices.Equal(got, []int{21, 22, 23, 24}) {
		t.Fatal("failed to inspect both private subgroups", got)
	}
	for _, invalid := range []string{"", "23\nmalformed\n", "21\n", "1\n"} {
		write("sandbox", invalid)
		if executionProcesses(base) != nil {
			t.Fatal("invalid process list", invalid)
		}
	}
	write("sandbox", "22\n")
	write("sandbox/extra", "23\n")
	if executionProcesses(base) != nil {
		t.Fatal("unobserved nested processes")
	}
}
