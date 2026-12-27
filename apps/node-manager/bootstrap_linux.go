//go:build linux && amd64

package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"syscall"

	"github.com/gin-gonic/gin"
)

type bootstrapTemplate struct {
	NodeID   string `json:"nodeId"`
	HostID   string `json:"hostId"`
	OwnerID  string `json:"ownerId"`
	PoolID   string `json:"poolId"`
	Bundle   string `json:"bundleDigest"`
	Template string `json:"template"`
}

type bootstrapApproval struct {
	bootstrapTemplate
	NetworkPeer string `json:"networkPeer"`
}

type bootstrapScope struct {
	bootstrapTemplate
	Operation string `json:"operationId"`
	Action    string `json:"action"`
	Challenge string `json:"challenge"`
}

// A single protected file is both the installed identity and the journal.
// No token, signing key, command or caller-supplied path is persisted.
type bootstrapRecord struct {
	bootstrapApproval
	Operation string `json:"operationId"`
	State     string `json:"state"`
}

var errBootstrap = errors.New("existing host unavailable")

func approvedHost(root string) (bootstrapApproval, preflightIdentity, error) {
	var approval bootstrapApproval
	var empty preflightIdentity
	if _, err := os.Lstat(filepath.Join(root, "etc/nmt/preflight.json")); !errors.Is(err, os.ErrNotExist) {
		return approval, empty, errBootstrap
	}
	data, err := os.ReadFile(filepath.Join(root, "etc/nmt/existing-host.json"))
	if err != nil || !strictJSON(bytes.NewReader(data), &approval) ||
		approval.Template != "existing-linux-v1" || !uuid.MatchString(approval.NodeID) ||
		!uuid.MatchString(approval.PoolID) || approval.OwnerID == "" || !digestPattern.MatchString(approval.Bundle) {
		return approval, empty, errBootstrap
	}
	peer, err := netip.ParseAddrPort(approval.NetworkPeer)
	if err != nil || peer.Port() != 443 || !peer.Addr().IsPrivate() || peer.Addr().Zone() != "" {
		return approval, empty, errBootstrap
	}
	node, err := localIdentity(root, approval.NodeID, approval.OwnerID, approval.NetworkPeer)
	if err != nil || node.HostID != approval.HostID {
		return approval, empty, errBootstrap
	}
	return approval, node, nil
}

func readBootstrap(root string, approval bootstrapApproval) (bootstrapRecord, error) {
	var record bootstrapRecord
	data, err := os.ReadFile(filepath.Join(root, "var/lib/nmt/bootstrap/identity.json"))
	if errors.Is(err, os.ErrNotExist) {
		return bootstrapRecord{bootstrapApproval: approval, State: "absent"}, nil
	}
	if err != nil || !strictJSON(bytes.NewReader(data), &record) || record.bootstrapApproval != approval ||
		!uuid.MatchString(record.Operation) || (record.State != "prepared" && record.State != "cleaned") {
		return record, errBootstrap
	}
	return record, nil
}

func preparedIdentity(root string) (preflightIdentity, error) {
	approval, node, err := approvedHost(root)
	if err != nil {
		return preflightIdentity{}, err
	}
	record, err := readBootstrap(root, approval)
	if err != nil || record.State != "prepared" {
		return preflightIdentity{}, errBootstrap
	}
	return node, nil
}

func writeBootstrap(dir *os.File, record bootstrapRecord) error {
	file, err := os.CreateTemp(dir.Name(), ".identity-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err = json.NewEncoder(file).Encode(record); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(file.Name(), filepath.Join(dir.Name(), "identity.json")); err != nil {
		return err
	}
	return dir.Sync()
}

func reconcileBootstrap(root string, scope bootstrapScope) (string, ed25519.PrivateKey, error) {
	dir, err := os.Open(filepath.Join(root, "var/lib/nmt/bootstrap"))
	if err != nil {
		return "", nil, err
	}
	defer dir.Close()
	if err = syscall.Flock(int(dir.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return "", nil, err
	}
	approval, node, err := approvedHost(root)
	if err != nil || scope.bootstrapTemplate != approval.bootstrapTemplate {
		return "", nil, errBootstrap
	}
	record, err := readBootstrap(root, approval)
	if err != nil || (record.Operation != "" && record.Operation != scope.Operation) {
		return "", nil, errBootstrap
	}

	// Cleanup leaves a permanent tombstone, including for an unobserved
	// prepare that could still arrive after the control plane timed out.
	if scope.Action == "cleanup" && record.State != "cleaned" || scope.Action == "prepare" && record.State == "absent" {
		record.State = "prepared"
		if scope.Action == "cleanup" {
			record.State = "cleaned"
		}
		record.Operation = scope.Operation
		if err = writeBootstrap(dir, record); err != nil {
			return "", nil, err
		}
	}
	return record.State, node.Key, nil
}

func bootstrapHandler(root string) gin.HandlerFunc {
	return func(c *gin.Context) {
		var scope bootstrapScope
		if !strictJSON(c.Request.Body, &scope) || !uuid.MatchString(scope.Operation) || !uuid.MatchString(scope.Challenge) ||
			(scope.Action != "inspect" && scope.Action != "prepare" && scope.Action != "cleanup") {
			c.Status(403)
			return
		}
		state, key, err := reconcileBootstrap(root, scope)
		if err != nil {
			c.Status(403)
			return
		}
		report, err := json.Marshal(gin.H{"scope": scope, "state": state})
		if err != nil {
			c.Status(503)
			return
		}
		signature := ed25519.Sign(key, append([]byte("nmt-bootstrap-v1\n"), report...))
		c.JSON(200, gin.H{"report": string(report), "signature": base64.RawURLEncoding.EncodeToString(signature)})
	}
}
