//go:build linux && amd64

package main

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"testing"
)

func TestBrokerRequiresLiveJournalAndPinnedProvisioner(t *testing.T) {
	cmd := sampleBuild()
	base := t.TempDir()
	manager := releaseBroker{filepath.Join(base, "manager.sock"), binaryPin("/proc/self/exe")}
	primitive := releaseBroker{filepath.Join(base, "provisioner.sock"), manager.digest}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: manager.socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	peer, err := net.Listen("unix", primitive.socket)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	ctx := context.Background()
	exchange := func(action string) error {
		go func() {
			conn, err := listener.AcceptUnix()
			if err == nil {
				brokerExchange(conn, manager, primitive, base, func(executionCommand) bool { return true })
			}
		}()
		_, err := manager.call(ctx, action, cmd)
		return err
	}
	if exchange("prepare") == nil {
		t.Fatal("prepared without a lease")
	}
	if err := persistLease(slotPath(base, cmd), cmd); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(cmd)
	if err := os.WriteFile(filepath.Join(base, cmd.ExecutionID+".scope"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	go func() {
		conn, err := peer.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		var request brokerRequest
		if json.NewDecoder(conn).Decode(&request) != nil || request.Action != "prepare" {
			return
		}
		json.NewEncoder(conn).Encode(brokerReply{Action: request.Action, Scope: request.Scope,
			State: "prepared", Quota: cmd.Storage, Network: "offline", Rootless: true, ProcessSandbox: true,
			BuildKit: "0.34.2", SourceDigest: cmd.Release.SourceDigest, Lease: cmd.deadline()})
	}()
	if exchange("prepare") != nil {
		t.Fatal("reviewed build not prepared")
	}
	if _, err := os.Stat(filepath.Join(base, cmd.ExecutionID+".handoff")); err != nil {
		t.Fatal("missing durable handoff")
	}
	if exchange("prepare") == nil {
		t.Fatal("replayed handoff")
	}
	if err := os.WriteFile(filepath.Join(base, cmd.ExecutionID+".done"), []byte("stopped"), 0600); err != nil {
		t.Fatal(err)
	}
	if exchange("observe") == nil {
		t.Fatal("observed a completed execution")
	}
	if exchange("unexpected") == nil {
		t.Fatal("unknown operation accepted")
	}
}
