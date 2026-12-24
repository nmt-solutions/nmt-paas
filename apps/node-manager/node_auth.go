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
	"regexp"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

var grantPattern = regexp.MustCompile(`^NMT ([a-f0-9-]{36})\.([A-Za-z0-9_-]{86})$`)

func requireAPIAuth(encoded string) gin.HandlerFunc {
	der, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		panic("Invalid node verification key")
	}
	raw, err := x509.ParsePKIXPublicKey(der)
	key, ok := raw.(ed25519.PublicKey)
	if err != nil || !ok {
		panic("Invalid node verification key")
	}

	// A restart discards every outstanding challenge. The expiry clock belongs
	// to the listener, independent of management time and remote clock skew.
	var mu sync.Mutex
	challenges := map[string]time.Time{}
	issue := func() string {
		mu.Lock()
		defer mu.Unlock()
		now := time.Now()
		for id, deadline := range challenges {
			if !now.Before(deadline) {
				delete(challenges, id)
			}
		}
		if len(challenges) >= 8192 {
			return ""
		}
		nonce := make([]byte, 18)
		rand.Read(nonce)
		id := fmt.Sprintf("%x", nonce)
		challenges[id] = now.Add(15 * time.Second)
		return id
	}
	accept := func(r *http.Request) bool {
		match := grantPattern.FindStringSubmatch(r.Header.Get("Authorization"))
		if match == nil || len(r.Header.Values("Authorization")) != 1 || r.URL.RawQuery != "" || r.URL.ForceQuery {
			return false
		}
		limit := int64(102400)
		if r.Method == http.MethodPost && r.URL.Path == "/api/v1/node/tasks" {
			// Base64 covers the 4 MB input, 1 MB checkpoint and bounded metadata.
			limit = 6900000
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
		if err != nil || int64(len(body)) > limit {
			return false
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		sig, err := base64.RawURLEncoding.DecodeString(match[2])
		message := fmt.Sprintf("nmt-v1\n%s\n%s\n%s\n%s", match[1], r.Method, r.URL.RequestURI(), body)
		if err != nil || !ed25519.Verify(key, []byte(message), sig) {
			return false
		}
		mu.Lock()
		defer mu.Unlock()
		deadline := challenges[match[1]]
		delete(challenges, match[1])
		return time.Now().Before(deadline)
	}
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if c.Request.Method == http.MethodHead {
			id := issue()
			if id == "" {
				c.AbortWithStatus(503)
				return
			}
			c.Header("NMT-Challenge", id)
			c.AbortWithStatus(204)
			return
		}
		if !accept(c.Request) {
			c.AbortWithStatusJSON(401, response(401, 401, "Unauthorized", nil, "Unauthorized"))
			return
		}
		c.Next()
	}
}
