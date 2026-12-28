//go:build linux && amd64

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"time"
)

const approvedUbuntu = "26.04.1"
const approvedKernel = "7.0.0-48-generic"

func approvedBaseline(host preflightEvidence) bool {
	return host.Ubuntu == approvedUbuntu && host.Kernel == approvedKernel
}

func missingBundleFiles(root string) []string {
	var missing []string
	for _, path := range bundlePaths() {
		info, err := os.Stat(filepath.Join(root, path))
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			missing = append(missing, path)
		}
	}
	return missing
}

// Check the provisioned link without loading enrollment or signing credentials.
func checkHost(out io.Writer) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	host := hostInventory("/")
	ok := true
	require := func(ready bool, label string) {
		if !ready {
			fmt.Fprintln(out, "BLOCKED", label)
			ok = false
		}
	}
	fmt.Fprintf(out, "Ubuntu %s, kernel %s, %d physical millicores\n", host.Ubuntu, host.Kernel, host.CPUMillicores)
	require(approvedBaseline(host), "Reviewed Ubuntu "+approvedUbuntu+" and kernel "+approvedKernel)
	require(host.CgroupV2, "Unified cgroups and unrestricted manager slice")
	require(host.CPUMillicores > 0 && host.MemoryAvailableBytes > 0, "Physical CPU and available memory")
	require(usableKVM(), "KVM and guest network device access for this service account")
	measureStorage("/var/lib/nmt/capacity", &host)
	require(host.Storage && host.DiskAvailableBytes > 0, "Dedicated writable ext4 or XFS capacity mount")
	if _, err := os.Lstat(privatePeerDir); !os.IsNotExist(err) {
		address := contents(filepath.Join(privatePeerDir, "peer"))
		if networkHealthy(ctx, net.JoinHostPort(address, "443")) {
			fmt.Fprintln(out, "Verified private peer over TLS 1.3")
		} else {
			require(false, "Private peer TLS handshake")
		}
	}
	for _, path := range missingBundleFiles("/") {
		require(false, "Missing or unreadable "+path)
	}
	require(activeContainerd(ctx), "Running containerd with the installed binary")
	require(activeKata("/"), "Running nmt-preflight Kata VM")
	for _, path := range []string{"/run/nmt/provisioner.sock", "/run/nmt/release-broker.sock"} {
		info, err := os.Lstat(path)
		require(err == nil && info.Mode()&os.ModeSocket != 0, "Local socket "+path)
	}
	if ok {
		fmt.Fprintln(out, "Local prerequisites found. Signed enrollment and execution checks still apply.")
	}
	return ok
}
