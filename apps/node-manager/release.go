package main

import (
	"encoding/base64"
	"regexp"
	"strings"
	"time"
)

type releaseScope struct {
	ID            string `json:"id"`
	RepoID        int64  `json:"repoId"`
	Commit        string `json:"commit"`
	SourceDigest  string `json:"sourceDigest"`
	ArchiveLimit  int64  `json:"archiveLimit"`
	UnpackedLimit int64  `json:"unpackedLimit"`
	Image         string `json:"image,omitempty"`
	Slot          string `json:"slot,omitempty"`
	Port          int64  `json:"port,omitempty"`
}
type publication struct {
	Image     string `json:"image"`
	Bytes     int64  `json:"bytes"`
	Unpacked  int64  `json:"unpacked"`
	Signature string `json:"signature"`
}

var imagePattern = regexp.MustCompile("^sha256:[0-9a-f]{64}$")
var earlierPostgres = regexp.MustCompile(`^18\.[0-5]$`)
var commitPattern = regexp.MustCompile("^[0-9a-f]{40}$")

func (output publication) valid(cmd executionCommand) bool {
	sig, err := base64.RawURLEncoding.Strict().DecodeString(output.Signature)
	return cmd.Workload == "build" && cmd.Release != nil && imagePattern.MatchString(output.Image) &&
		output.Bytes > 0 && output.Bytes <= cmd.Release.ArchiveLimit &&
		output.Unpacked > 0 && output.Unpacked <= cmd.Release.UnpackedLimit && err == nil && len(sig) == 64
}

// Independent catalog bounds. Operator approval must still cover the exact
// workload, host allocation, pinned guest and all required evidence.
func (cmd executionCommand) validPayload() bool {
	release := cmd.Release
	duration := cmd.ExpiresAt - cmd.IssuedAt
	if cmd.Postgres != nil || cmd.Workload == "database" {
		pg := cmd.Postgres
		start := time.UnixMilli(cmd.IssuedAt).UTC()
		end := time.Date(start.Year(), start.Month()+1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
		if pg == nil {
			return false
		}
		// Control messages retain the original initialization bit, even
		// when the writer was provisioned before this catalog revision.
		retained := earlierPostgres.MatchString(pg.Version) && (cmd.Action != "start" || !pg.Initialize)
		return release == nil && cmd.Workload == "database" && (pg.Version == "18.6" || retained) &&
			imagePattern.MatchString(pg.Image) && pg.Image != "sha256:"+strings.Repeat("0", 64) &&
			pg.Protected >= 2<<30 && cmd.ExpiresAt < end
	}
	if release == nil {
		return duration <= 120000
	}
	if !uuid.MatchString(release.ID) || release.RepoID <= 0 || !commitPattern.MatchString(release.Commit) ||
		release.Commit == strings.Repeat("0", 40) || !digestPattern.MatchString(release.SourceDigest) {
		return false
	}
	var cpu, memory, scratch, seconds int64
	switch {
	case release.ArchiveLimit == 1000000000 && release.UnpackedLimit == 2000000000:
		cpu, memory, scratch, seconds = 1000, 2000000000, 2000000000, 600
	case release.ArchiveLimit == 4000000000 && release.UnpackedLimit == 8000000000:
		cpu, memory, scratch, seconds = 2000, 4000000000, 10000000000, 1200
	case release.ArchiveLimit == 8000000000 && release.UnpackedLimit == 20000000000:
		cpu, memory, scratch, seconds = 4000, 8000000000, 20000000000, 2700
	default:
		return false
	}
	if cmd.Workload == "build" {
		return release.ID == cmd.RequestID && release.Image == "" && release.Port == 0 && release.Slot == "" &&
			cmd.CPU == cpu && cmd.Memory == memory && cmd.Storage == scratch && duration == seconds*1000
	}
	if cmd.taskWorkload() {
		timeout := map[int64]int64{1000000000: 900, 4000000000: 7200, 8000000000: 86400}[release.ArchiveLimit]
		if cmd.Workload == "customer-hook-attempt" {
			timeout = map[int64]int64{1000000000: 30, 4000000000: 60, 8000000000: 300}[release.ArchiveLimit]
		}
		start := time.UnixMilli(cmd.IssuedAt).UTC()
		end := time.Date(start.Year(), start.Month()+1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
		return release.ID != cmd.RequestID && imagePattern.MatchString(release.Image) &&
			release.Image != "sha256:"+strings.Repeat("0", 64) && release.Port == 0 &&
			release.Slot == "" && duration <= timeout*1000 && cmd.ExpiresAt < end
	}
	if release.Slot != "" && release.Slot != "a" && release.Slot != "b" {
		return false
	}
	if release.Port < 1024 || release.Port > 65535 {
		return false
	}
	start := time.UnixMilli(cmd.IssuedAt).UTC()
	end := time.Date(start.Year(), start.Month()+1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	return (cmd.Workload == "frontend" || cmd.Workload == "backend") && release.ID != cmd.RequestID && imagePattern.MatchString(release.Image) && cmd.ExpiresAt < end
}
