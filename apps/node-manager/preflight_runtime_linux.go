//go:build linux && amd64

package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

const (
	stackFile        = "/etc/nmt/runtime-versions"
	containerdBinary = "/usr/local/bin/containerd"
	shimBinary       = "/opt/kata/runtime-rs/bin/containerd-shim-kata-v2"
	qemuBinary       = "/opt/kata/bin/qemu-system-x86_64"
	guestKernel      = "/opt/kata/share/kata-containers/vmlinux.container"
	guestImage       = "/opt/kata/share/kata-containers/kata-containers.img"
)

func contents(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func bundlePaths() []string {
	return []string{
		stackFile,
		"/etc/containerd/config.toml",
		"/etc/kata-containers/configuration.toml",
		containerdBinary,
		shimBinary,
		qemuBinary,
		guestKernel,
		guestImage,
		"/opt/nmt/bundle/buildkitd",
		"/opt/nmt/bundle/node",
		"/opt/nmt/bundle/postgres",
	}
}

// The administrator independently hashes this exact inventory from the
// reviewed installation. No path comes from the network or a manifest.
func bundleDigest(ctx context.Context, root string) (string, error) {
	bundle := sha256.New()
	for _, path := range bundlePaths() {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		file, err := os.Open(filepath.Join(root, path))
		if err != nil {
			return "", err
		}
		hash := sha256.New()
		n, err := io.Copy(hash, file)
		file.Close()
		if err != nil || n == 0 {
			return "", errors.New("incomplete runtime bundle")
		}
		fmt.Fprintf(bundle, "%x  %s\n", hash.Sum(nil), path)
	}
	return fmt.Sprintf("%x", bundle.Sum(nil)), nil
}

func runningBinary(root string, pid int, path string) bool {
	if pid <= 1 {
		return false
	}
	installed, err := os.Stat(filepath.Join(root, path))
	if err != nil {
		return false
	}
	running, err := os.Stat(filepath.Join(root, "proc", strconv.Itoa(pid), "exe"))
	return err == nil && os.SameFile(installed, running)
}

func activeContainerd(ctx context.Context) bool {
	return containerdPeer(ctx, "/run/containerd/containerd.sock") > 1
}

func containerdPeer(ctx context.Context, address string) int {
	// Authenticate the actual peer of the system socket, not a PATH lookup.
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", address)
	if err != nil {
		return 0
	}
	defer conn.Close()
	socket, err := conn.(*net.UnixConn).SyscallConn()
	if err != nil {
		return 0
	}
	var peer *syscall.Ucred
	err = socket.Control(func(fd uintptr) {
		peer, _ = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	if err != nil || peer == nil || !runningBinary("/", int(peer.Pid), containerdBinary) {
		return 0
	}
	return int(peer.Pid)
}

// An independently booted, operator-owned canary must already be running.
// Preflight cannot launch a guest or select any other container.
func activeKata(root string) bool {
	shim, err := strconv.Atoi(contents(filepath.Join(root, "run/nmt/preflight-shim.pid")))
	if err != nil || !runningBinary(root, shim, shimBinary) {
		return false
	}
	qemu, err := strconv.Atoi(contents(filepath.Join(root, "run/nmt/preflight-qemu.pid")))
	if err != nil || !runningBinary(root, qemu, qemuBinary) {
		return false
	}
	return verifyVM(root, shim, qemu, "nmt-preflight")
}

func verifyVM(root string, shim, qemu int, name string) bool {
	shimArgs := strings.Split(contents(filepath.Join(root, "proc", strconv.Itoa(shim), "cmdline")), "\x00")
	id := slices.Index(shimArgs, "-id")
	if id < 0 || id+1 >= len(shimArgs) || shimArgs[id+1] != name {
		return false
	}
	proc := filepath.Join(root, "proc", strconv.Itoa(qemu))
	fields := strings.Split(contents(filepath.Join(proc, "status")), "\n")
	if !slices.Contains(fields, "PPid:\t"+strconv.Itoa(shim)) ||
		(!slices.Contains(fields, "State:\tS (sleeping)") && !slices.Contains(fields, "State:\tR (running)")) {
		return false
	}
	args := strings.Split(contents(filepath.Join(proc, "cmdline")), "\x00")
	kernel := slices.Index(args, "-kernel")
	if kernel < 0 || kernel+1 >= len(args) || slices.Contains(args[kernel+1:], "-kernel") {
		return false
	}
	// Kata resolves the installed symlink before invoking QEMU. Only the
	// pinned path and its exact canonical target identify this kernel.
	actual := args[kernel+1]
	resolved, err := filepath.EvalSymlinks(filepath.Join(root, guestKernel))
	if err != nil || !filepath.IsAbs(actual) || filepath.Clean(actual) != actual ||
		(actual != guestKernel && filepath.Join(root, actual) != resolved) {
		return false
	}
	image, err := os.Stat(filepath.Join(root, guestImage))
	if err != nil {
		return false
	}
	fds, err := os.ReadDir(filepath.Join(proc, "fd"))
	if err != nil {
		return false
	}
	var hasVM, hasImage bool
	for _, fd := range fds {
		path := filepath.Join(proc, "fd", fd.Name())
		target, err := os.Readlink(path)
		if err != nil {
			continue
		}
		if target == "anon_inode:kvm-vm" || target == "anon_inode:[kvm-vm]" {
			hasVM = true
		}
		if filepath.IsAbs(target) && !hasImage {
			open, err := os.Stat(path)
			hasImage = err == nil && os.SameFile(image, open)
		}
	}
	return hasVM && hasImage
}
