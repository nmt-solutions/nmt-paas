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

func TestBuildPreparationRequiresExactQuotaAndPrivateGuest(t *testing.T) {
	cmd := sampleBuild()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	socket := filepath.Join(root, "test.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	adapter := releaseBroker{socket: socket, digest: binaryPin(executable)}
	cases := []struct {
		quota          int64
		network        string
		processSandbox bool
		approved       bool
	}{
		{2189979648, "offline", true, false},
		{0, "offline", true, false},
		{2000000000, "private", true, false},
		{2000000000, "offline", false, false},
		{2000000000, "offline", true, true},
	}
	for _, scenario := range cases {
		go func() {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			defer connection.Close()
			var request brokerRequest
			if json.NewDecoder(connection).Decode(&request) != nil || request.Action != "prepare" {
				return
			}
			json.NewEncoder(connection).Encode(brokerReply{
				Action:         "prepare",
				Scope:          request.Scope,
				State:          "prepared",
				Quota:          scenario.quota,
				Network:        scenario.network,
				Rootless:       true,
				ProcessSandbox: scenario.processSandbox,
				BuildKit:       "0.34.2",
				SourceDigest:   cmd.Release.SourceDigest,
				Lease:          cmd.deadline(),
			})
		}()
		_, err := adapter.call(context.Background(), "prepare", cmd)
		if (err == nil) != scenario.approved {
			t.Fatalf("incorrect guest preparation decision for %+v", scenario)
		}
	}
}
