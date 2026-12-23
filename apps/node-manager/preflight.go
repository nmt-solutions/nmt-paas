package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/gin-gonic/gin"
)

type preflightIdentity struct {
	NodeID      string
	OwnerID     string
	HostID      string
	Key         ed25519.PrivateKey
	NetworkPeer string
}

type preflightScope struct {
	NodeID    string `json:"nodeId"`
	OwnerID   string `json:"ownerId"`
	HostID    string `json:"hostId"`
	Challenge string `json:"challenge"`
	Action    string `json:"action"`
}

type preflightEvidence struct {
	Ubuntu               string `json:"ubuntu"`
	Kernel               string `json:"kernel"`
	Architecture         string `json:"architecture"`
	CgroupV2             bool   `json:"cgroupV2"`
	KVM                  bool   `json:"kvm"`
	Runtime              bool   `json:"runtime"`
	Stack                string `json:"stack"`
	BundleDigest         string `json:"bundleDigest"`
	Storage              bool   `json:"storage"`
	Network              bool   `json:"network"`
	CPUMillicores        uint64 `json:"cpuMillicores"`
	MemoryBytes          uint64 `json:"memoryBytes"`
	MemoryAvailableBytes uint64 `json:"memoryAvailableBytes"`
	DiskBytes            uint64 `json:"diskBytes"`
	DiskAvailableBytes   uint64 `json:"diskAvailableBytes"`
}

func preflightHandler(
	identity func() (preflightIdentity, error),
	probe func(context.Context, preflightIdentity) preflightEvidence,
) gin.HandlerFunc {
	// Never queue repeated VM or disk probes behind an unresponsive device.
	busy := make(chan struct{}, 1)
	return func(c *gin.Context) {
		var scope preflightScope
		if !strictJSON(c.Request.Body, &scope) || !uuid.MatchString(scope.NodeID) ||
			!uuid.MatchString(scope.Challenge) || scope.OwnerID == "" ||
			(scope.Action != "enroll" && scope.Action != "check") {
			c.Status(403)
			return
		}
		node, err := identity()
		if err != nil || node.NodeID != scope.NodeID || node.OwnerID != scope.OwnerID ||
			node.HostID != scope.HostID || len(node.Key) != ed25519.PrivateKeySize {
			c.Status(403)
			return
		}
		select {
		case busy <- struct{}{}:
			defer func() { <-busy }()
		default:
			c.Status(503)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		evidence := probe(ctx, node)
		if ctx.Err() != nil {
			c.Status(503)
			return
		}
		report, err := json.Marshal(gin.H{"scope": scope, "evidence": evidence})
		if err != nil {
			c.Status(503)
			return
		}
		signature := ed25519.Sign(node.Key, append([]byte("nmt-preflight-v1\n"), report...))
		c.JSON(200, gin.H{"report": string(report), "signature": base64.RawURLEncoding.EncodeToString(signature)})
	}
}
