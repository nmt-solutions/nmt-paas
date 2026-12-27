//go:build linux && amd64

package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

const offlineBuilder = "/opt/nmt/build/offline/guest"

// Copy only regular files, directories and links into a new root. Preserve
// link targets without following them on the host. The digest covers the
// installed helper, every path, normalized permissions and all file bytes.
func stageBuilder(ctx context.Context, fs, helper string) (string, error) {
	root := fs + "/guest"
	hash := sha256.New()
	err := filepath.WalkDir(offlineBuilder, func(path string, entry os.DirEntry, err error) error {
		if err != nil || ctx.Err() != nil {
			return errUnconfirmed
		}
		rel, err := filepath.Rel(offlineBuilder, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(root, rel)
		info, err := entry.Info()
		if err != nil {
			return err
		}
		mode := info.Mode().Perm()
		fmt.Fprintf(hash, "%q %o ", rel, mode)
		switch {
		case entry.IsDir():
			fmt.Fprintln(hash, "directory")
			if err := os.Mkdir(dest, 0700); err != nil {
				return err
			}
			return os.Chmod(dest, mode)
		case info.Mode()&os.ModeSymlink != 0:
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			fmt.Fprintf(hash, "link %q\n", link)
			return os.Symlink(link, dest)
		case info.Mode().IsRegular():
			if rel == "nmt/build" {
				path = helper
			}
			digest, err := copyBuilderFile(path, dest, mode)
			if err != nil {
				return err
			}
			fmt.Fprintln(hash, "file", digest)
			return nil
		default:
			return errUnconfirmed
		}
	})
	if err != nil {
		return "", err
	}
	// virtiofs drops file capabilities. Only the two mapping helpers on
	// this disposable copy need setuid. Never set it on a suid host mount.
	var stats unix.Statfs_t
	if unix.Statfs(root, &stats) != nil || stats.Flags&unix.ST_NOSUID == 0 {
		return "", errUnconfirmed
	}
	for _, kind := range []string{"uid", "gid"} {
		rel := "usr/bin/new" + kind + "map"
		if !regularBuilderFile(root, rel) || os.Chmod(root+"/"+rel, os.ModeSetuid|0755) != nil {
			return "", errUnconfirmed
		}
		fmt.Fprintln(hash, "guest setuid", rel)
	}
	for _, name := range []string{"nmt/build", "usr/bin/buildkitd", "usr/bin/rootlesskit", "usr/bin/buildctl"} {
		if !regularBuilderFile(root, name) {
			return "", errUnconfirmed
		}
	}
	return fmt.Sprintf("%x", hash.Sum(nil)), nil
}

func regularBuilderFile(root, name string) bool {
	path := root + "/" + name
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || resolved != path {
		return false
	}
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
}

func copyBuilderFile(src, dest string, mode os.FileMode) (string, error) {
	from, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer from.Close()
	to, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	digest := sha256.New()
	_, err = io.Copy(io.MultiWriter(to, digest), from)
	closeErr := to.Close()
	if err != nil || closeErr != nil || os.Chmod(dest, mode) != nil {
		return "", errUnconfirmed
	}
	return fmt.Sprintf("%x", digest.Sum(nil)), nil
}

const inputFlags = unix.MS_NOSUID | unix.MS_NODEV | unix.MS_NOEXEC

func mountBuildInputs(fs, id string) error {
	for name, size := range map[string]string{"context": "256m", "secrets": "4m"} {
		path := fs + "/" + name
		if os.Mkdir(path, 0700) != nil {
			return errUnconfirmed
		}
		if err := unix.Mount("nmt-"+id+"-"+name, path, "tmpfs", inputFlags, "mode=0700,uid=1000,gid=1000,size="+size); err != nil {
			return err
		}
	}
	return nil
}

func sealBuildMount(path string) error {
	if err := unix.Mount("", path, "", unix.MS_REMOUNT|unix.MS_RDONLY|inputFlags, ""); err != nil {
		return err
	}
	var stats unix.Statfs_t
	const required = unix.ST_RDONLY | unix.ST_NOEXEC | unix.ST_NOSUID | unix.ST_NODEV
	if unix.Statfs(path, &stats) != nil || stats.Flags&required != required {
		return errUnconfirmed
	}
	return nil
}

func detachBuildInputs(fs, id string) error {
	return detachInputs(fs, id, "context", "secrets")
}

func detachInputs(fs, id string, names ...string) error {
	targets := make(map[string]bool)
	for _, name := range names {
		targets[fs+"/"+name] = true
	}
	raw, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 10 {
			continue
		}
		path := fields[4]
		if !targets[path] {
			continue
		}
		if fields[len(fields)-3] != "tmpfs" || fields[len(fields)-2] != "nmt-"+id+"-"+filepath.Base(path) || unix.Unmount(path, 0) != nil {
			return errUnconfirmed
		}
	}
	return nil
}
