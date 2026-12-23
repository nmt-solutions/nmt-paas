package main

import "slices"

type executionApproval struct {
	PostgresImage string            `json:"postgresImage,omitempty"`
	Broker        string            `json:"releaseBrokerDigest,omitempty"`
	Bundle        string            `json:"bundleDigest"`
	Probe         string            `json:"probeDigest"`
	CTR           string            `json:"ctrDigest"`
	Config        string            `json:"configDigest"`
	Passed        []string          `json:"passed"`
	Profiles      []executionLimits `json:"profiles"`
}

func (review executionApproval) permits(cmd executionCommand) bool {
	if cmd.Postgres != nil {
		if review.PostgresImage != cmd.Postgres.Image || !digestPattern.MatchString(review.Broker) {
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
