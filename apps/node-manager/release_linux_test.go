//go:build linux && amd64

package main

import (
	"context"
	"strings"
	"testing"
)

type buildVM struct {
	disposableVM
	published *publication
}

func (vm buildVM) inspect(ctx context.Context, cmd executionCommand) (observation, error) {
	if cmd.Action == "start" {
		return vm.disposableVM.inspect(ctx, cmd)
	}
	return observation{State: "stopped", Publication: vm.published}, nil
}

func sampleBuild() executionCommand {
	cmd := sampleCheck()
	cmd.Workload = "build"
	cmd.CPU = 1000
	cmd.HostCPU = 1250
	cmd.Memory = 2000000000
	cmd.HostMemory = 3073741824
	cmd.Storage = 2000000000
	cmd.ExpiresAt = cmd.IssuedAt + 600000
	cmd.Release = &releaseScope{
		ID:            cmd.RequestID,
		RepoID:        12,
		Commit:        strings.Repeat("a", 40),
		SourceDigest:  strings.Repeat("b", 64),
		ArchiveLimit:  1000000000,
		UnpackedLimit: 2000000000,
	}
	return cmd
}

func TestBuildDurationSurvivesFailedPublicationAndLostCleanupReply(t *testing.T) {
	root := t.TempDir()
	cmd := sampleBuild()
	vm := buildVM{disposableVM: disposableVM{active: map[string]string{}}}
	run := func(elapsed int64) (observation, error) {
		return manageAt(context.Background(), root, vm, cmd, cmd.IssuedAt+elapsed)
	}
	if _, err := run(2000); err != nil {
		t.Fatal(err)
	}
	cmd.Action = "heartbeat"
	for _, elapsed := range []int64{10001, 30000} {
		cmd.Sequence++
		proof, err := run(elapsed)
		if err != nil || proof.State != "failed" || proof.RunningMs == nil || *proof.RunningMs != 8001 || proof.RetainedVolumeID != "" {
			t.Fatal("failed build lost its original compute interval", err)
		}
	}
}

func TestLostRenewalCannotExtendBuildCharge(t *testing.T) {
	root := t.TempDir()
	cmd := sampleBuild()
	vm := disposableVM{active: map[string]string{}}
	run := func(now int64) (observation, error) {
		return manageAt(context.Background(), root, vm, cmd, now)
	}
	if _, err := run(cmd.IssuedAt + 1234); err != nil {
		t.Fatal(err)
	}
	// Management committed a renewal but it never reached the manager.
	// Its later stop and inspection must both use the local five-minute lease.
	cmd.Action = "stop"
	cmd.Sequence += 2
	cmd.LeaseIssuedAt += 30000
	cmd.LeaseExpiresAt += 30000
	for _, action := range []string{"stop", "inspect"} {
		cmd.Action = action
		proof, err := run(cmd.IssuedAt + 315000)
		if err != nil || proof.RunningMs == nil || *proof.RunningMs != 298766 {
			t.Fatal("billed an undelivered renewal", err)
		}
		cmd.Sequence++
	}
}

func TestPublishedBuildNeedsFencingAndUnchangedSource(t *testing.T) {
	root := t.TempDir()
	cmd := sampleBuild()
	image := &publication{
		Image:     "sha256:" + strings.Repeat("a", 64),
		Bytes:     800,
		Unpacked:  1500,
		Signature: strings.Repeat("A", 86),
	}
	vm := buildVM{disposableVM: disposableVM{active: map[string]string{}}, published: image}
	run := func(c executionCommand) (observation, error) {
		return manageAt(context.Background(), root, vm, c, c.IssuedAt)
	}
	if _, err := run(cmd); err != nil {
		t.Fatal(err)
	}

	cmd.Action = "heartbeat"
	cmd.Sequence++
	forged := *cmd.Release
	forged.Commit = strings.Repeat("d", 40)
	other := cmd
	other.Release = &forged
	if _, err := run(other); err == nil {
		t.Fatal("changed commit accepted")
	}

	vm.uncertain = true
	if proof, err := run(cmd); err == nil || proof.Publication != nil {
		t.Fatal("uncertain cleanup released image")
	}

	vm.uncertain = false
	proof, err := run(cmd)
	if err != nil || !proof.Cleaned || proof.Publication == nil || proof.Publication.Image != image.Image || len(vm.active) != 0 {
		t.Fatal("missing publication after verified cleanup")
	}
	cmd.Sequence++
	if replay, err := run(cmd); err != nil || !replay.Cleaned || replay.Publication == nil || *replay.Publication != *image {
		t.Fatal("lost publication after restart")
	}
}

func TestReleaseLosesAuthorityOnLocalLeaseExpiry(t *testing.T) {
	root := t.TempDir()
	cmd := sampleCheck()
	cmd.Release = &releaseScope{
		ID: "877aec51-b5bb-4189-8efa-65e26f128c41", RepoID: 12,
		Port: 3000, Slot: "a",
		Commit: strings.Repeat("a", 40), SourceDigest: strings.Repeat("b", 64),
		ArchiveLimit: 1000000000, UnpackedLimit: 2000000000, Image: "sha256:" + strings.Repeat("c", 64),
	}
	// Use a fixed instant away from the UTC grant boundary.
	cmd.IssuedAt = 1767225600000
	cmd.ExpiresAt = cmd.IssuedAt + 3600000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 180000
	vm := disposableVM{active: map[string]string{}}
	if _, err := manageAt(context.Background(), root, vm, cmd, cmd.IssuedAt); err != nil {
		t.Fatal(err)
	}
	// A renewal cannot reuse the previous digest's approval.
	cmd.Sequence++
	cmd.Action = "renew"
	cmd.LeaseIssuedAt += 30000
	cmd.LeaseExpiresAt = cmd.LeaseIssuedAt + 300000
	changedPort := *cmd.Release
	changedPort.Port = 8080
	changed := cmd
	changed.Release = &changedPort
	if _, err := manageAt(context.Background(), root, vm, changed, cmd.LeaseIssuedAt); err == nil {
		t.Fatal("port changed at renewal")
	}
	forged := *cmd.Release
	forged.Image = "sha256:" + strings.Repeat("e", 64)
	other := cmd
	other.Release = &forged
	if _, err := manageAt(context.Background(), root, vm, other, cmd.LeaseIssuedAt); err == nil {
		t.Fatal("digest changed at renewal")
	}
	if _, err := manageAt(context.Background(), root, vm, cmd, cmd.LeaseIssuedAt); err != nil {
		t.Fatal(err)
	}
	expireExecutions(context.Background(), root, vm, cmd.IssuedAt+300001)
	if len(vm.active) != 1 {
		t.Fatal("renewal did not extend the lease")
	}
	// Without positive proof of a live unit there is nothing to extend.
	disconnected, cancel := context.WithCancel(context.Background())
	cancel()
	if renewUnit(disconnected, cmd) {
		t.Fatal("unconfirmed systemd owner accepted")
	}
	expireExecutions(context.Background(), root, vm, cmd.LeaseExpiresAt)
	if len(vm.active) != 0 {
		t.Fatal("partition left a service running")
	}
}

func TestReplacementCannotOutliveUnconfirmedOverlap(t *testing.T) {
	root := t.TempDir()
	cmd := sampleCheck()
	cmd.IssuedAt = 1767225600000
	cmd.ExpiresAt = cmd.IssuedAt + 3600000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 180000
	cmd.Release = &releaseScope{
		ID: "877aec51-b5bb-4189-8efa-65e26f128c41", RepoID: 12, Slot: "a", Port: 3000,
		Commit: strings.Repeat("a", 40), SourceDigest: strings.Repeat("b", 64),
		ArchiveLimit: 1000000000, UnpackedLimit: 2000000000, Image: "sha256:" + strings.Repeat("c", 64),
	}
	vm := disposableVM{active: map[string]string{}}
	run := func(c executionCommand) error {
		_, err := manageAt(context.Background(), root, vm, c, c.LeaseIssuedAt)
		return err
	}
	if err := run(cmd); err != nil {
		t.Fatal(err)
	}
	cmd.Action = "renew"
	cmd.Sequence++
	cmd.LeaseIssuedAt += 30000
	cmd.LeaseExpiresAt = cmd.LeaseIssuedAt + 300000
	if err := run(cmd); err != nil {
		t.Fatal(err)
	}

	next := cmd
	release := *cmd.Release
	release.ID = "a77aec51-b5bb-4189-8efa-65e26f128c41"
	release.Slot = "b"
	next.Release = &release
	next.Action = "start"
	next.Generation++
	next.Sequence = 1
	next.RequestID = "b77aec51-b5bb-4189-8efa-65e26f128c41"
	next.ExecutionID = "c77aec51-b5bb-4189-8efa-65e26f128c41"
	next.VolumeID = "d77aec51-b5bb-4189-8efa-65e26f128c41"
	next.IssuedAt = next.LeaseIssuedAt
	if run(next) == nil {
		t.Fatal("accepted a five minute replacement")
	}
	next.LeaseExpiresAt = next.IssuedAt + 180000
	if err := run(next); err != nil || len(vm.active) != 2 {
		t.Fatal("missing overlap", err)
	}
	renew := next
	renew.Sequence++
	renew.Action = "renew"
	renew.LeaseIssuedAt += 30000
	renew.LeaseExpiresAt = renew.LeaseIssuedAt + 300000
	if run(renew) == nil {
		t.Fatal("extended the replacement before cleanup")
	}
	expireExecutions(context.Background(), root, vm, next.LeaseExpiresAt)
	if len(vm.active) != 1 || vm.active[cmd.ExecutionID] != cmd.VolumeID {
		t.Fatal("overlap survived local expiry or wrong guest stopped")
	}
	// A restored tombstone cannot override physical evidence to the contrary.
	vm.active[next.ExecutionID] = next.VolumeID
	cmd.Sequence++
	cmd.LeaseIssuedAt = next.LeaseExpiresAt
	cmd.LeaseExpiresAt = cmd.LeaseIssuedAt + 300000
	if run(cmd) == nil {
		t.Fatal("accepted an inconsistent cleanup journal")
	}
	delete(vm.active, next.ExecutionID)
	if err := run(cmd); err != nil {
		t.Fatal("old guest could not renew after verified cleanup", err)
	}
}

func TestRestartRequiresExactRetainedVolumeAndFreshExecution(t *testing.T) {
	root := t.TempDir()
	cmd := sampleCheck()
	cmd.IssuedAt = 1767225600000
	cmd.ExpiresAt = cmd.IssuedAt + 3600000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 180000
	cmd.Release = &releaseScope{
		ID: "877aec51-b5bb-4189-8efa-65e26f128c41", RepoID: 12, Slot: "a", Port: 3000,
		Commit: strings.Repeat("a", 40), SourceDigest: strings.Repeat("b", 64),
		ArchiveLimit: 1000000000, UnpackedLimit: 2000000000, Image: "sha256:" + strings.Repeat("c", 64),
	}
	vm := disposableVM{active: map[string]string{}}
	now := cmd.IssuedAt
	run := func(c executionCommand) (observation, error) {
		return manageAt(context.Background(), root, vm, c, now)
	}
	if _, err := run(cmd); err != nil {
		t.Fatal(err)
	}
	now += 10000
	cmd.Sequence++
	cmd.Action = "heartbeat"
	if report, err := run(cmd); err != nil || report.RunningMs == nil || *report.RunningMs != 10000 {
		t.Fatal("idle guest did not report cumulative running time", err)
	}
	stop := cmd
	stop.Action = "stop"
	stop.Sequence++
	next := cmd
	next.Action = "start"
	next.Sequence = 1
	next.ExecutionID = "c77aec51-b5bb-4189-8efa-65e26f128c41"
	next.RequestID = "b77aec51-b5bb-4189-8efa-65e26f128c41"
	next.Generation++
	next.Memory = 1000000000
	next.HostMemory = 2073741824
	next.CPU = 1000
	next.HostCPU = 1250
	if _, err := run(next); err == nil {
		t.Fatal("accepted second writer")
	}
	now += 32000
	for i := 0; i < 2; i++ {
		proof, err := run(stop)
		if err != nil || !proof.Cleaned || proof.RetainedVolumeID != cmd.VolumeID {
			t.Fatal("missing retained volume proof", err)
		}
		if proof.RunningMs == nil || *proof.RunningMs != 42000 {
			t.Fatal("repeated stop changed elapsed time")
		}
		now += 1000
	}
	next.IssuedAt = now
	next.LeaseIssuedAt = now
	next.LeaseExpiresAt = now + 180000
	if _, err := run(next); err != nil {
		t.Fatal(err)
	}
	if _, err := run(stop); err == nil || vm.active[next.ExecutionID] != cmd.VolumeID {
		t.Fatal("stale stop disturbed the new guest")
	}
	now += 7000
	next.Sequence++
	next.Action = "stop"
	proof, err := run(next)
	if err != nil || proof.RunningMs == nil || *proof.RunningMs != 7000 {
		t.Fatal("resized guest inherited idle or earlier time", err)
	}
}
