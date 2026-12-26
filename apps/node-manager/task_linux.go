//go:build linux && amd64

package main

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

type taskMessage struct {
	Scope        executionCommand `json:"scope"`
	BootID       string           `json:"bootId"`
	CredentialID string           `json:"credentialId"`
	Assignment   string           `json:"assignment,omitempty"`
}

func installedTaskChannel() gin.HandlerFunc {
	busy := make(chan struct{}, 4)
	return func(c *gin.Context) {
		select {
		case busy <- struct{}{}:
			defer func() { <-busy }()
		default:
			c.Status(503)
			return
		}
		var message taskMessage
		if !strictJSON(c.Request.Body, &message) {
			c.Status(403)
			return
		}
		data, err := exchangeTask(c.Request.Context(), message)
		if err != nil {
			c.Status(403)
			return
		}
		if data == nil {
			c.Status(204)
			return
		}
		c.Data(200, "application/octet-stream", data)
	}
}

// Serialize the assignment with local expiry, stop, and replacement. The
// request is signed separately so its credential never enters the VM journal.
func exchangeTask(ctx context.Context, message taskMessage) ([]byte, error) {
	cmd := message.Scope
	if !cmd.taskWorkload() || cmd.Release == nil || !cmd.valid(time.Now().UnixMilli()) ||
		(cmd.Action != "start" && cmd.Action != "heartbeat" && cmd.Action != "renew") ||
		(cmd.Action == "start") != (message.Assignment != "") {
		return nil, errUnconfirmed
	}
	node, err := readPreflightIdentity("/")
	if err != nil || node.NodeID != cmd.NodeID || node.OwnerID != cmd.OperatorID || node.HostID != cmd.HostID {
		return nil, errUnconfirmed
	}
	lockPath := filepath.Join(executionBase, cmd.ServiceID+"-"+cmd.Workload+".lease.lock")
	guard, err := os.OpenFile(lockPath, os.O_RDWR|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer guard.Close()
	if err = syscall.Flock(int(guard.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, err
	}
	current, err := readLease(slotPath(executionBase, cmd))
	if err != nil || !reflect.DeepEqual(current, cmd) || finished(executionBase, cmd) || !runningSandbox(cmd) {
		return nil, errUnconfirmed
	}
	reply, err := installedBroker().call(ctx, "observe", cmd)
	if err != nil || reply.Guest == nil || reply.Guest.BootID != message.BootID ||
		reply.Guest.CredentialID != message.CredentialID || time.Now().UnixMilli() >= cmd.deadline() {
		return nil, errUnconfirmed
	}
	fs := filepath.Join(executionBase, cmd.ExecutionID, "fs")
	if !dedicatedVolume(fs, cmd) {
		return nil, errUnconfirmed
	}
	if cmd.Action == "start" {
		raw, err := base64.StdEncoding.Strict().DecodeString(message.Assignment)
		if err != nil || len(raw) == 0 || len(raw) > 5100000 {
			return nil, errUnconfirmed
		}
		if err = assignTask(filepath.Join(fs, "task"), raw, cmd); err != nil {
			return nil, err
		}
		// Fast handlers can finish before the first heartbeat. Keep the
		// same generation lock for a short, bounded collection window.
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		until := min(cmd.deadline(), time.Now().UnixMilli()+1000)
		for time.Now().UnixMilli() < until {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-tick.C:
				data, err := taskOutput(filepath.Join(fs, "data"))
				if err != nil || data != nil {
					return data, err
				}
			}
		}
		return nil, nil
	}
	return taskOutput(filepath.Join(fs, "data"))
}

func assignTask(dir string, raw []byte, cmd executionCommand) error {
	pending := filepath.Join(dir, "pending")
	if err := durableFile(pending, raw); err != nil {
		return err
	}
	// Only the private read-only mount is visible to this guest's UID.
	if err := os.Chown(pending, 1000, 1000); err != nil {
		return err
	}
	if !cmd.valid(time.Now().UnixMilli()) {
		return errUnconfirmed
	}
	return os.Link(pending, filepath.Join(dir, "assignment"))
}

const (
	taskCredentialBytes = 65
	taskSummaryBytes    = 16
	taskResultBytes     = 16000000
)

// Match the optional numeric summary accepted by submitTaskResult. A shorter
// or absent header cannot donate its unused bytes to the result.
var taskSummary = regexp.MustCompile(`^log:[1-9][0-9]{0,8}:[01]:`)

// Never follow guest links, block on a pipe or accept a device or growing file.
func taskOutput(dir string) ([]byte, error) {
	fd, err := syscall.Open(dir, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer syscall.Close(fd)
	out, err := syscall.Openat(fd, "result", syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if errors.Is(err, syscall.ENOENT) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(out), "result")
	defer file.Close()
	var stat syscall.Stat_t
	// Credential, optional 16-byte output summary and the Pro result.
	if syscall.Fstat(out, &stat) != nil || stat.Mode&syscall.S_IFMT != syscall.S_IFREG || stat.Nlink != 1 ||
		stat.Size < taskCredentialBytes || stat.Size > taskCredentialBytes+taskSummaryBytes+taskResultBytes {
		return nil, errUnconfirmed
	}
	data, err := io.ReadAll(io.LimitReader(file, stat.Size+1))
	if err != nil || int64(len(data)) != stat.Size {
		return nil, errUnconfirmed
	}
	body := data[taskCredentialBytes:]
	summary := taskSummary.Find(body)
	if len(body)-len(summary) > taskResultBytes {
		return nil, errUnconfirmed
	}
	return data, nil
}
