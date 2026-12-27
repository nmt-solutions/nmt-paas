package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
)

// Test the real connector and receipt key before the first release. Never
// start supervision or accept a grant on the diagnostic listener.
func workloadProbe(verificationKey string) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	router.RedirectTrailingSlash = false
	router.HEAD("/api/v1/node/preflight", func(c *gin.Context) {
		request := c.Request
		if request.URL.RequestURI() != "/api/v1/node/preflight" || !peerNonce.MatchString(request.Header.Get("NMT-Nonce")) {
			c.AbortWithStatus(http.StatusBadRequest)
			return
		}
		c.Next()
	}, requireAPIAuth(verificationKey))
	return router
}

func checkWorkloadTunnel() error {
	server := &http.Server{
		Addr:              "127.0.0.1:18082",
		Handler:           workloadProbe(os.Getenv("NODE_VERIFICATION_KEY")),
		ReadHeaderTimeout: 3 * time.Second,
		WriteTimeout:      3 * time.Second,
		IdleTimeout:       5 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	stop := context.AfterFunc(ctx, func() {
		server.Close()
	})
	defer stop()
	err := server.ListenAndServe()
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
