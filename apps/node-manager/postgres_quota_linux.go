//go:build linux && amd64

package main

import (
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Linux uapi linux/fs.h and linux/quota.h on the pinned amd64 host.
// Read only. The trusted broker must provision the project on the dedicated
// ext4 volume after initdb and before the first customer connection.
const (
	getProjectAttributes = 0x801c581f // FS_IOC_FSGETXATTR
	projectInherit       = 0x200      // FS_XFLAG_PROJINHERIT
	getProjectQuota      = 0x80000702 // QCMD(Q_GETQUOTA, PRJQUOTA)
)

type projectAttributes struct {
	flags, extentSize, extents, id, cowExtentSize uint32
	pad                                           [8]byte
}

type projectLimits struct {
	hardKiB, softKiB, usedBytes  uint64
	inodeHard, inodeSoft, inodes uint64
	blockTime, inodeTime         uint64
	valid                        uint32
}

func readProject(fd int) (projectAttributes, error) {
	var attr projectAttributes
	_, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(fd), getProjectAttributes, uintptr(unsafe.Pointer(&attr)))
	if errno != 0 {
		return attr, errno
	}
	return attr, nil
}

func outsideProject(path string, id uint32) bool {
	dir, err := os.Open(path)
	if err != nil {
		return false
	}
	defer dir.Close()
	attr, err := readProject(int(dir.Fd()))
	return err == nil && attr.id != id
}

func quotaMount(root string) bool {
	// Accounting alone is insufficient. Require project quota enforcement
	// and no submount that could move data out of the reviewed filesystem.
	ok := false
	for _, line := range strings.Split(contents("/proc/self/mountinfo"), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 10 {
			return false
		}
		if strings.HasPrefix(fields[4], root+"/") {
			return false
		}
		if fields[4] == root {
			options := strings.Split(fields[len(fields)-1], ",")
			if ok || fields[3] != "/" || fields[len(fields)-3] != "ext4" || !slices.Contains(options, "prjquota") {
				return false
			}
			ok = true
		}
	}
	return ok
}

// New forks inherit the directory project. Retained files predate the
// attachment, so also inspect their individual project IDs before boot.
func retainedProject(dir *os.File, project uint32) bool {
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return false
	}
	for _, name := range names {
		stem, _, _ := strings.Cut(name, "_")
		stem, _, _ = strings.Cut(stem, ".")
		node, err := strconv.ParseUint(stem, 10, 32)
		if err != nil || node < 16384 {
			continue
		}
		fd, err := unix.Openat(int(dir.Fd()), name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
		if err != nil {
			return false
		}
		attr, err := readProject(fd)
		unix.Close(fd)
		if err != nil || attr.id != project {
			return false
		}
	}
	return true
}

func inspectPostgresQuota(root string, cmd executionCommand, beforeBoot bool) (*postgresQuota, error) {
	if !quotaMount(root) {
		return nil, errUnconfirmed
	}
	// statfs excludes filesystem metadata. Check the whole backing block
	// device against the reservation independently of its usable space.
	var device unix.Stat_t
	if unix.Lstat(root, &device) != nil || device.Mode&unix.S_IFMT != unix.S_IFDIR {
		return nil, errUnconfirmed
	}
	sizePath := fmt.Sprintf("/sys/dev/block/%d:%d/size", unix.Major(device.Dev), unix.Minor(device.Dev))
	sectors, err := strconv.ParseUint(contents(sizePath), 10, 64)
	budget := cmd.Storage + cmd.Postgres.Protected + cmd.Filesystem/2
	if err != nil || budget <= 0 || sectors == 0 || sectors > uint64(budget)/512 {
		return nil, errUnconfirmed
	}
	var fs unix.Statfs_t
	if unix.Statfs(root, &fs) != nil || fs.Bsize != 4096 || fs.Bfree < fs.Bavail ||
		fs.Blocks < fs.Bfree || fs.Blocks > sectors/8 {
		return nil, errUnconfirmed
	}
	// The consumer cannot create databases or select another tablespace.
	// This covers explicit pg_default as well as implicit placement.
	for _, path := range []string{"/pgdata", "/pgdata/base", "/pgdata/pg_wal", "/pgdata/base/5"} {
		info, err := os.Lstat(root + path)
		if err != nil || !info.IsDir() {
			return nil, errUnconfirmed
		}
	}
	dir, err := os.Open(root + "/pgdata/base/5")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	attr, err := readProject(int(dir.Fd()))
	if err != nil || attr.id == 0 || attr.flags&projectInherit == 0 {
		return nil, errUnconfirmed
	}
	for _, path := range []string{"", "/pgdata", "/pgdata/base", "/pgdata/pg_wal"} {
		if !outsideProject(root+path, attr.id) {
			return nil, errUnconfirmed
		}
	}
	var limits projectLimits
	_, _, errno := unix.Syscall6(unix.SYS_QUOTACTL_FD, dir.Fd(), getProjectQuota,
		uintptr(attr.id), uintptr(unsafe.Pointer(&limits)), 0, 0)
	if errno != 0 || limits.valid&3 != 3 || limits.hardKiB == 0 ||
		limits.hardKiB > uint64(cmd.Storage+cmd.Filesystem)/1024 ||
		(limits.softKiB != 0 && limits.softKiB < limits.hardKiB) {
		return nil, errUnconfirmed
	}
	quota := &postgresQuota{
		ProjectBytes: int64(limits.hardKiB) * 1024,
		VolumeBytes:  int64(fs.Blocks-(fs.Bfree-fs.Bavail)) * fs.Bsize,
	}
	if !quota.covers(cmd) || (beforeBoot && !retainedProject(dir, attr.id)) {
		return nil, errUnconfirmed
	}
	// Charge pre-existing directory blocks in addition to usable pages.
	// A retained customer allocation intentionally occupies this space.
	if cmd.Postgres.Initialize && (beforeBoot || cmd.Action == "start") {
		usable := uint64((cmd.Storage + 8191) / 8192 * 8192)
		if limits.usedBytes > uint64(quota.ProjectBytes)-usable {
			return nil, errUnconfirmed
		}
	}
	return quota, nil
}
