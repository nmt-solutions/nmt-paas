//go:build linux && amd64

// The entire diagnostic guest payload. Build statically for the read-only root.
// No network, delegated management key, customer program or log transport.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func read(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func limit(resource int, want uint64) bool {
	var actual syscall.Rlimit
	return syscall.Getrlimit(resource, &actual) == nil && actual.Cur == want && actual.Max == want
}

func number(value string) uint64 {
	n, err := strconv.ParseUint(value, 10, 53)
	if err != nil || n == 0 {
		os.Exit(1)
	}
	return n
}

func restrictedGuest() bool {
	status := read("/proc/self/status")
	// Kata can report a nonzero guest swap allowance even with no swap
	// device. Require an empty kernel swap table as well as the host cap.
	swaps := strings.Fields(read("/proc/swaps"))
	return os.Getuid() == 1000 && os.Getgid() == 1000 &&
		strings.Join(swaps, " ") == "Filename Type Size Used Priority" &&
		strings.Contains(status, "NoNewPrivs:\t1\n") && strings.Contains(status, "CapEff:\t0000000000000000\n")
}

func canaryLimits() bool {
	return restrictedGuest() &&
		read("/sys/fs/cgroup/cpu.max") == "50000 100000" &&
		read("/sys/fs/cgroup/memory.max") == "256000000" &&
		read("/sys/fs/cgroup/pids.max") == "128" &&
		limit(syscall.RLIMIT_NOFILE, 1024)
}

func guestLimits() bool {
	return restrictedGuest() &&
		read("/sys/fs/cgroup/cpu.max") == os.Args[3]+" 100000" &&
		read("/sys/fs/cgroup/memory.max") == os.Args[4] &&
		read("/sys/fs/cgroup/pids.max") == os.Args[5] &&
		limit(syscall.RLIMIT_NOFILE, number(os.Args[6])) && limit(syscall.RLIMIT_FSIZE, number(os.Args[7]))
}

func checkStorage(data *os.File) bool {
	size := int64(number(os.Args[7]))
	info, err := data.Stat()
	if err != nil || info.Size() != size {
		return false
	}
	if _, err = data.WriteAt([]byte{1}, size-1); err != nil {
		return false
	}
	signal.Ignore(syscall.SIGXFSZ)
	_, err = data.WriteAt([]byte{1}, size)
	return errors.Is(err, syscall.EFBIG) && data.Sync() == nil
}

func main() {
	// The operator's boot canary has no writable volume, workload identity,
	// signing key or customer input. The supervisor observes it from the host.
	if len(os.Args) == 2 && os.Args[1] == "--verify-canary" {
		if !canaryLimits() {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--canary" && os.Getpid() == 1 {
		for canaryLimits() {
			time.Sleep(5 * time.Second)
		}
		os.Exit(1)
	}
	if len(os.Args) != 9 || os.Getpid() != 1 || !guestLimits() {
		os.Exit(1)
	}
	deadline := time.UnixMilli(int64(number(os.Args[8])))
	timer := time.AfterFunc(time.Until(deadline), func() { os.Exit(0) })
	defer timer.Stop()
	boot := read("/proc/sys/kernel/random/boot_id")
	data, err := os.OpenFile("/volume/"+os.Args[2], os.O_RDWR|syscall.O_NOFOLLOW, 0)
	if err != nil || !checkStorage(data) {
		os.Exit(1)
	}
	defer data.Close()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		os.Exit(1)
	}
	// Only the public key and scoped proof leave this process. Losing the
	// private key or replacing the guest cannot renew the same identity.
	for time.Now().Before(deadline) && guestLimits() {
		message := strings.Join([]string{"nmt-check-v1", os.Args[1], os.Args[2], boot, strconv.FormatInt(time.Now().UnixMilli(), 10)}, " ")
		signature := ed25519.Sign(key, []byte(message))
		proof := message + " " + hex.EncodeToString(pub) + " " + hex.EncodeToString(signature) + "\n"
		if _, err = data.WriteAt([]byte(proof), 0); err != nil || data.Sync() != nil {
			os.Exit(1)
		}
		time.Sleep(500 * time.Millisecond)
	}
}
