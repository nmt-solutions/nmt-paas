//go:build linux && amd64

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBuildSessionLeaseFollowsOnlyTheSameRenewal(t *testing.T) {
	cmd := sampleBuild()
	cmd.IssuedAt -= 60000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
	cmd.ExpiresAt = cmd.IssuedAt + 600000
	lease := startBuildLease(cmd)
	defer lease.close()
	renew := cmd
	renew.Action = "renew"
	renew.Sequence++
	renew.OperationID = "a77aec51-b5bb-4189-8efa-65e26f128c41"
	renew.LeaseIssuedAt = time.Now().UnixMilli()
	renew.LeaseExpiresAt = renew.LeaseIssuedAt + 300000
	if !renew.valid(renew.LeaseIssuedAt) {
		t.Fatal("invalid fixture")
	}
	wrong := renew
	wrong.ExecutionID = "b77aec51-b5bb-4189-8efa-65e26f128c41"
	if lease.renew(wrong) {
		t.Fatal("accepted another execution")
	}
	heartbeat := renew
	heartbeat.Action = "heartbeat"
	if lease.renew(heartbeat) {
		t.Fatal("heartbeat extended the session")
	}
	if !lease.renew(renew) || !lease.renew(renew) || lease.current.deadline() != renew.deadline() {
		t.Fatal("valid renewal or exact retry failed")
	}
	stale := renew
	stale.Sequence--
	if lease.renew(stale) {
		t.Fatal("accepted stale renewal")
	}
	if limit, ok := lease.life.Deadline(); !ok || limit.UnixMilli() != cmd.ExpiresAt {
		t.Fatal("lost hard build deadline")
	}
	lease.close()
	if lease.renew(renew) || lease.life.Err() == nil {
		t.Fatal("session revived after close")
	}
}

func TestBuildSessionLeaseExpiresWithoutRenewal(t *testing.T) {
	cmd := sampleBuild()
	cmd.IssuedAt -= 299950
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
	cmd.ExpiresAt = cmd.IssuedAt + 600000
	lease := startBuildLease(cmd)
	defer lease.close()
	select {
	case <-lease.life.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("ssh survived the initial lease")
	}
	renew := cmd
	renew.Action = "renew"
	renew.Sequence++
	renew.LeaseIssuedAt = time.Now().UnixMilli()
	renew.LeaseExpiresAt = renew.LeaseIssuedAt + 300000
	if lease.renew(renew) {
		t.Fatal("late renewal reopened expired session")
	}
}

func TestBuildNeedsAnIndependentlyPinnedBuilder(t *testing.T) {
	cmd := sampleBuild()
	review := executionApproval{
		Bundle:      cmd.BundleDigest,
		Broker:      strings.Repeat("a", 64),
		Provisioner: strings.Repeat("b", 64),
		Profiles:    []executionLimits{cmd.executionLimits},
		Passed:      []string{"P02", "P03", "P04", "P05", "P06", "P07", "P13", "P14", "P15"},
	}
	if review.permits(cmd) {
		t.Fatal("build admitted without builder pin")
	}
	review.BuilderRoot = strings.Repeat("c", 64)
	if !review.permits(cmd) {
		t.Fatal("approved build not recognized")
	}
	review.Provisioner = review.Broker
	if review.permits(cmd) {
		t.Fatal("manager cannot approve its own mount")
	}
}

func TestExpiredBuildCannotTransferSource(t *testing.T) {
	base := t.TempDir()
	cmd := sampleBuild()
	cmd.IssuedAt = time.Now().Add(-6 * time.Minute).UnixMilli()
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
	cmd.ExpiresAt = cmd.IssuedAt + 600000
	dir := filepath.Join(base, cmd.ExecutionID)
	raw, _ := json.Marshal(cmd)
	if !cmd.valid(cmd.IssuedAt) || os.Mkdir(dir, 0700) != nil || os.WriteFile(dir+"/owner", []byte(cmd.VolumeID), 0600) != nil ||
		os.WriteFile(dir+".scope", raw, 0600) != nil || persistLease(slotPath(base, cmd), cmd) != nil ||
		os.WriteFile(dir+".handoff", []byte(cmd.OperationID), 0600) != nil {
		t.Fatal("set up expired journal")
	}
	approved := func(executionCommand) bool { return true }
	for _, action := range []string{"prepare", "observe"} {
		if buildAuthorized(base, brokerRequest{action, cmd}, approved) {
			t.Fatal("accepted expired lease", action)
		}
	}
	if !buildAuthorized(base, brokerRequest{"detach", cmd}, approved) {
		t.Fatal("expired lease prevents cleanup")
	}
}

func TestProvisionerRequiresBrokerHandoffAndOwner(t *testing.T) {
	base := t.TempDir()
	cmd := sampleBuild()
	req := brokerRequest{"prepare", cmd}
	yes := func(executionCommand) bool { return true }
	dir := filepath.Join(base, cmd.ExecutionID)
	raw, _ := json.Marshal(cmd)
	if os.Mkdir(dir, 0700) != nil || os.WriteFile(dir+"/owner", []byte(cmd.VolumeID), 0600) != nil ||
		os.WriteFile(dir+".scope", raw, 0600) != nil || persistLease(slotPath(base, cmd), cmd) != nil {
		t.Fatal("set up journal")
	}
	if buildAuthorized(base, req, yes) {
		t.Fatal("bypassed the broker")
	}
	if os.WriteFile(dir+".handoff", []byte(cmd.OperationID), 0600) != nil || !buildAuthorized(base, req, yes) {
		t.Fatal("missing legitimate handoff")
	}
	if buildAuthorized(base, req, func(executionCommand) bool { return false }) {
		t.Fatal("bypassed review")
	}
	req.Scope.LeaseExpiresAt--
	if buildAuthorized(base, req, yes) {
		t.Fatal("lease substitution")
	}
	req.Scope = cmd
	req.Action = "detach"
	if !buildAuthorized(base, req, func(executionCommand) bool { return false }) {
		t.Fatal("revocation prevents cleanup")
	}
	if os.WriteFile(dir+"/owner", []byte(cmd.NodeID), 0600) != nil || buildAuthorized(base, req, yes) {
		t.Fatal("wrong owner")
	}
	req.Scope = sampleCheck()
	req.Action = "absent"
	if buildAuthorized(base, req, yes) {
		t.Fatal("claimed an unsupported workload")
	}
}

func TestBridgeInputsAndTruncatedFrames(t *testing.T) {
	for _, name := range []string{"context/./file", "context/../escape", "secrets/a/b", "secrets/9key", "/abs", "context//f", "other/file", "context/"} {
		if safeBuildInput(name, 1, false) {
			t.Fatal(name)
		}
	}
	if !safeBuildInput("context/a/b.js", 0, true) || !safeBuildInput("secrets/NMT_CANARY", 12, false) || safeBuildInput("secrets/key", 1, true) || safeBuildInput("secrets/key", 65537, false) {
		t.Fatal("unexpected file permission")
	}
	var stream bytes.Buffer
	if writeBridgeFrame(&stream, map[string]bool{"done": true}) != nil {
		t.Fatal("frame")
	}
	var result struct {
		Done bool `json:"done"`
	}
	if readBridgeFrame(bytes.NewReader(stream.Bytes()[:stream.Len()-1]), &result) == nil || readBridgeFrame(&stream, &result) != nil || !result.Done {
		t.Fatal("invalid frame accepted or valid frame lost")
	}
	if readBridgeFrame(bytes.NewReader([]byte{0, 1, 0, 0}), &result) == nil {
		t.Fatal("oversized frame")
	}
}

func TestBuildCollectorRejectsLinksAndOutOfBudgetCache(t *testing.T) {
	root := t.TempDir()
	cache := root + "/cache"
	if os.Mkdir(cache, 0700) != nil || os.WriteFile(root+"/export.oci", []byte("archive"), 0600) != nil || os.WriteFile(cache+"/index.json", []byte("cache"), 0600) != nil {
		t.Fatal("setup")
	}
	cmd := sampleBuild()
	var out bytes.Buffer
	if sendBuildFiles(&out, root, cmd.Release) != nil || !strings.Contains(out.String(), "cache/index.json") {
		t.Fatal("missing cache")
	}
	cmd.Release.UnpackedLimit = 4
	if sendBuildFiles(&out, root, cmd.Release) == nil {
		t.Fatal("cache limit")
	}
	cmd.Release.UnpackedLimit = 64
	if os.Symlink("/etc/passwd", cache+"/other") != nil || sendBuildFiles(&out, root, cmd.Release) == nil {
		t.Fatal("link")
	}
}

func TestBuildDiskBudgetAndRecovery(t *testing.T) {
	cmd := sampleBuild()
	cmd.Filesystem = 1 << 30
	if cmd.scratchBytes()+buildDiskSize(cmd) > cmd.Storage+cmd.Filesystem || buildDiskSize(cmd) < cmd.Storage {
		t.Fatal("overcommitted capacity")
	}
	dir := t.TempDir()
	if os.Symlink("/dev/null", dir+"/scratch") != nil || removeBuildDisk(context.Background(), dir) == nil {
		t.Fatal("unexpected backing file removed")
	}
	if _, err := os.Lstat(dir + "/scratch"); err != nil {
		t.Fatal(err)
	}
}
