//go:build linux && amd64 && nmt_provisioner

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

func main() {
	unix.Umask(0077)
	if len(os.Args) == 3 && os.Args[1] == "check-guest" {
		if err := checkGuestTransfer(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, "Private image check failed", err)
			os.Exit(1)
		}
		fmt.Println("Verified image, sealed runtime input and cleanup")
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "check-storage" {
		if err := checkBuildStorage(); err != nil {
			fmt.Fprintln(os.Stderr, "Build storage check failed", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 1 || runBuildProvisioner() != nil {
		fmt.Fprintln(os.Stderr, "Build provisioner unavailable")
		os.Exit(1)
	}
}

// No assignment, owner or approval can be supplied to the diagnostic.
// It never unpacks an image, starts customer code or touches a live volume.
func checkGuestTransfer(image string) (result error) {
	self, err := os.Readlink("/proc/self/ns/mnt")
	init, initErr := os.Readlink("/proc/1/ns/mnt")
	if os.Geteuid() != 0 || err != nil || initErr != nil || self == init ||
		!quotaMount(filepath.Dir(executionBase)) || !imagePattern.MatchString(image) {
		return errUnconfirmed
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return err
	}
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	expiry := time.Now().Add(45 * time.Second).UnixMilli()
	cmd := executionCommand{
		Action: "start", ExecutionID: fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:]),
		Release:   &releaseScope{Image: image, ArchiveLimit: 120000000},
		ExpiresAt: expiry, LeaseExpiresAt: expiry,
		executionLimits: executionLimits{Workload: "backend"},
	}
	fs, err := os.MkdirTemp(executionBase, "guest-review-")
	if err != nil {
		return err
	}
	defer func() {
		if err := detachInputs(fs, cmd.ExecutionID, "inputs"); err != nil {
			result = errors.Join(result, err)
			return
		}
		result = errors.Join(result, os.RemoveAll(fs))
	}()
	if err := fetchGuest(context.Background(), fs, cmd); err != nil {
		return err
	}
	entries, err := os.ReadDir(fs + "/inputs")
	if err != nil || len(entries) != 1 || entries[0].Name() != "RUNTIME_CHECK" {
		return errUnconfirmed
	}
	info, err := entries[0].Info()
	if err != nil || info.Size() != 32 {
		return errUnconfirmed
	}
	if err := os.WriteFile(fs+"/inputs/unexpected", nil, 0600); !errors.Is(err, unix.EROFS) {
		return errors.New("runtime inputs still writable")
	}
	return nil
}

// Exercise the actual quota, input and cleanup code with disposable files.
// Never touch a live journal, open the source bridge or boot a VM here.
func checkBuildStorage() error {
	self, err := os.Readlink("/proc/self/ns/mnt")
	init, initErr := os.Readlink("/proc/1/ns/mnt")
	if os.Geteuid() != 0 || err != nil || initErr != nil || self == init || !quotaMount(filepath.Dir(executionBase)) {
		return errUnconfirmed
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	for _, size := range []int64{2_000_000_000, 10_000_000_000, 20_000_000_000} {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		err := exerciseBuildDisk(ctx, size, filepath.Join(filepath.Dir(executable), "nmt-build"))
		cancel()
		if err != nil {
			return err
		}
		fmt.Println("Verified guest quota and cleanup", size)
	}
	return nil
}

func exerciseBuildDisk(ctx context.Context, size int64, helper string) (result error) {
	dir, err := os.MkdirTemp(executionBase, "storage-review-")
	if err != nil {
		return err
	}
	fs := dir + "/fs"
	id := filepath.Base(dir)
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		err := detachBuildInputs(fs, id)
		if err == nil {
			err = removeBuildDisk(cleanup, dir)
		}
		if err == nil && volumeBacking(fs) == dir+"/disk" {
			err = unix.Unmount(fs, 0)
		}
		if err == nil && !waitUntil(cleanup, 2*time.Second, func() bool { return loopDetached(dir + "/disk") }) {
			err = errUnconfirmed
		}
		if err == nil {
			for _, path := range []string{fs, dir + "/disk", dir} {
				if e := os.Remove(path); e != nil && !os.IsNotExist(e) {
					err = e
					break
				}
			}
		}
		if err != nil {
			result = errors.Join(result, fmt.Errorf("check cleanup %s: %w", id, err))
		}
	}()
	var cmd executionCommand
	cmd.Storage = size
	cmd.Filesystem = 1 << 30
	cmd.Workload = "build"
	cmd.Release = &releaseScope{}
	if os.Mkdir(fs, 0700) != nil || allocate(dir+"/disk", cmd.scratchBytes()) != nil ||
		local(ctx, "/usr/sbin/mkfs.ext4", "-q", "-F", "-m", "0", "-i", "65536", "-E", "nodiscard", "-O", "^has_journal", dir+"/disk") != nil ||
		local(ctx, "/usr/bin/mount", "-t", "ext4", "-o", "loop,nodev,nosuid", dir+"/disk", fs) != nil || !dedicatedVolume(fs, cmd) {
		return errors.New("workspace mount failed")
	}
	if size == 2_000_000_000 {
		pin, err := stageBuilder(ctx, fs, helper)
		if err != nil {
			return fmt.Errorf("stage offline builder: %w", err)
		}
		fmt.Println("Candidate builder root", pin)
	}
	if err := createBuildDisk(ctx, dir, cmd); err != nil {
		return err
	}
	if err := mountBuildInputs(fs, id); err != nil {
		return err
	}
	var stream bytes.Buffer
	for _, name := range []string{"context/Dockerfile", "context/source/index.js", "secrets/NMT_CANARY"} {
		if writeBridgeFrame(&stream, map[string]any{"name": name, "size": 1, "executable": false}) != nil {
			return errUnconfirmed
		}
		stream.WriteByte('x')
	}
	if writeBridgeFrame(&stream, map[string]bool{"done": true}) != nil || receiveBuildInputs(&stream, fs) != nil {
		return errors.New("input transfer failed")
	}
	for _, name := range []string{"context", "secrets", "data"} {
		if err := sealBuildMount(fs + "/" + name); err != nil {
			return err
		}
		if err := os.WriteFile(fs+"/"+name+"/unexpected", nil, 0600); !errors.Is(err, unix.EROFS) {
			return errors.New("mount still writable")
		}
	}
	return nil
}
