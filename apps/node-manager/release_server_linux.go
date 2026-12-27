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
	"reflect"
	"time"

	"golang.org/x/sys/unix"
)

func guestConsumer(cmd executionCommand) string {
	if cmd.Release == nil || cmd.Workload == "build" {
		return ""
	}
	if cmd.taskWorkload() {
		return "job"
	}
	return "runtime"
}

func sealedInputs(path string) bool {
	var fs unix.Statfs_t
	var dir unix.Stat_t
	const flags = unix.ST_RDONLY | unix.ST_NODEV | unix.ST_NOSUID | unix.ST_NOEXEC
	if unix.Lstat(path, &dir) != nil || dir.Mode&unix.S_IFMT != unix.S_IFDIR || dir.Uid != 0 ||
		unix.Statfs(path, &fs) != nil || fs.Type != unix.TMPFS_MAGIC || fs.Flags&flags != flags {
		return false
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		var file unix.Stat_t
		if unix.Lstat(filepath.Join(path, entry.Name()), &file) != nil || file.Mode&unix.S_IFMT != unix.S_IFREG ||
			file.Mode&07777 != 0400 || file.Uid != 1000 || file.Nlink != 1 || file.Dev != dir.Dev || file.Size < 1 || file.Size > 65536 {
			return false
		}
	}
	return true
}

func brokerAuthority(base string, request brokerRequest, approved func(executionCommand) bool) bool {
	cmd := request.Scope
	if !cmd.valid(cmd.LeaseIssuedAt) || (cmd.Release == nil && cmd.Postgres == nil) {
		return false
	}
	// Absence is also queried before first start. Revoking admission must
	// never prevent the pinned manager from proving or finishing cleanup.
	if request.Action == "absent" {
		return true
	}
	if request.Action != "detach" && request.Action != "prepare" && request.Action != "observe" {
		return false
	}
	raw, err := os.ReadFile(filepath.Join(base, cmd.ExecutionID+".scope"))
	var original executionCommand
	if err != nil || !strictJSON(bytes.NewReader(raw), &original) || !sameExecution(original, cmd) {
		return false
	}
	if request.Action == "detach" {
		return true
	}
	now := time.Now().UnixMilli()
	lease, err := readLease(slotPath(base, cmd))
	if err != nil || !reflect.DeepEqual(lease, cmd) || finished(base, cmd) ||
		lease.Action == "stop" || now >= lease.deadline() || !approved(cmd) {
		return false
	}
	return request.Action == "observe" || (cmd.Action == "start" && cmd.valid(now) && reflect.DeepEqual(original, cmd))
}

// One bounded exchange per pinned manager connection. Only the installed
// provisioner can attest a mount, a running guest or actual detachment.
// Never substitute a journal record for a physical observation.
func brokerExchange(conn *net.UnixConn, manager, provisioner releaseBroker, base string, approved func(executionCommand) bool) {
	defer conn.Close()
	if conn.SetDeadline(time.Now().Add(5*time.Second)) != nil || !manager.trusted(conn) {
		return
	}
	line, err := bufio.NewReaderSize(conn, 8192).ReadSlice('\n')
	var request brokerRequest
	if err != nil || !strictJSON(bytes.NewReader(line), &request) || !brokerAuthority(base, request, approved) {
		return
	}
	deadline := time.Now().Add(brokerTimeout(request.Action, request.Scope))
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	if conn.SetDeadline(deadline) != nil {
		return
	}
	// Persist before sending any request that can deliver inputs. After a
	// lost reply the manager may observe or detach, never repeat preparation.
	if request.Action == "prepare" {
		claim := filepath.Join(base, request.Scope.ExecutionID+".handoff")
		if durableFile(claim, []byte(request.Scope.OperationID)) != nil {
			return
		}
	}
	reply, err := provisioner.call(ctx, request.Action, request.Scope)
	if err != nil || !brokerAuthority(base, request, approved) {
		return
	}
	json.NewEncoder(conn).Encode(reply)
}

func runReleaseBroker() error {
	var review executionApproval
	raw, err := os.ReadFile("/etc/nmt/executions.json")
	if err != nil || !strictJSON(bytes.NewReader(raw), &review) || os.Geteuid() != 0 ||
		!digestPattern.MatchString(review.Provisioner) || review.Provisioner == review.Broker ||
		!digestPattern.MatchString(review.Broker) || binaryPin("/proc/self/exe") != review.Broker {
		return errUnconfirmed
	}
	var dir unix.Stat_t
	if unix.Lstat("/run/nmt", &dir) != nil || dir.Mode&unix.S_IFMT != unix.S_IFDIR || dir.Uid != 0 || dir.Mode&0022 != 0 {
		return errUnconfirmed
	}
	manager := installedBroker()
	if manager.digest != review.Broker {
		return errUnconfirmed
	}
	provisioner := releaseBroker{socket: "/run/nmt/provisioner.sock", digest: review.Provisioner}
	return serveReleaseSocket(manager.socket, func(conn *net.UnixConn) {
		brokerExchange(conn, manager, provisioner, executionBase, review.permits)
	})
}

func serveReleaseSocket(path string, exchange func(*net.UnixConn)) error {
	unix.Umask(0077)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return errUnconfirmed
	}
	defer listener.Close()
	busy := make(chan struct{}, 8)
	for {
		conn, err := listener.AcceptUnix()
		if err != nil {
			return errUnconfirmed
		}
		select {
		case busy <- struct{}{}:
			go func() {
				defer func() { <-busy }()
				exchange(conn)
			}()
		default:
			conn.Close()
		}
	}
}
