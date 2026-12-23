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

	"github.com/gin-gonic/gin"
)

func TestPrivatePreflight(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	approval := preflightIdentity{
		NodeID:  "977aec51-b5bb-4189-8efa-65e26f128c41",
		OwnerID: "user_owner",
		HostID:  strings.Repeat("1", 64),
		Key:     key,
	}
	router := gin.New()
	router.Use(requireAPIAuth(testKey()))
	path := "/api/v1/node/preflight"
	router.HEAD(path, func(c *gin.Context) { c.Status(204) })
	router.POST(path, preflightHandler(func() (preflightIdentity, error) { return approval, nil },
		func(context.Context, preflightIdentity) preflightEvidence {
			return preflightEvidence{KVM: true, Network: false}
		}))
	scope := map[string]string{
		"nodeId": approval.NodeID, "ownerId": approval.OwnerID, "hostId": approval.HostID,
		"action": "enroll", "challenge": "177aec51-b5bb-4189-8efa-65e26f128c41",
	}
	send := func(signed bool, want int) *httptest.ResponseRecorder {
		body, _ := json.Marshal(scope)
		r := httptest.NewRequest("POST", path, bytes.NewReader(body))
		if signed {
			authorize(router, r)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("got %d, want %d", w.Code, want)
		}
		return w
	}
	send(false, 401)
	for k, v := range map[string]string{
		"hostId":  strings.Repeat("a", 64),
		"ownerId": "foreign",
		"nodeId":  scope["challenge"],
		"action":  "run",
		"path":    "/etc/passwd",
	} {
		old, ok := scope[k]
		scope[k] = v
		w := send(true, 403)
		if w.Body.Len() != 0 {
			t.Fatal("unexpected denial detail")
		}
		if ok {
			scope[k] = old
		} else {
			delete(scope, k)
		}
	}
	w := send(true, 200)
	var envelope struct{ Report, Signature string }
	if json.Unmarshal(w.Body.Bytes(), &envelope) != nil {
		t.Fatal("missing report")
	}
	sig, err := base64.RawURLEncoding.DecodeString(envelope.Signature)
	if err != nil || !ed25519.Verify(pub, []byte("nmt-preflight-v1\n"+envelope.Report), sig) {
		t.Fatal("unsigned receipt")
	}
	var report struct {
		Scope    map[string]string
		Evidence map[string]any
	}
	if json.Unmarshal([]byte(envelope.Report), &report) != nil || report.Scope["challenge"] != scope["challenge"] ||
		report.Evidence["network"] != false || report.Evidence["kvm"] != true {
		t.Fatal("incorrect evidence")
	}
}
