//go:build linux && amd64

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

var ubuntuVersion = regexp.MustCompile(`(?m)^VERSION="([0-9]+\.[0-9]+\.[0-9]+) LTS( |")`)

func hostInventory(root string) preflightEvidence {
	evidence := preflightEvidence{
		Architecture:  "x86_64", // This collector is built only for Linux amd64.
		Kernel:        contents(filepath.Join(root, "proc/sys/kernel/osrelease")),
		CgroupV2:      unifiedCgroups(root),
		CPUMillicores: physicalCPU(contents(filepath.Join(root, "proc/cpuinfo"))),
	}
	release := contents(filepath.Join(root, "etc/os-release"))
	version := ubuntuVersion.FindStringSubmatch(release)
	if slices.Contains(strings.Split(release, "\n"), "ID=ubuntu") && len(version) > 1 {
		evidence.Ubuntu = version[1]
	}
	memory := contents(filepath.Join(root, "proc/meminfo"))
	for _, line := range strings.Split(memory, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 3 || fields[2] != "kB" {
			continue
		}
		kib, err := strconv.ParseUint(fields[1], 10, 53)
		if err != nil {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			evidence.MemoryBytes = kib * 1024
		case "MemAvailable:":
			evidence.MemoryAvailableBytes = kib * 1024
		}
	}
	return evidence
}

// Do not multiply physical capacity by the number of SMT siblings.
func physicalCPU(info string) uint64 {
	cores := map[[2]string]bool{}
	for _, record := range strings.Split(info, "\n\n") {
		fields := map[string]string{}
		for _, line := range strings.Split(record, "\n") {
			name, value, _ := strings.Cut(line, ":")
			fields[strings.TrimSpace(name)] = strings.TrimSpace(value)
		}
		flags := strings.Fields(fields["flags"])
		if fields["physical id"] == "" || fields["core id"] == "" ||
			(!slices.Contains(flags, "vmx") && !slices.Contains(flags, "svm")) {
			return 0
		}
		cores[[2]string{fields["physical id"], fields["core id"]}] = true
	}
	return uint64(len(cores)) * 1000
}

func unifiedCgroups(root string) bool {
	cgroup := filepath.Join(root, "sys/fs/cgroup")
	controllers := strings.Fields(contents(filepath.Join(cgroup, "cgroup.controllers")))
	for _, name := range []string{"cpu", "memory", "pids", "io"} {
		if !slices.Contains(controllers, name) {
			return false
		}
	}
	path, ok := strings.CutPrefix(contents(filepath.Join(root, "proc/self/cgroup")), "0::")
	if !ok || !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return false
	}
	// This host-only inventory does not estimate capacity inside a limited
	// management container or a slice with a finite ancestor CPU/RAM budget.
	for path != "/" {
		dir := filepath.Join(cgroup, path)
		if !strings.HasPrefix(contents(filepath.Join(dir, "cpu.max")), "max ") ||
			contents(filepath.Join(dir, "memory.max")) != "max" {
			return false
		}
		path = filepath.Dir(path)
	}
	return true
}

func usableKVM() bool {
	for _, path := range []string{"/dev/vhost-vsock", "/dev/vhost-net", "/dev/net/tun"} {
		file, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			return false
		}
		info, err := file.Stat()
		file.Close()
		if err != nil || info.Mode()&os.ModeCharDevice == 0 {
			return false
		}
	}
	kvm, err := os.OpenFile("/dev/kvm", os.O_RDWR, 0)
	if err != nil {
		return false
	}
	defer kvm.Close()
	// Linux KVM_GET_API_VERSION and KVM_CREATE_VM. No vCPU, memory, disk
	// or guest code is attached to this transient handle.
	const getAPIVersion = 0xae00
	const createVM = 0xae01
	version, _, errno := syscall.Syscall(syscall.SYS_IOCTL, kvm.Fd(), getAPIVersion, 0)
	if errno != 0 || version != 12 {
		return false
	}
	vm, _, errno := syscall.Syscall(syscall.SYS_IOCTL, kvm.Fd(), createVM, 0)
	if errno != 0 {
		return false
	}
	return syscall.Close(int(vm)) == nil
}
