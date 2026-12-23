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
		Port:   3000,
		Commit: strings.Repeat("a", 40), SourceDigest: strings.Repeat("b", 64),
		ArchiveLimit: 1000000000, UnpackedLimit: 2000000000, Image: "sha256:" + strings.Repeat("c", 64),
	}
	// Use a fixed instant away from the UTC grant boundary.
	cmd.IssuedAt = 1767225600000
	cmd.ExpiresAt = cmd.IssuedAt + 3600000
	cmd.LeaseIssuedAt = cmd.IssuedAt
	cmd.LeaseExpiresAt = cmd.IssuedAt + 300000
	vm := disposableVM{active: map[string]string{}}
	if _, err := manageAt(context.Background(), root, vm, cmd, cmd.IssuedAt); err != nil {
		t.Fatal(err)
	}
	// A renewal cannot reuse the previous digest's approval.
	cmd.Sequence++
	cmd.Action = "renew"
	cmd.LeaseIssuedAt += 30000
	cmd.LeaseExpiresAt += 30000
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
