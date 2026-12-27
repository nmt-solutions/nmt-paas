//go:build linux && amd64

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

func buildDiskSize(cmd executionCommand) int64 {
	return (cmd.Storage + cmd.Filesystem/2) / 4096 * 4096
}

func createBuildDisk(ctx context.Context, dir string, cmd executionCommand) error {
	disk := dir + "/scratch"
	data := dir + "/fs/data"
	if err := os.Mkdir(data, 0700); err != nil {
		return err
	}
	if err := allocate(disk, buildDiskSize(cmd)); err != nil {
		return err
	}
	if err := local(ctx, "/usr/sbin/mkfs.ext4", "-q", "-F", "-m", "0", "-b", "4096", "-i", "32768", "-O", "quota,project", "-E", "nodiscard,quotatype=prjquota", disk); err != nil {
		return fmt.Errorf("format build disk: %w", err)
	}
	if err := local(ctx, "/usr/bin/mount", "-t", "ext4", "-o", "loop,nosuid,nodev,noexec,prjquota", disk, data); err != nil {
		return fmt.Errorf("mount build disk: %w", err)
	}
	if volumeBacking(data) != disk || !quotaMount(data) || os.Chown(data, 1000, 1000) != nil || os.Chmod(data, 0700) != nil {
		return errUnconfirmed
	}
	// This project is local to a newly formatted, single-execution filesystem.
	if err := local(ctx, "/usr/bin/chattr", "-p", "1002", "+P", data); err != nil {
		return err
	}
	rounded := (cmd.Storage + 4095) / 4096 * 4096
	allocated, err := extentCost(data, cmd.Storage)
	var stat unix.Stat_t
	if err != nil || allocated < rounded || allocated > rounded+(1<<20) || unix.Stat(data, &stat) != nil {
		return fmt.Errorf("measure build extents: %w", errUnconfirmed)
	}
	hardKiB := (stat.Blocks*512 + allocated) / 1024
	if err := local(ctx, "/usr/sbin/setquota", "-P", "1002", "0", decimal(hardKiB), "0", "0", data); err != nil {
		return fmt.Errorf("set project limit: %w", err)
	}
	return verifyBuildLimit(ctx, data, cmd.Storage, rounded)
}

func quotaProbe(data string) (*os.File, error) {
	fd, err := unix.Open(data, unix.O_TMPFILE|unix.O_RDWR|unix.O_CLOEXEC, 0600)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), "probe"), nil
}

// Extent metadata is also billed to the project. Measure it on this disk.
func extentCost(data string, requested int64) (int64, error) {
	file, err := quotaProbe(data)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	var stat unix.Stat_t
	if unix.Fallocate(int(file.Fd()), 0, 0, requested) != nil || file.Sync() != nil || unix.Fstat(int(file.Fd()), &stat) != nil {
		return 0, errUnconfirmed
	}
	return stat.Blocks * 512, nil
}

func verifyBuildLimit(ctx context.Context, data string, requested, rounded int64) error {
	// Root can exceed project limits. Give the guest UID only an anonymous
	// file descriptor and require EDQUOT specifically, never generic ENOSPC.
	const check = `import errno, os, sys
os.posix_fallocate(3, 0, int(sys.argv[1]))
try:
    os.posix_fallocate(3, int(sys.argv[2]), 4096)
except OSError as error:
    if error.errno == errno.EDQUOT:
        sys.exit(0)
sys.exit(1)`
	file, err := quotaProbe(data)
	if err != nil {
		return err
	}
	defer file.Close()
	child := exec.CommandContext(ctx, "/usr/bin/python3", "-I", "-B", "-c", check, decimal(requested), decimal(rounded))
	child.Dir = "/"
	child.Env = []string{"LANG=C"}
	child.ExtraFiles = []*os.File{file}
	child.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 1000, Gid: 1000}}
	if err := child.Run(); err != nil {
		return fmt.Errorf("verify guest quota: %w", err)
	}
	return nil
}

func removeBuildDisk(ctx context.Context, dir string) error {
	disk := dir + "/scratch"
	data := dir + "/fs/data"
	backing := volumeBacking(data)
	if backing != "" {
		if backing != disk || unix.Unmount(data, 0) != nil {
			return errUnconfirmed
		}
	}
	if !waitUntil(ctx, 2*time.Second, func() bool { return loopDetached(disk) }) {
		return errUnconfirmed
	}
	var stat unix.Stat_t
	err := unix.Lstat(disk, &stat)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || stat.Mode&unix.S_IFMT != unix.S_IFREG || stat.Uid != 0 || stat.Nlink != 1 {
		return errUnconfirmed
	}
	return os.Remove(disk)
}
