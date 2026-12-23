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
