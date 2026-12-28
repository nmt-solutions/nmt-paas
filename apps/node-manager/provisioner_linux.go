//go:build linux && amd64

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

func buildAuthorized(base string, request brokerRequest, approved func(executionCommand) bool) bool {
	cmd := request.Scope
	if cmd.Workload != "build" || cmd.Release == nil || !brokerAuthority(base, request, approved) {
		return false
	}
	if request.Action == "absent" {
		return true
	}
	dir := filepath.Join(base, cmd.ExecutionID)
	if contents(dir+"/owner") != cmd.VolumeID {
		return false
	}
	// A failed start can need cleanup even before a handoff exists.
	if request.Action == "detach" {
		return true
	}
	raw, err := os.ReadFile(dir + ".scope")
	var original executionCommand
	return err == nil && strictJSON(bytes.NewReader(raw), &original) && sameExecution(original, cmd) &&
		contents(dir+".handoff") == original.OperationID
}

type buildProvisioner struct {
	mu     sync.Mutex
	review executionApproval
	active *buildSession
}

func (p *buildProvisioner) exchange(conn *net.UnixConn) {
	defer conn.Close()
	broker := releaseBroker{digest: p.review.Broker}
	if conn.SetDeadline(time.Now().Add(5*time.Second)) != nil || !broker.trusted(conn) {
		return
	}
	line, err := bufio.NewReaderSize(conn, 8192).ReadSlice('\n')
	var req brokerRequest
	if err != nil || !strictJSON(bytes.NewReader(line), &req) || !p.mu.TryLock() {
		return
	}
	defer p.mu.Unlock()
	if !buildAuthorized(executionBase, req, p.review.permits) {
		return
	}
	deadline := time.Now().Add(brokerTimeout(req.Action, req.Scope) - 200*time.Millisecond)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	if conn.SetDeadline(deadline) != nil {
		return
	}
	reply, err := p.handle(ctx, req)
	if err == nil && buildAuthorized(executionBase, req, p.review.permits) {
		json.NewEncoder(conn).Encode(reply)
	}
}

func (p *buildProvisioner) handle(ctx context.Context, req brokerRequest) (brokerReply, error) {
	cmd := req.Scope
	dir := filepath.Join(executionBase, cmd.ExecutionID)
	fs := dir + "/fs"
	reply := brokerReply{Action: req.Action, Scope: cmd, State: "absent"}
	switch req.Action {
	case "absent":
		if _, err := os.Lstat(dir); !os.IsNotExist(err) || !loopDetached(dir+"/scratch") ||
			(p.active != nil && p.active.scope.ExecutionID == cmd.ExecutionID) {
			return reply, errUnconfirmed
		}
		return reply, nil
	case "detach":
		if !unitAbsent(ctx, cmd) {
			return reply, errUnconfirmed
		}
		if p.active != nil && p.active.scope.ExecutionID == cmd.ExecutionID {
			if !sameExecution(p.active.scope, cmd) {
				return reply, errUnconfirmed
			}
			p.active.close()
			p.active = nil
		}
		if detachBuildInputs(fs, cmd.ExecutionID) != nil || removeBuildDisk(ctx, dir) != nil {
			return reply, errUnconfirmed
		}
		mounts, err := os.ReadFile("/proc/self/mountinfo")
		if err != nil || strings.Contains(string(mounts), fs+"/") {
			return reply, errUnconfirmed
		}
		return reply, nil
	}
	if !dedicatedVolume(fs, cmd) || !digestPattern.MatchString(p.review.BuilderRoot) {
		return reply, errUnconfirmed
	}
	reply = brokerReply{Action: req.Action, Scope: cmd, State: "prepared", Lease: cmd.deadline(), Quota: cmd.Storage,
		Network: "offline", Rootless: true, ProcessSandbox: true, BuildKit: "0.34.2", SourceDigest: cmd.Release.SourceDigest}
	switch req.Action {
	case "prepare":
		// The management bridge admits a single solve. Never reconnect a lost
		// transfer, even after a crash. The root directory is created exclusively.
		if p.active != nil || !unitAbsent(ctx, cmd) {
			return reply, errUnconfirmed
		}
		pin, err := stageBuilder(ctx, fs, "/opt/nmt/bundle/nmt-build")
		if err != nil || pin != p.review.BuilderRoot || createBuildDisk(ctx, dir, cmd) != nil || mountBuildInputs(fs, cmd.ExecutionID) != nil {
			return reply, errUnconfirmed
		}
		if !buildAuthorized(executionBase, req, p.review.permits) {
			return reply, errUnconfirmed
		}
		p.active, err = openBuildSession(ctx, fs, cmd)
		return reply, err
	case "observe":
		if p.active == nil {
			return reply, errUnconfirmed
		}
		proof, err := p.active.observe(ctx, dir, cmd)
		if err == nil && proof.State == "running" && cmd.Action == "renew" && !p.active.lease.renew(cmd) {
			return reply, errUnconfirmed
		}
		reply.State = "observed"
		reply.Guest = proof
		return reply, err
	default:
		return reply, errUnconfirmed
	}
}

func runBuildProvisioner() error {
	var review executionApproval
	raw, err := os.ReadFile("/etc/nmt/executions.json")
	if err != nil || !strictJSON(bytes.NewReader(raw), &review) || os.Geteuid() != 0 ||
		!digestPattern.MatchString(review.Broker) || !digestPattern.MatchString(review.Provisioner) ||
		review.Broker == review.Provisioner || binaryPin("/proc/self/exe") != review.Provisioner ||
		!digestPattern.MatchString(review.BuilderRoot) {
		return errUnconfirmed
	}
	var dir unix.Stat_t
	if unix.Lstat("/run/nmt", &dir) != nil || dir.Mode&unix.S_IFMT != unix.S_IFDIR || dir.Uid != 0 || dir.Mode&0022 != 0 {
		return errUnconfirmed
	}
	// Recover a stale socket on process restart without replacing another
	// provisioner's listener or unlinking a non-socket path.
	lock, err := os.OpenFile("/run/nmt/provisioner.lock", os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return errUnconfirmed
	}
	defer lock.Close()
	if unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		return errUnconfirmed
	}
	const path = "/run/nmt/provisioner.sock"
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 || os.Remove(path) != nil {
			return errUnconfirmed
		}
	} else if !os.IsNotExist(err) {
		return errUnconfirmed
	}
	provisioner := buildProvisioner{review: review}
	return serveReleaseSocket(path, provisioner.exchange)
}
