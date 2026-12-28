//go:build linux && amd64

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"os"
	"reflect"
	"strconv"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Fixed local provisioning boundary. The broker presents a reviewed root,
// quota and network attachment, watches the independent local lease and
// transfers content to/from management. It cannot select the runtime or spec.
type releaseBroker struct {
	socket string
	digest string
}

// A cold copy of the builder and allocation of a 20 GB disk can take
// longer than an observation. Start still has to fit the 15s freshness
// window and pass a second, live authority check before boot.
func brokerTimeout(action string, cmd executionCommand) time.Duration {
	if action == "prepare" && cmd.Workload == "build" {
		return 12 * time.Second
	}
	return 5 * time.Second
}

// systemd measures RuntimeMaxSec from activation, not from the renewal.
// Keep this independent cutoff even if both the broker and manager die.
// A host unable to adjust its transient unit cannot renew an execution.
func renewUnit(ctx context.Context, cmd executionCommand) bool {
	if ctx.Err() != nil || (cmd.Release == nil && cmd.Postgres == nil) || cmd.Action != "renew" ||
		unitProperty(ctx, cmd, "Description") != "NMT check "+cmd.VolumeID {
		return false
	}
	started, err := strconv.ParseInt(unitProperty(ctx, cmd, "ActiveEnterTimestampMonotonic"), 10, 64)
	if err != nil || started <= 0 {
		return false
	}
	var now unix.Timespec
	if unix.ClockGettime(unix.CLOCK_MONOTONIC, &now) != nil {
		return false
	}
	elapsed := now.Nano()/1000 - started
	remaining := cmd.deadline() - time.Now().UnixMilli() - 2000
	if elapsed < 0 || remaining < 1000 {
		return false
	}
	duration := elapsed/1000 + remaining
	return local(ctx, "/usr/bin/systemctl", "set-property", "--runtime", unit(cmd), "RuntimeMaxSec="+decimal(duration)+"ms") == nil
}

type brokerRequest struct {
	Action string           `json:"action"`
	Scope  executionCommand `json:"scope"`
}

type brokerReply struct {
	Protected      int64            `json:"protectedBytes,omitempty"`
	Exclusive      bool             `json:"exclusive,omitempty"`
	VolumeID       string           `json:"volumeId,omitempty"`
	Retained       bool             `json:"retained,omitempty"`
	Action         string           `json:"action"`
	Scope          executionCommand `json:"scope"`
	State          string           `json:"state"`
	Quota          int64            `json:"quotaBytes,omitempty"`
	Network        string           `json:"network,omitempty"`
	Inputs         string           `json:"inputs,omitempty"`
	Rootless       bool             `json:"rootless,omitempty"`
	ProcessSandbox bool             `json:"processSandbox,omitempty"`
	BuildKit       string           `json:"buildKit,omitempty"`
	SourceDigest   string           `json:"sourceDigest,omitempty"`
	Image          string           `json:"image,omitempty"`
	Lease          int64            `json:"leaseDeadline,omitempty"`
	Guest          *observation     `json:"guest,omitempty"`
}

func binaryPin(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, f); err != nil {
		return ""
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func (b releaseBroker) trusted(conn *net.UnixConn) bool {
	raw, err := conn.SyscallConn()
	if err != nil || !digestPattern.MatchString(b.digest) {
		return false
	}
	var peer *syscall.Ucred
	err = raw.Control(func(fd uintptr) {
		peer, _ = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	return err == nil && peer != nil && peer.Pid > 1 && peer.Uid == uint32(os.Geteuid()) &&
		binaryPin("/proc/"+strconv.Itoa(int(peer.Pid))+"/exe") == b.digest
}

func (b releaseBroker) call(ctx context.Context, action string, cmd executionCommand) (brokerReply, error) {
	var empty brokerReply
	if cmd.Release == nil && cmd.Postgres == nil {
		return empty, errUnconfirmed
	}
	bounded, cancel := context.WithTimeout(ctx, brokerTimeout(action, cmd))
	defer cancel()
	conn, err := new(net.Dialer).DialContext(bounded, "unix", b.socket)
	if err != nil {
		return empty, errUnconfirmed
	}
	defer conn.Close()
	deadline, _ := bounded.Deadline()
	if conn.SetDeadline(deadline) != nil || !b.trusted(conn.(*net.UnixConn)) {
		return empty, errUnconfirmed
	}
	if json.NewEncoder(conn).Encode(brokerRequest{action, cmd}) != nil {
		return empty, errUnconfirmed
	}
	line, err := bufio.NewReaderSize(conn, 8192).ReadSlice('\n')
	var reply brokerReply
	if err != nil || !strictJSON(bytes.NewReader(line), &reply) || reply.Action != action || !reflect.DeepEqual(reply.Scope, cmd) {
		return empty, errUnconfirmed
	}
	if cmd.isService() && reply.VolumeID != cmd.VolumeID {
		return empty, errUnconfirmed
	}
	if cmd.taskWorkload() && (reply.Retained || reply.VolumeID != "") {
		return empty, errUnconfirmed
	}
	if action == "absent" || action == "detach" {
		// Absence refers to this guest's attachment. The service volume
		// must still exist independently of the per-execution scratch disk.
		if cmd.isService() && !reply.Retained {
			return empty, errUnconfirmed
		}
		if reply.State != "absent" || reply.Inputs != "" || reply.Guest != nil {
			return empty, errUnconfirmed
		}
		return reply, nil
	}
	var image string
	if cmd.Postgres != nil {
		if !reply.Exclusive || reply.Protected != cmd.Postgres.Protected || reply.SourceDigest != "" {
			return empty, errUnconfirmed
		}
		image = cmd.Postgres.Image
	} else {
		if reply.SourceDigest != cmd.Release.SourceDigest {
			return empty, errUnconfirmed
		}
		image = cmd.Release.Image
	}
	if reply.Quota != cmd.Storage || reply.Lease != cmd.deadline() || time.Now().UnixMilli() >= reply.Lease {
		return empty, errUnconfirmed
	}
	if reply.Inputs != guestConsumer(cmd) {
		return empty, errUnconfirmed
	}
	if cmd.Workload == "build" {
		if reply.Network != "offline" || !reply.Rootless || !reply.ProcessSandbox || reply.BuildKit != "0.34.2" || reply.Image != "" {
			return empty, errUnconfirmed
		}
	} else if cmd.taskWorkload() {
		if reply.Image != image || reply.Network != "offline" {
			return empty, errUnconfirmed
		}
	} else if reply.Image != image || reply.Network != "private" {
		return empty, errUnconfirmed
	}
	if action == "prepare" && reply.State == "prepared" {
		return reply, nil
	}
	if action != "observe" || reply.Guest == nil || reply.State != "observed" {
		return empty, errUnconfirmed
	}
	result := reply.Guest
	if result.State == "stopped" && result.Publication != nil && result.Publication.valid(cmd) {
		return reply, nil
	}
	if result.State != "running" || result.Cleaned || result.Publication != nil ||
		!uuid.MatchString(result.BootID) || result.BootID == contents("/proc/sys/kernel/random/boot_id") || !digestPattern.MatchString(result.CredentialID) || result.Image != image {
		return empty, errUnconfirmed
	}
	if cmd.Workload == "build" {
		if result.Stage != "solving" && result.Stage != "exporting" && result.Stage != "publishing" {
			return empty, errUnconfirmed
		}
	} else if result.Stage != "ready" && (cmd.taskWorkload() || result.Stage != "starting") {
		return empty, errUnconfirmed
	}
	return reply, nil
}

func installedBroker() releaseBroker {
	var review executionApproval
	raw, err := os.ReadFile("/etc/nmt/executions.json")
	if err != nil || !strictJSON(bytes.NewReader(raw), &review) {
		return releaseBroker{}
	}
	return releaseBroker{socket: "/run/nmt/release-broker.sock", digest: review.Broker}
}

func prepareRelease(ctx context.Context, fs string, cmd executionCommand) error {
	if _, err := installedBroker().call(ctx, "prepare", cmd); err != nil {
		return err
	}
	spec := checkSpec(fs, cmd)
	type obj = map[string]any
	process := spec["process"].(obj)
	mounts := spec["mounts"].([]obj)
	// Retain the same private namespaces, cgroups, rlimits and read-only root.
	// No user-controlled mount source, device or OCI option is accepted.
	volume := mounts[len(mounts)-1]
	volume["destination"] = "/data"
	process["args"] = []string{"/nmt/entry"}
	if guestConsumer(cmd) != "" {
		// The reviewed provisioner seals a per-execution tmpfs before
		// acknowledging prepare. Never put values in the OCI configuration.
		path := fs + "/inputs"
		if !sealedInputs(path) {
			return errUnconfirmed
		}
		mounts = append(mounts, obj{"destination": "/run/nmt-secrets", "type": "bind", "source": path,
			"options": []string{"bind", "ro", "nodev", "nosuid", "noexec"}})
		spec["mounts"] = mounts
	}
	if cmd.taskWorkload() {
		// The private broker supplies one assignment after a signed running
		// observation. Only scratch is writable. No app port or service data.
		if err := os.Mkdir(fs+"/task", 0755); err != nil {
			return err
		}
		process["cwd"] = "/app"
		process["args"] = []string{"/usr/local/bin/node", "/app/node_modules/@nmt/jobs/dist/execute.js"}
		process["env"] = []string{}
		volume["destination"] = "/scratch"
		spec["mounts"] = append(mounts, obj{"destination": "/run/nmt-task", "type": "bind", "source": fs + "/task",
			"options": []string{"bind", "ro", "nodev", "nosuid", "noexec"}})
	} else if cmd.Workload == "build" {
		volume["destination"] = "/scratch"
		volume["options"] = []string{"bind", "rw", "nodev", "nosuid"}
		process["args"] = []string{"/nmt/build", decimal(cmd.ExpiresAt), decimal(cmd.Release.ArchiveLimit)}
		process["env"] = []string{"GOMAXPROCS=2"}
		// Only the immutable builder image has UID/GID mapping helpers.
		// The host copy lives on a nosuid mount.
		process["noNewPrivileges"] = false
		process["capabilities"].(obj)["bounding"] = []string{"CAP_SETUID", "CAP_SETGID"}
		mounts[0]["options"] = []string{"nosuid", "nodev", "noexec"}
		spec["mounts"] = append(mounts,
			obj{"destination": "/dev/pts", "type": "devpts", "source": "devpts",
				"options": []string{"nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"}},
			obj{"destination": "/dev/shm", "type": "tmpfs", "source": "shm",
				"options": []string{"nosuid", "nodev", "noexec", "mode=1777", "size=16m"}},
			obj{"destination": "/tmp", "type": "tmpfs", "source": "tmpfs",
				"options": []string{"nosuid", "nodev", "mode=1777", "size=64m"}},
			obj{"destination": "/run/buildkit", "type": "tmpfs", "source": "tmpfs",
				"options": []string{"nosuid", "nodev", "noexec", "mode=700", "uid=1000", "gid=1000", "size=4m"}},
			obj{"destination": "/scratch/worker", "type": "tmpfs", "source": "tmpfs",
				"options": []string{"nosuid", "nodev", "mode=700", "uid=1000", "gid=1000", "size=1300m"}},
			obj{"destination": "/context", "type": "bind", "source": fs + "/context",
				"options": []string{"bind", "ro", "nodev", "nosuid", "noexec"}},
			obj{"destination": "/run/nmt-build", "type": "bind", "source": fs + "/secrets",
				"options": []string{"bind", "ro", "nodev", "nosuid", "noexec"}})
	} else {
		// Never let the service write into the disposable execution disk
		// when the dedicated data mount is missing or a symlink.
		var root, data syscall.Stat_t
		if syscall.Stat(fs, &root) != nil || syscall.Lstat(fs+"/data", &data) != nil ||
			data.Mode&syscall.S_IFMT != syscall.S_IFDIR || data.Dev == root.Dev {
			return errUnconfirmed
		}
		if cmd.Postgres != nil {
			quota, err := inspectPostgresQuota(fs+"/data", cmd, true)
			if err != nil {
				return err
			}
			// Let the filesystem return a quota error before a single file
			// can hit RLIMIT_FSIZE and signal a PostgreSQL backend.
			for _, limit := range process["rlimits"].([]obj) {
				if limit["type"] == "RLIMIT_FSIZE" {
					limit["soft"] = quota.VolumeBytes
					limit["hard"] = quota.VolumeBytes
				}
			}
			// The broker prepares the owned cluster and private TLS material
			// inside the volume. Never invoke the image's default init script.
			args := []string{
				"/usr/lib/postgresql/18/bin/postgres", "-D", "/data/pgdata",
				"-c", "ssl=on", "-c", "password_encryption=scram-sha-256",
				"-c", "unix_socket_directories=", "-c", "port=5432",
				"-c", "fsync=on", "-c", "full_page_writes=on", "-c", "synchronous_commit=on",
				"-c", "wal_level=replica", "-c", "min_wal_size=80MB", "-c", "max_wal_size=256MB",
				"-c", "temp_file_limit=64MB", "-c", "max_parallel_workers_per_gather=0",
				"-c", "log_statement=none", "-c", "log_min_error_statement=panic",
				"-c", "log_parameter_max_length=0", "-c", "log_parameter_max_length_on_error=0",
			}
			if cmd.CPU == 250 {
				args = append(args,
					"-c", "shared_buffers=128MB", "-c", "work_mem=1MB",
					"-c", "maintenance_work_mem=32MB", "-c", "autovacuum_work_mem=32MB",
					"-c", "autovacuum_max_workers=1", "-c", "max_connections=32",
					"-c", "superuser_reserved_connections=3", "-c", "reserved_connections=5")
			}
			process["args"] = args
			process["env"] = []string{}
		} else {
			process["env"] = []string{"PORT=" + decimal(cmd.Release.Port)}
		}
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		return err
	}
	return durableFile(fs+"/spec.json", raw)
}
