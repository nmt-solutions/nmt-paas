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

func TestDatabaseNeedsIndependentImageProfileAndEvidence(t *testing.T) {
	cmd := sampleCheck()
	cmd.Workload = "database"
	cmd.CPU = 250
	cmd.Memory = 1000000000
	cmd.HostMemory = 2073741824
	cmd.Storage = 1000000000
	cmd.Postgres = &postgresScope{
		Version: "18.6", Image: "sha256:" + strings.Repeat("a", 64), Protected: 2 << 30,
	}
	gates := []string{"P02", "P03", "P04", "P07", "P08", "P09", "P11", "P12", "P13", "P15"}
	review := executionApproval{
		Bundle:        cmd.BundleDigest,
		Broker:        strings.Repeat("b", 64),
		PostgresImage: cmd.Postgres.Image,
		Passed:        gates,
		Profiles:      []executionLimits{cmd.executionLimits},
	}
	if !review.permits(cmd) {
		t.Fatal("approved database denied")
	}
	for index, gate := range gates {
		review.Passed = append(gates[:index:index], gates[index+1:]...)
		if review.permits(cmd) {
			t.Fatalf("database allowed without %s", gate)
		}
	}
	review.Passed = gates
	review.PostgresImage = "sha256:" + strings.Repeat("c", 64)
	if review.permits(cmd) {
		t.Fatal("different image authorized")
	}
	review.PostgresImage = cmd.Postgres.Image
	cmd.Storage++
	if review.permits(cmd) {
		t.Fatal("unmeasured profile authorized")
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
	var quota *postgresQuota
	router.POST(path, executionHandler(func() (preflightIdentity, error) { return node, nil },
		func(ctx context.Context, scope executionCommand) (observation, error) {
			return observation{State: "running", BootID: "777aec51-b5bb-4189-8efa-65e26f128c41", CredentialID: strings.Repeat("a", 64), PostgresQuota: quota}, nil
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
	database := map[string]any{
		"workload": "database", "cpuMillicores": 250, "storageBytes": 1000000000,
		"memoryBytes": 1000000000, "hostMemoryBytes": 2073741824,
	}
	pin := map[string]any{
		"version": "18.6", "image": "sha256:" + strings.Repeat("a", 64),
		"initialize": true, "protectedBytes": 2147483648,
	}
	database["postgres"] = pin
	// A ready guest without an independently checked quota is unconfirmed.
	send(true, database, 503)
	quota = &postgresQuota{ProjectBytes: 999972864, VolumeBytes: 3150004224}
	send(true, database, 503)
	quota.ProjectBytes = 1001390080
	send(true, database, 200)
	quota.VolumeBytes = 3147483648
	send(true, database, 503)
	quota.VolumeBytes = 3200000000
	send(true, database, 503)
	quota = nil
	pin["version"] = "18"
	send(true, database, 403)
	pin["version"] = "18.6"
	pin["protectedBytes"] = 2147483647
	send(true, database, 403)
	pin["protectedBytes"] = 2147483648
	pin["image"] = "postgres:latest"
	send(true, database, 403)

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

func TestRetainedPostgresEngineNeedsIndependentSourceReview(t *testing.T) {
	cmd := sampleCheck()
	cmd.Workload = "database"
	cmd.Postgres = &postgresScope{Version: "18.4", Image: "sha256:" + strings.Repeat("a", 64), Protected: 2 << 30}
	review := executionApproval{
		Bundle:        cmd.BundleDigest,
		Broker:        strings.Repeat("b", 64),
		PostgresImage: "sha256:" + strings.Repeat("c", 64),
		Passed:        []string{"P02", "P03", "P04", "P07", "P08", "P09", "P10", "P11", "P12", "P13", "P15"},
		Profiles:      []executionLimits{cmd.executionLimits},
	}
	if review.permits(cmd) {
		t.Fatal("unreviewed engine allowed")
	}
	review.PostgresSource = &postgresEngine{Version: "18.4", Image: cmd.Postgres.Image}
	if !cmd.validPayload() || !review.permits(cmd) {
		t.Fatal("reviewed retained source denied")
	}
	cmd.Postgres.Initialize = true
	if cmd.validPayload() && review.permits(cmd) {
		t.Fatal("legacy engine allowed for provisioning")
	}
	cmd.Postgres.Initialize = false
	cmd.Postgres.Version = "18.3"
	if review.permits(cmd) {
		t.Fatal("different source version approved")
	}
	cmd.Postgres.Version = "18.4"
	cmd.Postgres.Image = review.PostgresImage
	if review.permits(cmd) {
		t.Fatal("target image treated as source")
	}
}
