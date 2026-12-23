//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	checkBinary    = "/opt/nmt/bundle/nmt-check"
	ctrBinary      = "/usr/local/bin/ctr"
	isolatedConfig = "/etc/nmt/execution-containerd.toml"
	kataConfig     = "/etc/kata-containers/configuration.toml"
)

type kataAdapter struct{ base string }

type executionApproval struct {
	Broker   string            `json:"releaseBrokerDigest,omitempty"`
	Bundle   string            `json:"bundleDigest"`
	Probe    string            `json:"probeDigest"`
	CTR      string            `json:"ctrDigest"`
	Config   string            `json:"configDigest"`
	Passed   []string          `json:"passed"`
	Profiles []executionLimits `json:"profiles"`
}

var errNotIssued = errors.New("no execution authority issued")

func (review executionApproval) permits(cmd executionCommand) bool {
	if cmd.Release != nil {
		if !digestPattern.MatchString(review.Broker) {
			return false
		}
		for _, gate := range []string{"P04", "P05", "P06", "P13", "P14", "P15"} {
			if !slices.Contains(review.Passed, gate) {
				return false
			}
		}
	}
	if review.Bundle != cmd.BundleDigest || !slices.Contains(review.Profiles, cmd.executionLimits) {
		return false
	}
	for _, gate := range []string{"P02", "P03", "P07"} {
		if !slices.Contains(review.Passed, gate) {
			return false
		}
	}
	return cmd.Workload != "build" || slices.Contains(review.Passed, "P05")
}

// This root-owned review is separate from both the console catalog and
// enrollment. No runtime binary, command, path or profile comes from a user.
func approved(ctx context.Context, cmd executionCommand) bool {
	raw, err := os.ReadFile("/etc/nmt/executions.json")
	var review executionApproval
	if err != nil || !strictJSON(bytes.NewReader(raw), &review) || !review.permits(cmd) {
		return false
	}
	for path, pin := range map[string]string{checkBinary: review.Probe, ctrBinary: review.CTR, isolatedConfig: review.Config} {
		data, err := os.ReadFile(path)
		if err != nil || len(data) == 0 || fmt.Sprintf("%x", sha256.Sum256(data)) != pin {
			return false
		}
	}
	digest, err := bundleDigest(ctx, "/")
	host := hostInventory("/")
	return err == nil && digest == cmd.BundleDigest && host.Ubuntu == "26.04.1" && host.Kernel == "7.0.0-43-generic" && host.CgroupV2 &&
		usableKVM() && activeContainerd(ctx) && activeKata("/")
}

func decimal(n int64) string {
	return strconv.FormatInt(n, 10)
}

func unit(cmd executionCommand) string {
	return "nmt-check-" + cmd.ExecutionID + ".service"
}

func group(cmd executionCommand) string {
	return "/sys/fs/cgroup/system.slice/" + unit(cmd)
}

func socket(cmd executionCommand) string {
	return "/run/nmt/" + cmd.ExecutionID + ".sock"
}

func (k kataAdapter) dir(cmd executionCommand) string {
	return filepath.Join(k.base, cmd.ExecutionID)
}

// No shell, inherited node credentials, stdin, customer output or logs.
func local(ctx context.Context, binary string, args ...string) error {
	p := exec.CommandContext(ctx, binary, args...)
	p.Env = []string{"PATH=/usr/sbin:/usr/bin", "LANG=C"}
	return p.Run()
}

// An absent journal alone is not a fence after a restore. Require independent
// absence of all possible effects before accepting even a stop tombstone.
func (k kataAdapter) absent(ctx context.Context, cmd executionCommand) bool {
	dir := k.dir(cmd)
	for _, path := range []string{dir, socket(cmd)} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	if cmd.Release != nil {
		if _, err := installedBroker().call(ctx, "absent", cmd); err != nil {
			return false
		}
	}
	return unitAbsent(ctx, cmd) && loopDetached(dir+"/disk")
}

func (k kataAdapter) start(ctx context.Context, cmd executionCommand) error {
	if k.base != executionBase || !approved(ctx, cmd) {
		return errNotIssued
	}
	dir := k.dir(cmd)
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	// An exclusive owner marker is required even for partial cleanup.
	if err := durableFile(filepath.Join(dir, "owner"), []byte(cmd.VolumeID)); err != nil {
		return err
	}
	fs := filepath.Join(dir, "fs")
	if err := os.Mkdir(fs, 0700); err != nil {
		return err
	}
	image := filepath.Join(dir, "disk")
	if err := allocate(image, (cmd.Storage+cmd.Filesystem)/4096*4096); err != nil {
		return err
	}
	err := local(ctx, "/usr/sbin/mkfs.ext4",
		"-q", "-F", "-m", "0", "-i", "1048576",
		"-E", "nodiscard", "-O", "^has_journal", image)
	if err != nil {
		return err
	}
	if err := local(ctx, "/usr/bin/mount", "-t", "ext4", "-o", "loop,nodev,nosuid", image, fs); err != nil {
		return err
	}
	if !dedicatedVolume(fs, cmd) {
		return errUnconfirmed
	}
	if cmd.Release != nil {
		if err := prepareRelease(ctx, fs, cmd); err != nil {
			return err
		}
	} else if err := prepareCheck(fs, cmd); err != nil {
		return err
	}
	// Start a fresh, private containerd inside the hard cgroup BEFORE it can
	// fork a shim. Moving an already booted QEMU leaves earlier charges behind.
	remaining := cmd.deadline() - time.Now().UnixMilli() - 2000
	if remaining < 1000 || !cmd.valid(time.Now().UnixMilli()) {
		return errUnconfirmed
	}
	err = local(ctx, "/usr/bin/systemd-run", "--quiet", "--collect", "--service-type=exec", "--unit="+unit(cmd),
		"--description=NMT check "+cmd.VolumeID, "--property=ProtectControlGroups=yes",
		"--property=KillMode=control-group", "--property=TimeoutStopSec=1s", "--property=PrivateNetwork=yes",
		"--property=RuntimeMaxSec="+decimal(remaining)+"ms", "--property=MemorySwapMax=0",
		"--property=MemoryMax="+decimal(cmd.HostMemory/4096*4096),
		fmt.Sprintf("--property=CPUQuota=%d.%d%%", cmd.HostCPU/10, cmd.HostCPU%10), "--property=CPUQuotaPeriodSec=100ms",
		"--property=TasksMax="+decimal(cmd.Pids), "--property=LimitNOFILE="+decimal(cmd.Files),
		"--property=StandardOutput=null", "--property=StandardError=null",
		"--setenv=PATH=/opt/kata/runtime-rs/bin:/usr/local/bin:/usr/sbin:/usr/bin", "--setenv=GOMAXPROCS=2",
		containerdBinary, "--config", isolatedConfig, "--address", socket(cmd), "--root", fs+"/root", "--state", fs+"/state")
	if err != nil {
		return err
	}
	if !waitUntil(ctx, 3*time.Second, func() bool {
		pid := containerdPeer(ctx, socket(cmd))
		return pid > 1 && inGroup(pid, cmd) && boundedGroup(cmd)
	}) {
		return errUnconfirmed
	}
	return local(ctx, ctrBinary, "--address", socket(cmd), "--namespace", "nmt-check",
		"run", "--detach", "--null-io", "--runtime", "io.containerd.kata.v2", "--runtime-config-path", kataConfig,
		"--config", fs+"/spec.json", cmd.ExecutionID)
}

func allocate(path string, size int64) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	return syscall.Fallocate(int(file.Fd()), 0, 0, size)
}

func dedicatedVolume(fs string, cmd executionCommand) bool {
	var parent, mount syscall.Stat_t
	var stats syscall.Statfs_t
	return volumeBacking(fs) == filepath.Dir(fs)+"/disk" && syscall.Stat(filepath.Dir(fs), &parent) == nil && syscall.Lstat(fs, &mount) == nil && mount.Dev != parent.Dev &&
		syscall.Statfs(fs, &stats) == nil && stats.Type == 0xef53 && stats.Blocks*uint64(stats.Bsize) <= uint64(cmd.Storage+cmd.Filesystem)
}

func prepareCheck(fs string, cmd executionCommand) error {
	root := fs + "/guest"
	for _, dir := range []string{root, root + "/proc", root + "/sys", root + "/volume", fs + "/data"} {
		if err := os.Mkdir(dir, 0755); err != nil {
			return err
		}
	}
	probe, err := os.ReadFile(checkBinary)
	if err != nil {
		return err
	}
	if err = os.WriteFile(root+"/check", probe, 0555); err != nil {
		return err
	}
	// Only this preallocated file is writable. No writable directories, other
	// volumes, externally supplied image or executable mounts enter the guest.
	data := fs + "/data/" + cmd.VolumeID
	if err = allocate(data, cmd.Storage); err != nil {
		return err
	}
	if err = os.Chown(data, 1000, 1000); err != nil {
		return err
	}
	spec, err := json.Marshal(checkSpec(fs, cmd))
	if err != nil {
		return err
	}
	return durableFile(fs+"/spec.json", spec)
}

func checkSpec(fs string, cmd executionCommand) map[string]any {
	type obj = map[string]any
	ro := []string{"nosuid", "nodev", "noexec", "ro"}
	memory := (cmd.Memory + 4095) / 4096 * 4096
	return obj{
		"ociVersion": "1.1.0",
		"root":       obj{"path": fs + "/guest", "readonly": true},
		"process": obj{
			"user": obj{"uid": 1000, "gid": 1000}, "noNewPrivileges": true, "cwd": "/",
			"args": []string{
				"/check", cmd.ExecutionID, cmd.VolumeID, decimal(cmd.CPU * 100),
				decimal(memory), decimal(cmd.Pids), decimal(cmd.Files), decimal(cmd.Storage), decimal(cmd.deadline()),
			},
			"env":          []string{"GOMAXPROCS=2"},
			"capabilities": obj{"bounding": []string{}, "effective": []string{}, "permitted": []string{}, "inheritable": []string{}, "ambient": []string{}},
			"rlimits": []obj{
				{"type": "RLIMIT_NOFILE", "soft": cmd.Files, "hard": cmd.Files},
				{"type": "RLIMIT_FSIZE", "soft": cmd.Storage, "hard": cmd.Storage},
				{"type": "RLIMIT_CORE", "soft": 0, "hard": 0},
			},
		},
		"mounts": []obj{
			{"destination": "/proc", "type": "proc", "source": "proc", "options": ro},
			{"destination": "/sys", "type": "sysfs", "source": "sysfs", "options": ro},
			{"destination": "/sys/fs/cgroup", "type": "cgroup", "source": "cgroup", "options": ro},
			{"destination": "/volume", "type": "bind", "source": fs + "/data", "options": []string{"bind", "rw", "nosuid", "nodev", "noexec"}},
		},
		"linux": obj{
			"namespaces": []obj{{"type": "pid"}, {"type": "ipc"}, {"type": "uts"}, {"type": "mount"}, {"type": "network"}, {"type": "cgroup"}},
			"resources": obj{
				"cpu":    obj{"quota": cmd.CPU * 100, "period": 100000},
				"memory": obj{"limit": memory, "swap": memory},
				"pids":   obj{"limit": cmd.Pids},
			},
		},
	}
}

func waitUntil(ctx context.Context, duration time.Duration, check func() bool) bool {
	end := time.Now().Add(duration)
	for ctx.Err() == nil && time.Now().Before(end) {
		if check() {
			return true
		}
		time.Sleep(100 * time.Millisecond)
	}
	return false
}

func stopServiceTask(ctx context.Context, cmd executionCommand) {
	// The immutable lease can shorten the grace period. Never extend it
	// to wait for an unresponsive application or an expired guest.
	remaining := time.Until(time.UnixMilli(cmd.deadline()))
	if cmd.Action != "stop" || !cmd.isService() || remaining <= 0 {
		return
	}
	grace, cancel := context.WithTimeout(ctx, min(remaining, serviceStopGrace))
	defer cancel()
	pid := containerdPeer(grace, socket(cmd))
	if pid <= 1 || !inGroup(pid, cmd) || !runningSandbox(cmd) {
		return
	}
	if local(grace, ctrBinary, "--address", socket(cmd), "--namespace", "nmt-check",
		"tasks", "kill", "--signal", "SIGTERM", cmd.ExecutionID) == nil {
		waitUntil(grace, serviceStopGrace, func() bool { return !runningSandbox(cmd) })
	}
}

func (k kataAdapter) stop(ctx context.Context, cmd executionCommand) error {
	dir := k.dir(cmd)
	if contents(dir+"/owner") != cmd.VolumeID {
		return errUnconfirmed
	}
	// Only the exact per-execution unit can be stopped. Missing responses or a
	// surviving VMM, helper, process group or mount leave the reservation held.
	if !unitAbsent(ctx, cmd) {
		if unitProperty(ctx, cmd, "Description") != "NMT check "+cmd.VolumeID {
			return errUnconfirmed
		}
		stopServiceTask(ctx, cmd)
		if err := local(ctx, "/usr/bin/systemctl", "stop", unit(cmd)); err != nil {
			return err
		}
	}
	if !waitUntil(ctx, 3*time.Second, func() bool { return unitAbsent(ctx, cmd) }) {
		return errUnconfirmed
	}
	// Disk detach and any later recovery can outlive the guest. Keep that
	// time out of compute usage without authorizing a new attachment yet.
	if cmd.isService() {
		if err := recordServiceTime(dir+".ended", max(time.Now().UnixMilli(), cmd.IssuedAt)); err != nil {
			return errUnconfirmed
		}
	}
	fs := dir + "/fs"
	if cmd.Release != nil {
		if _, err := installedBroker().call(ctx, "detach", cmd); err != nil {
			return err
		}
	}
	if dedicatedVolume(fs, cmd) {
		if err := local(ctx, "/usr/bin/umount", fs); err != nil {
			return err
		}
	}
	info, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil || bytes.Contains(info, []byte(dir)) {
		return errUnconfirmed
	}
	if !waitUntil(ctx, 2*time.Second, func() bool { return loopDetached(dir + "/disk") }) {
		return errUnconfirmed
	}
	if err = os.Remove(socket(cmd)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	// The mount is gone. Remove only files created in this exclusive directory.
	for _, path := range []string{fs, dir + "/disk", dir + "/owner", dir} {
		if err = os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func unitProperty(ctx context.Context, cmd executionCommand, name string) string {
	p := exec.CommandContext(ctx, "/usr/bin/systemctl", "show", "-p", name, "--value", unit(cmd))
	p.Env = []string{"LANG=C"}
	out, err := p.Output()
	// Some systemctl versions report a missing unit with a nonzero
	// exit status. An empty response still cannot establish absence.
	value := strings.TrimSpace(string(out))
	if err != nil && (name != "LoadState" || value != "not-found") {
		return ""
	}
	return value
}

func unitAbsent(ctx context.Context, cmd executionCommand) bool {
	if unitProperty(ctx, cmd, "LoadState") != "not-found" {
		return false
	}
	_, err := os.Stat(group(cmd))
	if !errors.Is(err, os.ErrNotExist) {
		return false
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if _, err = strconv.Atoi(entry.Name()); err != nil {
			continue
		}
		data, err := os.ReadFile("/proc/" + entry.Name() + "/cmdline")
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return false
		}
		if bytes.Contains(data, []byte(cmd.ExecutionID)) {
			return false
		}
	}
	return true
}

func volumeBacking(fs string) string {
	for _, line := range strings.Split(contents("/proc/self/mountinfo"), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 5 && fields[4] == fs {
			return contents("/sys/dev/block/" + fields[2] + "/loop/backing_file")
		}
	}
	return ""
}

func loopDetached(path string) bool {
	devices, err := os.ReadDir("/sys/block")
	if err != nil {
		return false
	}
	for _, device := range devices {
		if !strings.HasPrefix(device.Name(), "loop") {
			continue
		}
		data, err := os.ReadFile("/sys/block/" + device.Name() + "/loop/backing_file")
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return false
		}
		if strings.TrimSpace(string(data)) == path {
			return false
		}
	}
	return true
}
