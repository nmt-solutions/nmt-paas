//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

var machineID = regexp.MustCompile("^[0-9a-f]{32}$")

func installedPreflight() gin.HandlerFunc {
	return preflightHandler(func() (preflightIdentity, error) {
		return readPreflightIdentity("/")
	}, collectPreflight)
}

func collectPreflight(ctx context.Context, node preflightIdentity) preflightEvidence {
	evidence := hostInventory("/")
	evidence.KVM = usableKVM()
	evidence.Stack = contents(stackFile)
	digest, err := bundleDigest(ctx, "/")
	if err == nil {
		evidence.BundleDigest = digest
		evidence.Runtime = activeContainerd(ctx) && activeKata("/")
	} else {
		// An absent bundle is an authenticated failure, never an approved hash.
		evidence.BundleDigest = strings.Repeat("0", 64)
	}
	measureStorage("/var/lib/nmt/capacity", &evidence)
	evidence.Network = networkHealthy(ctx, node.NetworkPeer)
	return evidence
}

// Only local provisioning supplies the identity, peer and key. The signed
// request contains no network address, credential or filesystem selection.
func readPreflightIdentity(root string) (preflightIdentity, error) {
	var config struct {
		NodeID      string `json:"nodeId"`
		OwnerID     string `json:"ownerId"`
		NetworkPeer string `json:"networkPeer"`
	}
	unavailable := errors.New("node identity unavailable")
	settings, err := os.ReadFile(filepath.Join(root, "etc/nmt/preflight.json"))
	if errors.Is(err, os.ErrNotExist) {
		return preparedIdentity(root)
	}
	if err != nil || !strictJSON(bytes.NewReader(settings), &config) {
		return preflightIdentity{}, unavailable
	}
	return localIdentity(root, config.NodeID, config.OwnerID, config.NetworkPeer)
}

func localIdentity(root, nodeID, ownerID, peer string) (preflightIdentity, error) {
	unavailable := errors.New("node identity unavailable")
	raw, err := os.ReadFile(filepath.Join(root, "etc/machine-id"))
	machine := strings.TrimSpace(string(raw))
	if err != nil || !machineID.MatchString(machine) || machine == strings.Repeat("0", 32) {
		return preflightIdentity{}, unavailable
	}
	// Each native manager receives its own signing credential at runtime.
	// The shared setup process must never distribute this secret.
	seed, err := base64.StdEncoding.Strict().DecodeString(os.Getenv("NODE_RECEIPT_SIGNING_KEY"))
	if err != nil || len(seed) != ed25519.SeedSize {
		return preflightIdentity{}, unavailable
	}
	return preflightIdentity{
		NodeID:      nodeID,
		OwnerID:     ownerID,
		HostID:      fmt.Sprintf("%x", sha256.Sum256([]byte(machine))),
		NetworkPeer: peer,
		Key:         ed25519.NewKeyFromSeed(seed),
	}, nil
}

func privateNetworkPeer(peer string, local []net.Addr) (netip.AddrPort, bool) {
	target, err := netip.ParseAddrPort(peer)
	if err != nil || !target.Addr().IsPrivate() || target.Port() != 443 || target.Addr().Zone() != "" || len(local) == 0 {
		return netip.AddrPort{}, false
	}
	// A successful connection back to this host says nothing about the
	// private network, even if the listener uses a private address.
	for _, address := range local {
		network, ok := address.(*net.IPNet)
		if !ok || network.IP.Equal(net.IP(target.Addr().AsSlice())) {
			return netip.AddrPort{}, false
		}
	}
	return target, true
}

const privatePeerDir = "/etc/nmt/private-peer"

func peerTLS(target netip.AddrPort, dir string) (*tls.Config, error) {
	ip := target.Addr().String()
	config := &tls.Config{MinVersion: tls.VersionTLS13, ServerName: ip}
	if _, err := os.Lstat(dir); errors.Is(err, os.ErrNotExist) {
		// Existing peers with a certificate issued by a system CA.
		return config, nil
	} else if err != nil {
		return nil, err
	}

	// A provisioned peer must never fall back to a system root or trust
	// this certificate for any other connection made by the manager.
	if contents(filepath.Join(dir, "peer")) != ip {
		return nil, errors.New("private peer address mismatch")
	}
	data, err := os.ReadFile(filepath.Join(dir, "peer.crt"))
	if err != nil {
		return nil, err
	}
	block, rest := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" || len(bytes.TrimSpace(rest)) != 0 {
		return nil, errors.New("expected a single private peer certificate")
	}
	leaf, err := x509.ParseCertificate(block.Bytes)
	if err != nil || leaf.IsCA || leaf.VerifyHostname(ip) != nil {
		return nil, errors.New("invalid private peer certificate")
	}
	config.RootCAs = x509.NewCertPool()
	config.RootCAs.AddCert(leaf)
	return config, nil
}

func networkHealthy(ctx context.Context, peer string) bool {
	local, err := net.InterfaceAddrs()
	if err != nil {
		return false
	}
	target, ok := privateNetworkPeer(peer, local)
	if !ok {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	config, err := peerTLS(target, privatePeerDir)
	if err != nil {
		return false
	}
	dialer := tls.Dialer{Config: config}
	conn, err := dialer.DialContext(ctx, "tcp", target.String())
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// Unlink before writing so even an interrupted probe leaves no named data.
func verifyStorageIO(dir string) bool {
	file, err := os.CreateTemp(dir, ".nmt-check-")
	if err != nil {
		return false
	}
	if os.Remove(file.Name()) != nil {
		file.Close()
		return false
	}
	defer file.Close()
	block := make([]byte, 4096)
	rand.Read(block)
	if _, err = file.Write(block); err != nil || file.Sync() != nil {
		return false
	}
	readback := make([]byte, len(block))
	_, err = file.ReadAt(readback, 0)
	return err == nil && bytes.Equal(block, readback)
}

func measureStorage(dir string, evidence *preflightEvidence) {
	// An unmounted capacity volume must never fall back to the OS disk.
	var mount, parent syscall.Stat_t
	var fs syscall.Statfs_t
	if syscall.Lstat(dir, &mount) != nil || mount.Mode&syscall.S_IFMT != syscall.S_IFDIR ||
		syscall.Stat(filepath.Dir(dir), &parent) != nil || mount.Dev == parent.Dev ||
		syscall.Statfs(dir, &fs) != nil || fs.Bsize <= 0 {
		return
	}
	const ext4 = 0xef53
	const xfs = 0x58465342
	if (fs.Type != ext4 && fs.Type != xfs) || !verifyStorageIO(dir) {
		return
	}
	evidence.DiskBytes = fs.Blocks * uint64(fs.Bsize)
	evidence.DiskAvailableBytes = fs.Bavail * uint64(fs.Bsize)
	evidence.Storage = true
}
