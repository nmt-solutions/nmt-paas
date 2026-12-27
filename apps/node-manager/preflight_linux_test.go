//go:build linux && amd64

package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPreflightRouteRejectsControlParameters(t *testing.T) {
	router := nodeManager(config{verificationKey: testKey()}, nil)
	req := httptest.NewRequest("POST", "/api/v1/node/preflight", strings.NewReader(`{"command":"run"}`))
	authorize(router, req)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	if response.Code != 403 {
		t.Fatalf("got %d, want 403", response.Code)
	}
}

func TestHostInventory(t *testing.T) {
	root := t.TempDir()
	write := func(path string, data string) {
		file := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("etc/os-release", "ID=ubuntu\nVERSION=\"26.04.1 LTS (Resolute Raccoon)\"\n")
	write("proc/sys/kernel/osrelease", "7.0.0-43-generic\n")
	write("proc/cpuinfo", "processor : 0\nphysical id : 0\ncore id : 0\nflags : vmx\n\nprocessor : 1\nphysical id : 0\ncore id : 0\nflags : vmx\n\nprocessor : 2\nphysical id : 0\ncore id : 1\nflags : vmx\n")
	write("proc/meminfo", "MemTotal: 16000000 kB\nMemAvailable: 8000000 kB\nSwapTotal: 32000000 kB\n")
	write("sys/fs/cgroup/cgroup.controllers", "cpu memory pids io")
	write("proc/self/cgroup", "0::/system.slice/nmt.service")
	for _, dir := range []string{"system.slice", "system.slice/nmt.service"} {
		write("sys/fs/cgroup/"+dir+"/cpu.max", "max 100000")
		write("sys/fs/cgroup/"+dir+"/memory.max", "max")
	}
	node := hostInventory(root)
	if node.Ubuntu != "26.04.1" || node.Kernel != "7.0.0-43-generic" || !node.CgroupV2 ||
		node.CPUMillicores != 2000 || node.MemoryBytes != 16384000000 || node.MemoryAvailableBytes != 8192000000 {
		t.Fatalf("incorrect inventory: %+v", node)
	}
	write("sys/fs/cgroup/system.slice/cpu.max", "50000 100000")
	if hostInventory(root).CgroupV2 {
		t.Fatal("ignored ancestor quota")
	}
	write("proc/cpuinfo", "processor : 0\nphysical id : 0\ncore id : 0\nflags : nosvm\n")
	if hostInventory(root).CPUMillicores != 0 {
		t.Fatal("missing virtualization support")
	}
}

func TestRuntimeEvidenceRequiresLiveKVMAndExactArtifacts(t *testing.T) {
	root := t.TempDir()
	write := func(path string, data string) {
		file := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{
		"/etc/nmt/runtime-versions", "/etc/containerd/config.toml", "/etc/kata-containers/configuration.toml",
		"/usr/local/bin/containerd", "/opt/nmt/bundle/containerd-shim-kata-v2", "/opt/kata/bin/qemu-system-x86_64",
		"/opt/kata/share/kata-containers/vmlinux.container", "/opt/nmt/bundle/kata-containers.img",
		"/opt/nmt/bundle/buildkitd", "/opt/nmt/bundle/node", "/opt/nmt/bundle/postgres",
	} {
		write(path, "test")
	}
	write("/run/nmt/preflight-shim.pid", "20")
	write("/run/nmt/preflight-qemu.pid", "21")
	write("/proc/21/status", "PPid:\t20\nState:\tS (sleeping)\n")
	write("/proc/20/cmdline", "shim\x00-id\x00nmt-preflight\x00")
	write("/proc/21/fd/keep", "")
	link := func(path, target string) {
		if err := os.Symlink(target, filepath.Join(root, path)); err != nil {
			t.Fatal(err)
		}
	}
	link("/proc/20/exe", filepath.Join(root, "opt/nmt/bundle/containerd-shim-kata-v2"))
	link("/proc/21/exe", filepath.Join(root, "opt/kata/bin/qemu-system-x86_64"))
	if activeKata(root) {
		t.Fatal("accepted QEMU without KVM")
	}
	link("/proc/21/fd/8", "anon_inode:kvm-vm")
	if activeKata(root) {
		t.Fatal("accepted unverified guest files")
	}
	write("/proc/21/cmdline", "qemu\x00-kernel\x00/opt/kata/share/kata-containers/vmlinux.container\x00")
	link("/proc/21/fd/9", filepath.Join(root, "opt/nmt/bundle/kata-containers.img"))
	if !activeKata(root) {
		t.Fatal("rejected the approved canary")
	}
	const resolved = "/opt/kata/share/kata-containers/vmlinux-6.18.56-208"
	write("/proc/21/cmdline", "qemu\x00-kernel\x00"+resolved+"\x00")
	write(resolved, "test")
	if activeKata(root) {
		t.Fatal("accepted a different kernel with identical bytes")
	}
	if err := os.Remove(filepath.Join(root, guestKernel)); err != nil {
		t.Fatal(err)
	}
	link(guestKernel, filepath.Base(resolved))
	if !activeKata(root) {
		t.Fatal("rejected Kata's resolved kernel symlink")
	}
	write("/proc/21/cmdline", "qemu\x00-kernel\x00"+resolved+"\x00-kernel\x00/other\x00")
	if activeKata(root) {
		t.Fatal("accepted ambiguous kernel arguments")
	}
	write("/proc/21/cmdline", "qemu\x00-kernel\x00/other\x00")
	if activeKata(root) {
		t.Fatal("accepted another guest kernel")
	}
	write("/proc/21/cmdline", "qemu\x00-kernel\x00/opt/kata/share/kata-containers/vmlinux.container\x00")
	write("/proc/21/status", "PPid:\t19\nState:\tS (sleeping)\n")
	if activeKata(root) {
		t.Fatal("accepted unrelated processes")
	}
	first, err := bundleDigest(context.Background(), root)
	if err != nil || len(first) != 64 {
		t.Fatal("missing bundle")
	}
	write("/opt/nmt/bundle/kata-containers.img", "different")
	second, err := bundleDigest(context.Background(), root)
	if err != nil || first == second {
		t.Fatal("did not measure the guest image")
	}
}

func TestPrivateNetworkPeer(t *testing.T) {
	local := []net.Addr{
		&net.IPNet{IP: net.ParseIP("10.0.0.4"), Mask: net.CIDRMask(24, 32)},
		&net.IPNet{IP: net.ParseIP("fd00::4"), Mask: net.CIDRMask(64, 128)},
	}
	for _, peer := range []string{"10.0.0.4:443", "[fd00::4]:443", "127.0.0.1:443", "192.0.2.1:443", "10.0.0.5:80"} {
		if _, ok := privateNetworkPeer(peer, local); ok {
			t.Fatalf("accepted invalid network peer %s", peer)
		}
	}
	for _, peer := range []string{"10.0.0.5:443", "[fd00::5]:443"} {
		if _, ok := privateNetworkPeer(peer, local); !ok {
			t.Fatalf("rejected separate private network peer %s", peer)
		}
	}
}

func TestPrivatePeerTrust(t *testing.T) {
	target := netip.MustParseAddrPort("10.42.0.2:443")
	dir := filepath.Join(t.TempDir(), "private-peer")
	system, err := peerTLS(target, dir)
	if err != nil || system.RootCAs != nil || system.MinVersion != tls.VersionTLS13 {
		t.Fatal("unconfigured peer must still require TLS 1.3 and system trust")
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(name string, data []byte) {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("peer", []byte("10.42.0.2\n"))
	reject := func() {
		t.Helper()
		if _, err := peerTLS(target, dir); err == nil {
			t.Fatal("did not fail closed on incorrect peer configuration")
		}
	}
	reject()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	certificate := func(ip string, ca bool) []byte {
		template := &x509.Certificate{
			SerialNumber: big.NewInt(1),
			NotBefore:    time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
			BasicConstraintsValid: true, IsCA: ca,
			IPAddresses: []net.IP{net.ParseIP(ip)},
		}
		der, err := x509.CreateCertificate(rand.Reader, template, template, pub, key)
		if err != nil {
			t.Fatal(err)
		}
		write("peer.crt", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
		return der
	}
	certificate("10.42.0.3", false)
	reject()
	certificate("10.42.0.2", true)
	reject()
	der := certificate("10.42.0.2", false)
	config, err := peerTLS(target, dir)
	if err != nil || config.RootCAs == nil || config.ServerName != "10.42.0.2" || config.MinVersion != tls.VersionTLS13 || config.InsecureSkipVerify {
		t.Fatal("failed to constrain private peer trust")
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: config.RootCAs, DNSName: config.ServerName}); err != nil {
		t.Fatal(err)
	}
	write("peer", []byte("10.42.0.3"))
	reject()
}

func TestInstalledNodePreflight(t *testing.T) {
	// Fixture root contains no devices or runtime. Never read the test machine.
	root := t.TempDir()
	write := func(path string, data []byte) {
		file := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	machine := strings.Repeat("a", 32)
	write("/etc/machine-id", []byte(machine+"\n"))
	write("/etc/nmt/preflight.json", []byte(`{"nodeId":"977aec51-b5bb-4189-8efa-65e26f128c41","ownerId":"user_owner","networkPeer":"127.0.0.1:443"}`))
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"", "invalid", base64.StdEncoding.EncodeToString(key)} {
		t.Setenv("NODE_RECEIPT_SIGNING_KEY", invalid)
		if _, err := readPreflightIdentity(root); err == nil {
			t.Fatal("accepted missing or malformed receipt credentials")
		}
	}
	t.Setenv("NODE_RECEIPT_SIGNING_KEY", base64.StdEncoding.EncodeToString(key.Seed()))
	node, err := readPreflightIdentity(root)
	if err != nil || node.HostID != fmt.Sprintf("%x", sha256.Sum256([]byte(machine))) || !node.Key.Public().(ed25519.PublicKey).Equal(pub) {
		t.Fatal("unexpected node binding")
	}
	if networkHealthy(context.Background(), node.NetworkPeer) {
		t.Fatal("loopback cannot establish a private network path")
	}
	write("/var/lib/nmt/capacity/keep", []byte("unrelated"))
	storage := filepath.Join(root, "var/lib/nmt/capacity")
	if !verifyStorageIO(storage) {
		t.Fatal("storage check failed")
	}
	entries, err := os.ReadDir(storage)
	if err != nil || len(entries) != 1 || entries[0].Name() != "keep" {
		t.Fatal("storage probe did not clean up its own file")
	}
	if verifyStorageIO(filepath.Join(storage, "absent")) {
		t.Fatal("missing mount was created")
	}
}
