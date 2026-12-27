//go:build linux && amd64

package main

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func inGroup(pid int, cmd executionCommand) bool {
	location := contents("/proc/" + strconv.Itoa(pid) + "/cgroup")
	return location == "0::/system.slice/"+unit(cmd)+"/control"
}

func boundedGroup(cmd executionCommand) bool {
	base := group(cmd)
	return contents(base+"/cpu.max") == decimal(cmd.HostCPU*100)+" 100000" &&
		contents(base+"/memory.max") == decimal(cmd.HostMemory/4096*4096) &&
		contents(base+"/memory.swap.max") == "0" && contents(base+"/pids.max") == decimal(cmd.Pids)
}

func boundedFiles(pid int, cmd executionCommand) bool {
	path := "/proc/" + strconv.Itoa(pid) + "/limits"
	for _, line := range strings.Split(contents(path), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 6 && strings.Join(fields[:3], " ") == "Max open files" {
			return fields[3] == decimal(cmd.Files) && fields[4] == decimal(cmd.Files)
		}
	}
	return false
}

// The service retains the hard limits. systemd puts containerd in control
// and Kata manages sandbox inside that same private cgroup namespace.
func executionProcesses(base string) []int {
	var processes []int
	seen := make(map[int]bool)
	for _, name := range []string{"", "control", "sandbox"} {
		dir := filepath.Join(base, name)
		entries, err := os.ReadDir(dir)
		if err != nil {
			return nil
		}
		for _, entry := range entries {
			if entry.IsDir() && (name != "" || (entry.Name() != "sandbox" && entry.Name() != "control")) {
				return nil
			}
		}
		data, err := os.ReadFile(filepath.Join(dir, "cgroup.procs"))
		if err != nil {
			return nil
		}
		fields := strings.Fields(string(data))
		if (name == "") != (len(fields) == 0) {
			return nil
		}
		for _, field := range fields {
			pid, err := strconv.Atoi(field)
			if err != nil || pid <= 1 || seen[pid] {
				return nil
			}
			seen[pid] = true
			processes = append(processes, pid)
		}
	}
	return processes
}

func runningSandbox(cmd executionCommand) bool {
	if !boundedGroup(cmd) {
		return false
	}
	shim, qemu := 0, 0
	for _, pid := range executionProcesses(group(cmd)) {
		if !boundedFiles(pid, cmd) {
			return false
		}
		if runningBinary("/", pid, shimBinary) {
			if shim != 0 {
				return false
			}
			shim = pid
		}
		if runningBinary("/", pid, qemuBinary) {
			if qemu != 0 {
				return false
			}
			qemu = pid
		}
	}
	return shim > 1 && qemu > 1 && verifyVM("/", shim, qemu, cmd.ExecutionID)
}

func guestProof(path string, cmd executionCommand) (observation, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return observation{}, err
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || !stat.Mode().IsRegular() || stat.Size() != cmd.Storage {
		return observation{}, errUnconfirmed
	}
	var buf [512]byte
	if _, err = file.ReadAt(buf[:], 0); err != nil {
		return observation{}, err
	}
	line, _, ok := strings.Cut(string(buf[:]), "\n")
	fields := strings.Split(line, " ")
	if !ok || len(fields) != 7 || fields[0] != "nmt-check-v1" || fields[1] != cmd.ExecutionID || fields[2] != cmd.VolumeID ||
		!uuid.MatchString(fields[3]) || fields[3] == contents("/proc/sys/kernel/random/boot_id") || !digestPattern.MatchString(fields[5]) {
		return observation{}, errUnconfirmed
	}
	timestamp, err := strconv.ParseInt(fields[4], 10, 64)
	now := time.Now().UnixMilli()
	if err != nil || timestamp < cmd.IssuedAt || timestamp > now+1000 || timestamp < now-2000 || now >= cmd.deadline() {
		return observation{}, errUnconfirmed
	}
	pub, _ := hex.DecodeString(fields[5])
	sig, err := hex.DecodeString(fields[6])
	if err != nil || !ed25519.Verify(pub, []byte(strings.Join(fields[:5], " ")), sig) {
		return observation{}, errUnconfirmed
	}
	return observation{State: "running", BootID: fields[3], CredentialID: fields[5]}, nil
}

func (k kataAdapter) inspect(ctx context.Context, cmd executionCommand) (observation, error) {
	fs := k.dir(cmd) + "/fs"
	if !dedicatedVolume(fs, cmd) {
		return observation{}, errUnconfirmed
	}
	if cmd.Release != nil || cmd.Postgres != nil {
		if !waitUntil(ctx, 5*time.Second, func() bool { return runningSandbox(cmd) }) {
			return observation{}, errUnconfirmed
		}
		reply, err := installedBroker().call(ctx, "observe", cmd)
		if err != nil || !runningSandbox(cmd) {
			return observation{}, errUnconfirmed
		}
		if cmd.Postgres != nil {
			// Measure on the host. Never accept the broker's declared size
			// as evidence that the active writer has a hard quota.
			quota, err := inspectPostgresQuota(fs+"/data", cmd, false)
			if err != nil {
				return observation{}, errUnconfirmed
			}
			reply.Guest.PostgresQuota = quota
		}
		if cmd.Action == "renew" && reply.Guest.State == "running" && !renewUnit(ctx, cmd) {
			return observation{}, errUnconfirmed
		}
		return *reply.Guest, nil
	}
	var result observation
	if !waitUntil(ctx, 5*time.Second, func() bool {
		proof, err := guestProof(fs+"/data/"+cmd.VolumeID, cmd)
		if err != nil || !runningSandbox(cmd) {
			return false
		}
		result = proof
		return true
	}) {
		return observation{}, errUnconfirmed
	}
	return result, nil
}
