package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

type approvedArtifact struct {
	Kind         string `json:"kind"`
	ID           string `json:"id"`
	DeploymentID int32  `json:"deploymentId"`
}

type targetScope struct {
	TargetID string `json:"targetId"`
	HostID   string `json:"hostId"`
	Apps     []struct {
		ID          int32   `json:"id"`
		Deployments []int32 `json:"deployments"`
	} `json:"apps"`
	Artifacts []approvedArtifact `json:"artifacts"`
}

type approval struct {
	targetScope
	label string
	apps  map[string]bool
	owner map[string]string
	items map[string]approvedArtifact
}

var imageID = regexp.MustCompile("^sha256:[a-f0-9]{64}$")
var deploymentName = regexp.MustCompile("^/(deployment|builder)-([0-9]+)$")
var unverified = errors.New("target cleanup unverified")

// Match the SDK's approvalLabel tuple exactly. Only a daemon administrator
// can authorize this ordered inventory, independently of the console.
func validateApproval(scope targetScope) (approval, error) {
	a := approval{
		targetScope: scope,
		apps:        map[string]bool{},
		owner:       map[string]string{},
		items:       map[string]approvedArtifact{},
	}
	if !uuid.MatchString(scope.TargetID) || scope.HostID == "" || scope.Apps == nil || scope.Artifacts == nil {
		return a, unverified
	}
	apps, artifacts := []any{}, []any{}
	for _, app := range scope.Apps {
		id := strconv.Itoa(int(app.ID))
		if app.ID <= 0 || a.apps[id] || app.Deployments == nil {
			return a, unverified
		}
		a.apps[id] = true
		apps = append(apps, []any{app.ID, app.Deployments})
		for _, deployment := range app.Deployments {
			key := strconv.Itoa(int(deployment))
			if deployment <= 0 || a.owner[key] != "" {
				return a, unverified
			}
			a.owner[key] = id
		}
	}
	for _, item := range scope.Artifacts {
		valid := (item.Kind == "image" && imageID.MatchString(item.ID)) ||
			((item.Kind == "runtime" || item.Kind == "builder") && containerID.MatchString(item.ID))
		if !valid || a.owner[strconv.Itoa(int(item.DeploymentID))] == "" || a.items[item.ID].ID != "" {
			return a, unverified
		}
		a.items[item.ID] = item
		artifacts = append(artifacts, []any{item.Kind, item.ID, item.DeploymentID})
	}
	data, err := json.Marshal([]any{scope.HostID, apps, artifacts})
	if err != nil {
		return a, err
	}
	a.label = fmt.Sprintf("nmt.disposable-target.%s=%x", scope.TargetID, sha256.Sum256(data))
	return a, nil
}

func (a approval) verify(ctx context.Context, client *http.Client) bool {
	var info daemonInfo
	return dockerRead(client, ctx, "/info", &info) == nil && info.ID == a.HostID && slices.Contains(info.Labels, a.label)
}

func (a approval) owns(item approvedArtifact, labels map[string]string) bool {
	deployment := strconv.Itoa(int(item.DeploymentID))
	app, present := labels["nmt.app-id"]
	return labels["nmt.artifact"] == item.Kind && labels["nmt.deployment-id"] == deployment &&
		(app == a.owner[deployment] || !present && item.Kind != "runtime")
}

type inventoryReport struct {
	TargetID   string   `json:"targetId"`
	HostID     string   `json:"hostId"`
	Remaining  []string `json:"remaining"`
	Containers int      `json:"retainedContainers"`
	Volumes    int      `json:"retainedVolumes"`
}

func (a approval) inventory(ctx context.Context, client *http.Client) (inventoryReport, error) {
	var containers, images []retirementContainer
	var response struct{ Volumes json.RawMessage }
	var volumes []struct{ Name string }
	report := inventoryReport{TargetID: a.TargetID, HostID: a.HostID, Remaining: []string{}}
	if !a.verify(ctx, client) ||
		dockerRead(client, ctx, "/containers/json?all=true", &containers) != nil || containers == nil ||
		dockerRead(client, ctx, "/images/json?all=true", &images) != nil || images == nil ||
		dockerRead(client, ctx, "/volumes", &response) != nil ||
		json.Unmarshal(response.Volumes, &volumes) != nil {
		return report, unverified
	}
	for _, volume := range volumes {
		if volume.Name == "" {
			return report, unverified
		}
	}
	report.Volumes = len(volumes)
	report.Containers = len(containers)
	found := map[string]bool{}
	for i, entry := range append(containers, images...) {
		if i < len(containers) {
			if !containerID.MatchString(entry.ID) || entry.Names == nil {
				return report, unverified
			}
		} else if !imageID.MatchString(entry.ID) {
			return report, unverified
		}
		if item, ok := a.items[entry.ID]; ok {
			if !a.owns(item, entry.Labels) || found[entry.ID] {
				return report, unverified
			}
			found[entry.ID] = true
			if item.Kind != "image" {
				report.Containers--
			}
			continue
		}
		if a.owner[entry.Labels["nmt.deployment-id"]] != "" || a.apps[entry.Labels["nmt.app-id"]] {
			return report, unverified
		}
		for _, name := range entry.Names {
			match := deploymentName.FindStringSubmatch(name)
			if match != nil && a.owner[match[2]] != "" {
				return report, unverified
			}
		}
	}
	for _, item := range a.Artifacts {
		if found[item.ID] {
			report.Remaining = append(report.Remaining, item.ID)
		}
	}
	return report, nil
}

func (a approval) remove(ctx context.Context, client *http.Client, item approvedArtifact) error {
	path := "/containers/" + item.ID
	flags := "?force=true&v=false"
	if item.Kind == "image" {
		path = "/images/" + item.ID
		flags = "?force=false&noprune=true"
	}
	var details struct {
		ID       string `json:"Id"`
		Config   struct{ Labels map[string]string }
		RepoTags []string
	}
	if !a.verify(ctx, client) ||
		dockerRead(client, ctx, path+"/json", &details) != nil ||
		details.ID != item.ID || !a.owns(item, details.Config.Labels) {
		return unverified
	}
	if item.Kind == "image" {
		tag := regexp.MustCompile(fmt.Sprintf("^ghcr\\.io/[^/]+/%d:%d$", item.DeploymentID, item.DeploymentID))
		for _, name := range details.RepoTags {
			if !tag.MatchString(name) {
				return nil
			}
		}
	}
	// Only the final inventory can confirm absence after a lost response.
	res, err := dockerRequestWithClient(client, ctx, "DELETE", path+flags)
	if err == nil {
		res.Body.Close()
	}
	return nil
}

func initializationHandler(client *http.Client, remove bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
		defer cancel()
		var scope targetScope
		if !strictJSON(c.Request.Body, &scope) {
			c.Status(409)
			return
		}
		a, err := validateApproval(scope)
		if err != nil {
			c.Status(409)
			return
		}
		report, err := a.inventory(ctx, client)
		if err == nil && remove {
			for _, kind := range []string{"runtime", "builder", "image"} {
				for _, id := range report.Remaining {
					item := a.items[id]
					if item.Kind == kind && a.remove(ctx, client, item) != nil {
						c.Status(409)
						return
					}
				}
			}
			report, err = a.inventory(ctx, client)
		}
		if err != nil {
			c.Status(409)
			return
		}
		c.JSON(200, report)
	}
}
