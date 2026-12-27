//go:build linux && amd64

package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestExistingHostBootstrap(t *testing.T) {
	root := t.TempDir()
	receipt, seed, _ := ed25519.GenerateKey(rand.Reader)
	t.Setenv("NODE_RECEIPT_SIGNING_KEY", base64.StdEncoding.EncodeToString(seed.Seed()))
	t.Setenv("NODE_PROVISIONER_VERIFICATION_KEY", testKey())
	management, _, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(management)
	manager := func() *gin.Engine {
		router := gin.New()
		router.Use(requireAPIAuth(base64.StdEncoding.EncodeToString(der)))
		router.POST("/api/v1/node/bootstrap", bootstrapHandler(root))
		return router
	}
	machine := strings.Repeat("1", 32)
	approval := map[string]string{
		"nodeId":       "977aec51-b5bb-4189-8efa-65e26f128c41",
		"ownerId":      "user_operator",
		"poolId":       "177aec51-b5bb-4189-8efa-65e26f128c41",
		"template":     "existing-linux-v1",
		"hostId":       fmt.Sprintf("%x", sha256.Sum256([]byte(machine))),
		"bundleDigest": strings.Repeat("2", 64),
		"networkPeer":  "10.0.0.7:443",
	}
	for _, dir := range []string{"etc/nmt", "var/lib/nmt/bootstrap"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	settings, _ := json.Marshal(approval)
	if err := os.WriteFile(filepath.Join(root, "etc/nmt/existing-host.json"), settings, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "etc/machine-id"), []byte(machine), 0600); err != nil {
		t.Fatal(err)
	}
	delete(approval, "networkPeer")
	scope := approval
	scope["challenge"] = "277aec51-b5bb-4189-8efa-65e26f128c41"
	scope["operationId"] = "377aec51-b5bb-4189-8efa-65e26f128c41"
	send := func(action string, want string) {
		router := manager()
		scope["action"] = action
		body, _ := json.Marshal(scope)
		req := httptest.NewRequest("POST", "/api/v1/node/bootstrap", bytes.NewReader(body))
		authorize(router, req)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if want == "" {
			if res.Code != 403 {
				t.Fatalf("expected denial, got %d", res.Code)
			}
			return
		}
		var envelope struct{ Report, Signature string }
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &envelope) != nil {
			t.Fatalf("missing receipt: %d", res.Code)
		}
		signature, _ := base64.RawURLEncoding.DecodeString(envelope.Signature)
		var report struct{ State string }
		if !ed25519.Verify(receipt, []byte("nmt-bootstrap-v1\n"+envelope.Report), signature) ||
			json.Unmarshal([]byte(envelope.Report), &report) != nil || report.State != want {
			t.Fatal("unexpected bootstrap receipt")
		}
	}
	send("inspect", "absent")
	for key, value := range map[string]string{"ownerId": "foreign", "template": "arbitrary", "path": "unexpected", "hostId": strings.Repeat("4", 64)} {
		original, ok := scope[key]
		scope[key] = value
		send("prepare", "")
		if ok {
			scope[key] = original
		} else {
			delete(scope, key)
		}
	}
	if _, err := readPreflightIdentity(root); err == nil {
		t.Fatal("identity before preparation")
	}
	send("prepare", "prepared")
	send("inspect", "prepared")
	if node, err := readPreflightIdentity(root); err != nil || node.NodeID != scope["nodeId"] {
		t.Fatal("identity not installed")
	}
	original := scope["operationId"]
	scope["operationId"] = scope["challenge"]
	send("cleanup", "")
	scope["operationId"] = original
	send("cleanup", "cleaned")
	send("prepare", "cleaned")
	if _, err := readPreflightIdentity(root); err == nil {
		t.Fatal("late preparation restored identity")
	}
}
