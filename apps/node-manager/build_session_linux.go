//go:build linux && amd64

package main

import (
	"context"
	"io"
	"os/exec"
	"strings"
	"time"
)

// The provisioner serializes observations. The timer can only cancel
// this connection, never open a replacement or outlive the build limit.
type buildLease struct {
	life    context.Context
	cancel  context.CancelFunc
	cutoff  *time.Timer
	current executionCommand
}

func startBuildLease(cmd executionCommand) *buildLease {
	life, cancel := context.WithDeadline(context.Background(), time.UnixMilli(cmd.ExpiresAt))
	cutoff := time.AfterFunc(time.Until(time.UnixMilli(cmd.deadline())), cancel)
	return &buildLease{life: life, cancel: cancel, cutoff: cutoff, current: cmd}
}

func (lease *buildLease) close() {
	lease.cutoff.Stop()
	lease.cancel()
}

// The broker already matched this command against the durable journal.
// Also check the prior live lease so a delayed renewal cannot revive SSH.
func (lease *buildLease) renew(cmd executionCommand) bool {
	now := time.Now().UnixMilli()
	if lease.life.Err() != nil || now >= lease.current.deadline() || cmd.Action != "renew" ||
		!cmd.valid(now) || !sameExecution(lease.current, cmd) || !lease.current.accepts(cmd, now) {
		return false
	}
	if cmd.Sequence == lease.current.Sequence {
		return true
	}
	if !lease.cutoff.Stop() {
		return false
	}
	if time.Now().UnixMilli() >= lease.current.deadline() || lease.life.Err() != nil {
		lease.cancel()
		return false
	}
	lease.current = cmd
	lease.cutoff.Reset(time.Until(time.UnixMilli(cmd.deadline())))
	return true
}

// A session owns exactly one connection to the management VM. No host
// credential, registry socket or management network enters the guest.
type buildSession struct {
	scope            executionCommand
	lease            *buildLease
	ssh              *exec.Cmd
	input            io.ReadCloser
	output           io.WriteCloser
	boot, credential string
	done             chan struct{}
	receipt          *publication
}

func bridgeCommand(ctx context.Context) *exec.Cmd {
	ssh := exec.CommandContext(ctx, "/usr/bin/ssh", "-F", "/dev/null", "-T",
		"-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ClearAllForwardings=yes",
		"-o", "UserKnownHostsFile=/etc/nmt/bridge_known_hosts", "-o", "GlobalKnownHostsFile=/dev/null",
		"-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=4", "-o", "ServerAliveInterval=10",
		"-o", "ServerAliveCountMax=2", "-i", "/etc/nmt/bridge_ed25519", "-p", "18322", "nmt-bridge@127.0.0.1")
	ssh.Env = []string{"PATH=/usr/bin:/bin", "LANG=C"}
	return ssh
}

func openBuildSession(ctx context.Context, fs string, cmd executionCommand) (*buildSession, error) {
	lease := startBuildLease(cmd)
	ssh := bridgeCommand(lease.life)
	output, err := ssh.StdinPipe()
	if err != nil {
		lease.close()
		return nil, errUnconfirmed
	}
	input, err := ssh.StdoutPipe()
	if err != nil {
		lease.close()
		output.Close()
		return nil, errUnconfirmed
	}
	if ssh.Start() != nil {
		lease.close()
		return nil, errUnconfirmed
	}
	session := &buildSession{scope: cmd, ssh: ssh, input: input, output: output, lease: lease}
	stop := context.AfterFunc(ctx, lease.close)
	if writeBridgeFrame(output, cmd) != nil || receiveBuildInputs(input, fs) != nil ||
		sealBuildMount(fs+"/context") != nil || sealBuildMount(fs+"/secrets") != nil || !stop() {
		session.close()
		return nil, errUnconfirmed
	}
	return session, nil
}

func (s *buildSession) close() {
	s.lease.close()
	if s.done != nil {
		<-s.done
	} else {
		s.ssh.Wait()
	}
}

func (s *buildSession) publish(data string) {
	defer close(s.done)
	var reply struct {
		Receipt publication `json:"receipt"`
	}
	if sendBuildFiles(s.output, data, s.scope.Release) != nil || readBridgeFrame(s.input, &reply) != nil || !reply.Receipt.valid(s.scope) {
		s.lease.close()
		s.ssh.Wait()
		return
	}
	s.output.Close()
	if s.ssh.Wait() == nil {
		s.receipt = &reply.Receipt
	}
}

func readBuilderIdentity(ctx context.Context, cmd executionCommand) (observation, error) {
	pid := containerdPeer(ctx, socket(cmd))
	if pid <= 1 || !inGroup(pid, cmd) || !runningSandbox(cmd) {
		return observation{}, errUnconfirmed
	}
	probe := exec.CommandContext(ctx, ctrBinary, "--address", socket(cmd), "--namespace", "nmt-check",
		"tasks", "exec", "--exec-id", "identity-"+decimal(time.Now().UnixNano()), "--user", "1000:1000", cmd.ExecutionID, "/nmt/build", "--identity")
	probe.Env = []string{"PATH=/usr/bin:/bin", "LANG=C"}
	out, err := probe.StdoutPipe()
	if err != nil || probe.Start() != nil {
		return observation{}, errUnconfirmed
	}
	raw, err := io.ReadAll(io.LimitReader(out, 256))
	if probe.Wait() != nil || err != nil || len(raw) >= 256 {
		return observation{}, errUnconfirmed
	}
	fields := strings.Fields(string(raw))
	if len(fields) != 3 || !uuid.MatchString(fields[0]) || fields[0] == contents("/proc/sys/kernel/random/boot_id") ||
		!digestPattern.MatchString(fields[1]) || (fields[2] != "solving" && fields[2] != "exporting") {
		return observation{}, errUnconfirmed
	}
	return observation{State: "running", BootID: fields[0], CredentialID: fields[1], Stage: fields[2]}, nil
}

func (s *buildSession) observe(ctx context.Context, dir string, cmd executionCommand) (*observation, error) {
	data := dir + "/fs/data"
	if !sameExecution(s.scope, cmd) || volumeBacking(data) != dir+"/scratch" || !quotaMount(data) {
		return nil, errUnconfirmed
	}
	if s.done == nil {
		proof, err := readBuilderIdentity(ctx, cmd)
		if err != nil {
			return nil, err
		}
		if s.boot != "" && (s.boot != proof.BootID || s.credential != proof.CredentialID) {
			return nil, errUnconfirmed
		}
		s.boot, s.credential = proof.BootID, proof.CredentialID
		if proof.Stage == "solving" {
			return &proof, nil
		}
		// Keep the measured unit and its independent runtime cutoff in
		// place during publication. Freeze every guest writer before the
		// kernel seals the superblock. systemd thaws a unit on stop.
		if unitProperty(ctx, cmd, "Description") != "NMT check "+cmd.VolumeID ||
			local(ctx, "/usr/bin/systemctl", "freeze", unit(cmd)) != nil || !frozenBuild(cmd) {
			return nil, errUnconfirmed
		}
		if err := sealBuildMount(data); err != nil {
			return nil, err
		}
		s.done = make(chan struct{})
		go s.publish(data)
	}
	if !frozenBuild(cmd) {
		s.lease.close()
		return nil, errUnconfirmed
	}
	select {
	case <-s.done:
		if s.receipt == nil {
			return nil, errUnconfirmed
		}
		return &observation{State: "stopped", Publication: s.receipt}, nil
	default:
		return &observation{State: "running", Stage: "publishing", BootID: s.boot, CredentialID: s.credential}, nil
	}
}

func frozenBuild(cmd executionCommand) bool {
	events := "\n" + contents(group(cmd)+"/cgroup.events") + "\n"
	return strings.Contains(events, "\nfrozen 1\n") && runningSandbox(cmd)
}
