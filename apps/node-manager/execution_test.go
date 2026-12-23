package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func sampleCheck() executionCommand {
	now := time.Now().UnixMilli()
	return executionCommand{
		Action: "start", OperationID: "977aec51-b5bb-4189-8efa-65e26f128c41", NodeID: "177aec51-b5bb-4189-8efa-65e26f128c41",
		OperatorID: "operator", HostID: strings.Repeat("1", 64), BundleDigest: strings.Repeat("2", 64),
		OwnerID: "customer", ProjectID: 1, ServiceID: "277aec51-b5bb-4189-8efa-65e26f128c41",
		EnvironmentID: "377aec51-b5bb-4189-8efa-65e26f128c41", RequestID: "477aec51-b5bb-4189-8efa-65e26f128c41",
		ExecutionID: "577aec51-b5bb-4189-8efa-65e26f128c41", VolumeID: "677aec51-b5bb-4189-8efa-65e26f128c41",
		IssuedAt: now, ExpiresAt: now + 120000, Generation: 1, Sequence: 1,
		LeaseIssuedAt: now, LeaseExpiresAt: now + 300000,
		executionLimits: executionLimits{Workload: "frontend", CPU: 500, Memory: 256000000, Storage: 256000000, HostCPU: 750, HostMemory: 1329741824, Filesystem: 67108864, Pids: 128, Files: 1024, LogRate: 100000, LogBytes: 10000000},
	}
}

func TestExecutionGrant(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	cmd := sampleCheck()
	node := preflightIdentity{NodeID: cmd.NodeID, HostID: cmd.HostID, OwnerID: cmd.OperatorID, Key: key}
	router := gin.New()
	router.Use(requireAPIAuth(testKey()))
	const path = "/api/v1/node/executions"
	router.HEAD(path, func(c *gin.Context) { c.Status(204) })
	router.POST(path, executionHandler(func() (preflightIdentity, error) { return node, nil },
		func(ctx context.Context, scope executionCommand) (observation, error) {
			return observation{State: "running", BootID: "777aec51-b5bb-4189-8efa-65e26f128c41", CredentialID: strings.Repeat("a", 64)}, nil
		}))
	send := func(signed bool, change map[string]any, want int) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(cmd)
		var data map[string]any
		json.Unmarshal(raw, &data)
		for k, v := range change {
			data[k] = v
		}
		raw, _ = json.Marshal(data)
		req := httptest.NewRequest("POST", path, bytes.NewReader(raw))
		if signed {
			authorize(router, req)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("unexpected status %d instead of %d", w.Code, want)
		}
		return w
	}
	send(false, nil, 401)
	for field, value := range map[string]any{
		"nodeId": cmd.ServiceID, "operatorId": "customer", "hostId": "wrong", "action": "exec",
		"runtime": "runc", "privileged": true, "network": "host", "mount": "/", "device": "/dev/kvm",
		"sandbox": cmd.ExecutionID, "volumeId": cmd.ExecutionID, "maxPids": 0, "expiresAt": cmd.IssuedAt - 1,
		"hostCpuMillicores": 501, "hostMemoryBytes": 256000000, "workload": "database",
		"generation": 0, "sequence": 2, "leaseIssuedAt": cmd.IssuedAt + 1, "leaseExpiresAt": cmd.IssuedAt + 300001,
	} {
		send(true, map[string]any{field: value}, 403)
	}
	w := send(true, nil, 200)
	var envelope struct{ Report, Signature string }
	if json.Unmarshal(w.Body.Bytes(), &envelope) != nil {
		t.Fatal("missing receipt")
	}
	sig, _ := base64.RawURLEncoding.DecodeString(envelope.Signature)
	if !ed25519.Verify(pub, []byte("nmt-execution-v1\n"+envelope.Report), sig) {
		t.Fatal("wrong signer")
	}
	var receipt struct {
		Scope       executionCommand
		Observation observation
	}
	if json.Unmarshal([]byte(envelope.Report), &receipt) != nil || receipt.Scope != cmd || receipt.Observation.State != "running" {
		t.Fatal("wrong scope")
	}
}
