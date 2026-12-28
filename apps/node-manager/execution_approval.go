package main

import (
	"slices"
	"strings"
)

type postgresEngine struct {
	Version string `json:"version"`
	Image   string `json:"image"`
}

type executionApproval struct {
	BuilderRoot    string            `json:"builderRootDigest,omitempty"`
	PostgresSource *postgresEngine   `json:"postgresSource,omitempty"`
	PostgresImage  string            `json:"postgresImage,omitempty"`
	Broker         string            `json:"releaseBrokerDigest,omitempty"`
	Provisioner    string            `json:"provisionerDigest,omitempty"`
	Bundle         string            `json:"bundleDigest"`
	Probe          string            `json:"probeDigest"`
	CTR            string            `json:"ctrDigest"`
	Config         string            `json:"configDigest"`
	Passed         []string          `json:"passed"`
	Profiles       []executionLimits `json:"profiles"`
}

func (review executionApproval) permits(cmd executionCommand) bool {
	if cmd.Postgres != nil {
		if !digestPattern.MatchString(review.Broker) {
			return false
		}
		if cmd.Postgres.Version == "18.6" {
			if review.PostgresImage != cmd.Postgres.Image {
				return false
			}
		} else if source := review.PostgresSource; source == nil ||
			!slices.Contains(review.Passed, "P10") || !earlierPostgres.MatchString(source.Version) ||
			source.Version != cmd.Postgres.Version || source.Image != cmd.Postgres.Image ||
			!imagePattern.MatchString(review.PostgresImage) || review.PostgresImage == "sha256:"+strings.Repeat("0", 64) ||
			review.PostgresImage == source.Image || (cmd.Action == "start" && cmd.Postgres.Initialize) {
			return false
		}
		for _, gate := range []string{"P04", "P08", "P09", "P11", "P12", "P13", "P15"} {
			if !slices.Contains(review.Passed, gate) {
				return false
			}
		}
	}
	if cmd.Release != nil {
		if !digestPattern.MatchString(review.Broker) {
			return false
		}
		if cmd.Workload == "build" && (!digestPattern.MatchString(review.BuilderRoot) ||
			!digestPattern.MatchString(review.Provisioner) || review.Provisioner == review.Broker) {
			return false
		}
		for _, gate := range []string{"P04", "P05", "P06", "P13", "P14", "P15"} {
			if !slices.Contains(review.Passed, gate) {
				return false
			}
		}
	}
	if review.Bundle != cmd.BundleDigest || !slices.Contains(review.Profiles, cmd.executionLimits) {
		return false
	}
	for _, gate := range []string{"P02", "P03", "P07"} {
		if !slices.Contains(review.Passed, gate) {
			return false
		}
	}
	return cmd.Workload != "build" || slices.Contains(review.Passed, "P05")
}
