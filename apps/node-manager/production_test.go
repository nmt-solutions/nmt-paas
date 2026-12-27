package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"net/http/httptest"
	"testing"
)

func TestProductionListener(t *testing.T) {
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	router := productionManager(base64.StdEncoding.EncodeToString(der))
	for _, check := range []struct {
		method string
		path   string
		status int
	}{
		{"GET", "/health", 200},
		{"POST", "/node/executions", 401},
		{"POST", "/node/preflight", 401},
		{"POST", "/deployments/queue", 404},
		{"POST", "/deployments/publication", 404},
		{"POST", "/initialization/remove", 404},
		{"POST", "/node/operations", 404},
	} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(check.method, "/api/v1"+check.path, nil))
		if response.Code != check.status {
			t.Errorf("%s got %d, expected %d", check.path, response.Code, check.status)
		}
	}
}
