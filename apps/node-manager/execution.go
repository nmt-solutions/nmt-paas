package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"github.com/gin-gonic/gin"
)

var digestPattern = regexp.MustCompile("^[0-9a-f]{64}$")
var errUnconfirmed = errors.New("execution unconfirmed")

type executionLimits struct {
	Workload   string `json:"workload"`
	CPU        int64  `json:"cpuMillicores"`
	Memory     int64  `json:"memoryBytes"`
	Storage    int64  `json:"storageBytes"`
	HostCPU    int64  `json:"hostCpuMillicores"`
	HostMemory int64  `json:"hostMemoryBytes"`
	Filesystem int64  `json:"filesystemBytes"`
	Pids       int64  `json:"maxPids"`
	Files      int64  `json:"maxOpenFiles"`
	LogRate    int64  `json:"logRate"`
	LogBytes   int64  `json:"logBytes"`
}

type postgresScope struct {
	Version    string `json:"version"`
	Image      string `json:"image"`
	Initialize bool   `json:"initialize"`
	Protected  int64  `json:"protectedBytes"`
}

type executionCommand struct {
	Postgres       *postgresScope `json:"postgres,omitempty"`
	Release        *releaseScope  `json:"release,omitempty"`
	Action         string         `json:"action"`
	OperationID    string         `json:"operationId"`
	NodeID         string         `json:"nodeId"`
	OperatorID     string         `json:"operatorId"`
	HostID         string         `json:"hostId"`
	BundleDigest   string         `json:"bundleDigest"`
	OwnerID        string         `json:"ownerId"`
	ProjectID      int64          `json:"projectId"`
	ServiceID      string         `json:"serviceId"`
	EnvironmentID  string         `json:"environmentId"`
	RequestID      string         `json:"requestId"`
	ExecutionID    string         `json:"executionId"`
	VolumeID       string         `json:"volumeId"`
	Generation     int64          `json:"generation"`
	Sequence       int64          `json:"sequence"`
	LeaseIssuedAt  int64          `json:"leaseIssuedAt"`
	LeaseExpiresAt int64          `json:"leaseExpiresAt"`
	IssuedAt       int64          `json:"issuedAt"`
	ExpiresAt      int64          `json:"expiresAt"`
	TaskGraceUntil int64          `json:"taskGraceUntil,omitempty"`
	executionLimits
}

type postgresQuota struct {
	ProjectBytes int64 `json:"projectBytes"`
	VolumeBytes  int64 `json:"volumeBytes"`
}

func (q *postgresQuota) covers(cmd executionCommand) bool {
	if cmd.Postgres == nil {
		return q == nil
	}
	// A final partial PostgreSQL page and project metadata must fit in
	// the filesystem overhead, outside the protected recovery budget.
	pages := (cmd.Storage + 8191) / 8192
	return q != nil && q.ProjectBytes >= pages*8192 &&
		q.ProjectBytes%4096 == 0 && q.VolumeBytes%4096 == 0 &&
		q.VolumeBytes <= cmd.Storage+cmd.Postgres.Protected+cmd.Filesystem/2 &&
		q.VolumeBytes >= q.ProjectBytes && q.VolumeBytes-q.ProjectBytes >= cmd.Postgres.Protected
}

type observation struct {
	PostgresQuota    *postgresQuota `json:"postgresQuota,omitempty"`
	RunningMs        *int64         `json:"runningMs,omitempty"`
	RetainedVolumeID string         `json:"retainedVolumeId,omitempty"`
	Stage            string         `json:"stage,omitempty"`
	Image            string         `json:"image,omitempty"`
	Publication      *publication   `json:"publication,omitempty"`
	State            string         `json:"state"`
	BootID           string         `json:"bootId,omitempty"`
	CredentialID     string         `json:"credentialId,omitempty"`
	Cleaned          bool           `json:"cleaned,omitempty"`
}

const serviceStopGrace = 30 * time.Second
const taskCancellationGrace = 30 * time.Second
const cleanupTimeout = 30 * time.Second

func (cmd executionCommand) taskWorkload() bool {
	return cmd.Workload == "task-attempt" || cmd.Workload == "customer-hook-attempt"
}

func (cmd executionCommand) isService() bool {
	return cmd.Postgres != nil || (cmd.Release != nil && cmd.Release.Image != "" && !cmd.taskWorkload())
}

func (cmd executionCommand) metered() bool {
	return cmd.Postgres != nil || cmd.Release != nil
}

func (cmd executionCommand) stopGraceAt(now int64) time.Duration {
	if cmd.taskWorkload() {
		// A delayed control message or a second cleanup attempt gets only
		// the remaining grace. The original lease and run deadline still win.
		end := min(cmd.ExpiresAt, cmd.LeaseExpiresAt)
		if cmd.TaskGraceUntil != 0 {
			end = min(end, cmd.TaskGraceUntil)
		}
		remaining := min(taskCancellationGrace.Milliseconds(), max(0, end-now))
		return time.Duration(remaining) * time.Millisecond
	}
	if cmd.Postgres != nil {
		return 60 * time.Second
	}
	return serviceStopGrace
}

func (cmd executionCommand) commandTimeoutAt(now int64) time.Duration {
	if cmd.Action == "stop" && cmd.metered() && cmd.Workload != "build" {
		return cmd.stopGraceAt(now) + cleanupTimeout
	}
	return cleanupTimeout
}

func (cmd executionCommand) valid(now int64) bool {
	if cmd.TaskGraceUntil != 0 && (!cmd.taskWorkload() || cmd.Action != "stop" || !cmd.metered() ||
		cmd.TaskGraceUntil < cmd.IssuedAt || cmd.TaskGraceUntil > min(cmd.ExpiresAt, cmd.LeaseExpiresAt)) {
		return false
	}
	ids := map[string]bool{}
	for _, id := range []string{cmd.OperationID, cmd.NodeID, cmd.ServiceID, cmd.EnvironmentID, cmd.RequestID, cmd.ExecutionID, cmd.VolumeID} {
		if !uuid.MatchString(id) || ids[id] {
			return false
		}
		ids[id] = true
	}
	lease := int64(300000)
	if cmd.Release != nil && cmd.Release.Slot != "" && cmd.LeaseIssuedAt == cmd.IssuedAt {
		lease = 180000
	}
	if cmd.Generation <= 0 || cmd.Sequence <= 0 || cmd.LeaseIssuedAt < cmd.IssuedAt ||
		cmd.LeaseIssuedAt >= cmd.ExpiresAt || cmd.LeaseExpiresAt-cmd.LeaseIssuedAt != lease {
		return false
	}
	switch cmd.Action {
	case "start":
		if cmd.Sequence != 1 || cmd.LeaseIssuedAt != cmd.IssuedAt || cmd.IssuedAt > now+2000 || cmd.IssuedAt < now-15000 || cmd.ExpiresAt <= now {
			return false
		}
	case "renew":
		if cmd.LeaseIssuedAt > now+2000 || cmd.LeaseIssuedAt < now-15000 || now >= cmd.ExpiresAt {
			return false
		}
	case "heartbeat", "inspect", "stop":
	default:
		return false
	}
	if cmd.IssuedAt <= 0 || cmd.ExpiresAt <= cmd.IssuedAt || !cmd.validPayload() {
		return false
	}
	validResources := cmd.CPU >= 500 && cmd.CPU <= 4000 && cmd.Memory >= 256000000 && cmd.Memory <= 8000000000 &&
		cmd.Storage >= 256000000 && cmd.Storage <= 20000000000 && cmd.HostMemory <= 128<<30
	switch cmd.Workload {
	case "database":
		validResources = (cmd.CPU == 250 || cmd.CPU == 500 || (cmd.CPU >= 1000 && cmd.CPU <= 16000 && cmd.CPU%1000 == 0) ||
			(cmd.CPU >= 18000 && cmd.CPU <= 56000 && cmd.CPU%2000 == 0)) &&
			cmd.Memory == cmd.CPU*4000000 && cmd.Storage >= 1000000000 && cmd.Storage <= 200000000000 && cmd.HostMemory <= 256<<30
	case "frontend", "backend", "build", "task-attempt", "customer-hook-attempt":
	default:
		return false
	}
	return cmd.OwnerID != "" && len(cmd.OwnerID) <= 128 && cmd.OperatorID != "" && cmd.ProjectID > 0 &&
		digestPattern.MatchString(cmd.HostID) && digestPattern.MatchString(cmd.BundleDigest) &&
		validResources &&
		cmd.HostCPU >= cmd.CPU+250 && cmd.HostCPU <= 64000 && cmd.HostMemory >= cmd.Memory+(1<<30) && cmd.Filesystem >= 64<<20 && cmd.Filesystem <= 4<<30 &&
		cmd.Pids > 0 && cmd.Pids <= 512 && cmd.Files > 0 && cmd.Files <= 8192 &&
		cmd.LogBytes > 0 && cmd.LogBytes <= 250000000 && cmd.LogRate > 0 && cmd.LogRate <= 1000000
}

func executionHandler(
	identity func() (preflightIdentity, error),
	execute func(context.Context, executionCommand) (observation, error),
) gin.HandlerFunc {
	busy := make(chan struct{}, 8)
	return func(c *gin.Context) {
		var cmd executionCommand
		if !strictJSON(c.Request.Body, &cmd) || !cmd.valid(time.Now().UnixMilli()) {
			c.Status(403)
			return
		}
		node, err := identity()
		if err != nil || node.NodeID != cmd.NodeID || node.OwnerID != cmd.OperatorID ||
			node.HostID != cmd.HostID || len(node.Key) != ed25519.PrivateKeySize {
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
		// A dropped management connection must not interrupt a local stop.
		ctx, cancel := context.WithTimeout(context.Background(), cmd.commandTimeoutAt(time.Now().UnixMilli()))
		defer cancel()
		result, err := execute(ctx, cmd)
		if err != nil || (result.State == "running" && !result.PostgresQuota.covers(cmd)) {
			c.Status(503)
			return
		}
		report, err := json.Marshal(gin.H{"scope": cmd, "observation": result})
		if err != nil {
			c.Status(503)
			return
		}
		signature := ed25519.Sign(node.Key, append([]byte("nmt-execution-v1\n"), report...))
		c.JSON(200, gin.H{"report": string(report), "signature": base64.RawURLEncoding.EncodeToString(signature)})
	}
}
