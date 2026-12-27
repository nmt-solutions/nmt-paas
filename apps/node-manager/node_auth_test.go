package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

var testPublic, testPrivate, _ = ed25519.GenerateKey(rand.Reader)

func testKey() string {
	der, _ := x509.MarshalPKIXPublicKey(testPublic)
	return base64.StdEncoding.EncodeToString(der)
}

func authorize(router http.Handler, req *http.Request) {
	var body []byte
	if req.Body != nil {
		body, _ = io.ReadAll(req.Body)
		req.Body = io.NopCloser(bytes.NewReader(body))
	}
	challenge := httptest.NewRecorder()
	router.ServeHTTP(challenge, httptest.NewRequest("HEAD", req.URL.RequestURI(), nil))
	nonce := challenge.Header().Get("NMT-Challenge")
	message := fmt.Sprintf("nmt-v1\n%s\n%s\n%s\n%s", nonce, req.Method, req.URL.RequestURI(), body)
	signature := base64.RawURLEncoding.EncodeToString(ed25519.Sign(testPrivate, []byte(message)))
	req.Header.Set("Authorization", fmt.Sprintf("NMT %s.%s", nonce, signature))
}

func TestWorkloadChallengeProvesNodeBeforeDelivery(t *testing.T) {
	pin, key, _ := ed25519.GenerateKey(rand.Reader)
	t.Setenv("NODE_RECEIPT_SIGNING_KEY", base64.StdEncoding.EncodeToString(key.Seed()))
	router := gin.New()
	router.Use(requireAPIAuth(testKey()))
	path := "/api/v1/node/tasks"
	nonce := fmt.Sprintf("%064x", 7)
	req := httptest.NewRequest("HEAD", path, nil)
	req.Header.Set("NMT-Nonce", nonce)
	reply := httptest.NewRecorder()
	router.ServeHTTP(reply, req)
	challenge := reply.Header().Get("NMT-Challenge")
	proof, err := base64.RawURLEncoding.DecodeString(reply.Header().Get("NMT-Peer"))
	transcript := fmt.Sprintf("nmt-peer-v1\n%s\n%s\n%s", nonce, challenge, path)
	if reply.Code != 204 || err != nil || !ed25519.Verify(pin, []byte(transcript), proof) {
		t.Fatal("missing or invalid listener proof")
	}
	t.Setenv("NODE_RECEIPT_SIGNING_KEY", "")
	reply = httptest.NewRecorder()
	router.ServeHTTP(reply, req)
	if reply.Code != 503 || reply.Header().Get("NMT-Peer") != "" {
		t.Fatal("unsigned challenge accepted")
	}
}

func TestGrantScopeAndRestart(t *testing.T) {
	router := func() *gin.Engine {
		r := gin.New()
		r.Use(requireAPIAuth(testKey()))
		r.POST("/api/v1/apps/:appId/retire", func(c *gin.Context) { c.Status(204) })
		return r
	}
	host := router()
	path := "/api/v1/apps/7/retire"
	grant := httptest.NewRequest("POST", path, nil)
	authorize(host, grant)
	send := func(url, header string, want int) {
		r := httptest.NewRequest("POST", url, nil)
		r.Header.Set("Authorization", header)
		res := httptest.NewRecorder()
		host.ServeHTTP(res, r)
		if res.Code != want {
			t.Fatalf("got %d, want %d", res.Code, want)
		}
	}
	header := grant.Header.Get("Authorization")
	send(path, "Bearer "+testKey(), 401)
	send("/api/v1/apps/8/retire", header, 401)
	send(path, header, 204)
	send(path, header, 401)
	authorize(host, grant)
	header = grant.Header.Get("Authorization")
	host = router()
	send(path, header, 401)
}

func TestTaskAssignmentAllowsCheckpointOnlyOnTaskChannel(t *testing.T) {
	host := gin.New()
	host.Use(requireAPIAuth(testKey()))
	host.POST("/api/v1/node/:action", func(c *gin.Context) { c.Status(204) })
	send := func(path string, size, want int) {
		req := httptest.NewRequest("POST", path, bytes.NewReader(make([]byte, size)))
		authorize(host, req)
		res := httptest.NewRecorder()
		host.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s with %d bytes got %d, want %d", path, size, res.Code, want)
		}
	}
	// Base64 transport for 4 MB input, 1 MB checkpoint and assignment metadata.
	send("/api/v1/node/tasks", base64.StdEncoding.EncodedLen(5010000), 204)
	send("/api/v1/node/tasks", 6900001, 401)
	send("/api/v1/node/executions", 102401, 401)
}
