// nmt-build runs only inside a reviewed, disposable build guest. All paths
// are fixed in its root image. No provider settings or host sockets enter it.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const scratch = "/scratch"
const endpoint = "unix:///scratch/runtime/buildkitd.sock"

var invalid = errors.New("build unavailable")

// Do not write the overflow byte. A failed solve, short write or full quota
// must never leave an artifact eligible for publication.
func export(path string, input io.Reader, limit int64) error {
	if limit <= 0 {
		return invalid
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	complete := false
	defer func() {
		file.Close()
		if !complete {
			os.Remove(path)
		}
	}()
	n, err := io.Copy(file, io.LimitReader(input, limit))
	if err != nil || n == 0 {
		return invalid
	}
	var extra [1]byte
	if n, err := io.ReadFull(input, extra[:]); n != 0 || err != io.EOF {
		return invalid
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	complete = true
	return nil
}

func command(ctx context.Context, bin string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "/usr/bin/"+bin, args...)
	cmd.Dir = scratch
	// RootlessKit uses the guest's /sbin/ip to bring up its isolated loopback.
	cmd.Env = []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "HOME=/scratch/home", "TMPDIR=/scratch/tmp", "XDG_RUNTIME_DIR=/scratch/runtime"}
	return cmd
}

var secretID = regexp.MustCompile("^[A-Za-z_][A-Za-z0-9_]{0,127}$")

// This directory is mounted read-only, outside the local context and cache.
// BuildKit receives file references and only mounts them for the recipe's RUNs.
func buildCommand(ctx context.Context, directory string) (*exec.Cmd, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return nil, invalid
	}
	args := []string{"--addr", endpoint, "build",
		"--frontend", "dockerfile.v0", "--local", "context=/context", "--local", "dockerfile=/scratch/recipe",
		"--output", "type=oci,oci-mediatypes=true,compression=gzip,force-compression=true"}
	canary := false
	for _, entry := range entries {
		name := entry.Name()
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > 65536 || !secretID.MatchString(name) {
			return nil, invalid
		}
		if name == "NMT_CANARY" {
			canary = true
		}
		args = append(args, "--secret", "id="+name+",src="+filepath.Join(directory, name))
	}
	if !canary {
		return nil, invalid
	}
	return command(ctx, "buildctl", args...), nil
}

func solve(ctx context.Context, limit int64) error {
	for _, dir := range []string{"home", "tmp", "runtime"} {
		if err := os.Mkdir(filepath.Join(scratch, dir), 0700); err != nil {
			return err
		}
	}
	worker := command(ctx, "rootlesskit", "--net=none", "/usr/bin/buildkitd",
		"--root=/scratch/worker", "--addr="+endpoint, "--oci-worker-snapshotter=overlayfs",
		"--oci-worker-no-process-sandbox=false", "--containerd-worker=false")
	if err := worker.Start(); err != nil {
		return err
	}
	stopped := make(chan struct{})
	defer func() {
		worker.Process.Kill()
		<-stopped
	}()
	go func() {
		worker.Wait()
		close(stopped)
	}()
	for {
		if command(ctx, "buildctl", "--addr", endpoint, "debug", "workers").Run() == nil {
			break
		}
		select {
		case <-stopped:
			return invalid
		case <-ctx.Done():
			return invalid
		case <-time.After(250 * time.Millisecond):
		}
	}
	build, err := buildCommand(ctx, "/run/nmt-build")
	if err != nil {
		return err
	}
	if err := offlineBase(build, "/context/Dockerfile", "/scratch/recipe"); err != nil {
		return err
	}
	stream, err := build.StdoutPipe()
	if err != nil {
		return err
	}
	if err = build.Start(); err != nil {
		return err
	}
	const pending = "/scratch/export.partial"
	if err = export(pending, stream, limit); err != nil {
		build.Process.Kill()
		build.Wait()
		return err
	}
	defer os.Remove(pending)
	if build.Wait() != nil || ctx.Err() != nil {
		return invalid
	}
	return os.Rename(pending, "/scratch/export.oci")
}

// BuildKit resolves a named context from the read-only OCI store. The
// management recipe pins the exact manifest. Never resolve a registry tag
// from the guest or expose credentials to buildctl.
func offlineBase(build *exec.Cmd, source, destination string) error {
	recipe, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	line, rest, ok := strings.Cut(string(recipe), "\n")
	digest, pinned := strings.CutPrefix(line, "FROM nmt-base@")
	if !ok || !pinned || !imageDigest.MatchString(digest) {
		return invalid
	}
	if err := os.Mkdir(destination, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(destination, "Dockerfile"), []byte("FROM nmt-base\n"+rest), 0600); err != nil {
		return err
	}
	build.Args = append(build.Args,
		"--oci-layout", "nmtbase=/nmt/base",
		"--opt", "context:nmt-base=oci-layout://nmtbase@"+digest,
		"--export-cache", "type=local,mode=max,dest=/scratch/cache")
	return nil
}

var imageDigest = regexp.MustCompile("^sha256:[a-f0-9]{64}$")

func main() {
	if os.Geteuid() != 1000 || os.Getegid() != 1000 {
		os.Exit(1)
	}
	if len(os.Args) == 2 && os.Args[1] == "--identity" {
		if reportIdentity() != nil {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 3 {
		os.Exit(1)
	}
	deadline, err := strconv.ParseInt(os.Args[1], 10, 64)
	if err != nil {
		os.Exit(1)
	}
	limit, err := strconv.ParseInt(os.Args[2], 10, 64)
	if err != nil || limit <= 0 || limit > 8000000000 {
		os.Exit(1)
	}
	// Identity stays on the guest's private tmpfs, outside the context,
	// scratch volume, cache and exported image.
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil || os.WriteFile("/run/buildkit/identity", public, 0400) != nil {
		os.Exit(1)
	}
	ctx, cancel := context.WithDeadline(context.Background(), time.UnixMilli(deadline))
	err = solve(ctx, limit)
	if err == nil {
		err = os.WriteFile("/run/buildkit/complete", nil, 0400)
	}
	if err == nil {
		// Keep the guest alive until the trusted collector has sealed the
		// output and the manager stops this exact VM, or the hard cap fires.
		<-ctx.Done()
	}
	cancel()
	if err != nil {
		os.Exit(1)
	}
}

func reportIdentity() error {
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return err
	}
	public, err := os.ReadFile("/run/buildkit/identity")
	if err != nil || len(public) != ed25519.PublicKeySize {
		return invalid
	}
	stage := "solving"
	if _, err := os.Stat("/run/buildkit/complete"); err == nil {
		stage = "exporting"
	} else if !os.IsNotExist(err) {
		return err
	}
	_, err = fmt.Printf("%s %x %s\n", strings.TrimSpace(string(boot)), sha256.Sum256(public), stage)
	return err
}
