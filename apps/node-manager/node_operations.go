package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

var containerID = regexp.MustCompile("^[a-f0-9]{64}$")
var uuid = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")

type runtimeCommand struct {
	OperationID  string `json:"operationId"`
	TargetID     string `json:"targetId"`
	HostID       string `json:"hostId"`
	RuntimeID    string `json:"runtimeId"`
	OwnerID      string `json:"ownerId"`
	AppID        int32  `json:"appId"`
	DeploymentID int32  `json:"deploymentId"`
	Action       string `json:"action"`
}

type daemonInfo struct {
	ID     string
	Labels []string
}

type containerDetails struct {
	ID     string `json:"Id"`
	Name   string
	Config struct{ Labels map[string]string }
	State  struct {
		Running *bool
		Status  string
	}
	Mounts     []json.RawMessage
	HostConfig struct {
		Privileged     *bool
		Runtime        string
		NetworkMode    string
		Devices        json.RawMessage
		DeviceRequests json.RawMessage
	}
}

// Disallow unknown fields, aliases and trailing JSON. A signed request is
// never a Docker request body, even for a pre-provisioned runtime.
func strictJSON(reader io.Reader, target any) bool {
	body, err := io.ReadAll(reader)
	if err != nil {
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		return false
	}
	// Go's decoder accepts case-insensitive keys. Check exact wire names too.
	var provided, expected map[string]any
	canonical, err := json.Marshal(target)
	if err != nil ||
		json.Unmarshal(body, &provided) != nil ||
		json.Unmarshal(canonical, &expected) != nil ||
		len(provided) != len(expected) {
		return false
	}
	for key := range provided {
		if _, ok := expected[key]; !ok {
			return false
		}
	}
	return true
}

func dockerRead(client *http.Client, ctx context.Context, path string, target any) error {
	res, err := dockerRequestWithClient(client, ctx, "GET", path)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("inspection unavailable")
	}
	const limit = 8 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(body) > limit {
		return errors.New("incomplete inspection")
	}
	return json.Unmarshal(body, target)
}

// Docker uses both null and empty lists for unused devices. An absent
// field cannot establish that no host devices were attached.
func noDevices(field json.RawMessage) bool {
	var values []json.RawMessage
	return json.Unmarshal(field, &values) == nil && len(values) == 0
}

func inspectTestRuntime(client *http.Client, ctx context.Context, cmd runtimeCommand) string {
	var info daemonInfo
	if dockerRead(client, ctx, "/info", &info) != nil {
		return "unknown"
	}
	approval := "nmt.test-runtime." + cmd.TargetID + "=" + cmd.RuntimeID
	if info.ID != cmd.HostID || !slices.Contains(info.Labels, approval) {
		return "denied"
	}
	var item containerDetails
	if dockerRead(client, ctx, "/containers/"+cmd.RuntimeID+"/json", &item) != nil {
		return "unknown"
	}
	labels := item.Config.Labels
	if item.ID != cmd.RuntimeID ||
		labels["nmt.artifact"] != "runtime" ||
		labels["nmt.owner-id"] != cmd.OwnerID ||
		labels["nmt.app-id"] != strconv.Itoa(int(cmd.AppID)) ||
		labels["nmt.deployment-id"] != strconv.Itoa(int(cmd.DeploymentID)) {
		return "denied"
	}
	host := item.HostConfig
	if host.Privileged == nil || *host.Privileged ||
		host.Runtime != "io.containerd.kata.v2" ||
		host.NetworkMode != "none" ||
		item.Mounts == nil || len(item.Mounts) != 0 ||
		!noDevices(host.Devices) || !noDevices(host.DeviceRequests) ||
		item.State.Running == nil {
		return "unknown"
	}
	if item.State.Status == "running" && *item.State.Running {
		return "running"
	}
	if (item.State.Status == "created" || item.State.Status == "exited") && !*item.State.Running {
		return "stopped"
	}
	return "unknown"
}

func operateRuntime(client *http.Client, ctx context.Context, cmd runtimeCommand) string {
	before := inspectTestRuntime(client, ctx, cmd)
	if before == "unknown" || before == "denied" || cmd.Action == "inspect" {
		return before
	}
	desired, path := "running", "/start"
	if cmd.Action == "stop" {
		desired, path = "stopped", "/stop?t=5"
	}
	if before == desired {
		return before
	}
	res, err := dockerRequestWithClient(client, ctx, "POST", "/containers/"+cmd.RuntimeID+path)
	if err != nil {
		return "unknown"
	}
	res.Body.Close()
	// A changed identity or failed reinspection after a mutation is uncertain.
	if res.StatusCode != 204 || inspectTestRuntime(client, ctx, cmd) != desired {
		return "unknown"
	}
	return desired
}

func nodeOperationHandler(client *http.Client) gin.HandlerFunc {
	return func(c *gin.Context) {
		var cmd runtimeCommand
		if !strictJSON(c.Request.Body, &cmd) ||
			cmd.AppID <= 0 || cmd.DeploymentID <= 0 ||
			!uuid.MatchString(cmd.TargetID) || !uuid.MatchString(cmd.OperationID) ||
			!containerID.MatchString(cmd.RuntimeID) || cmd.OwnerID == "" || cmd.HostID == "" ||
			!slices.Contains([]string{"inspect", "start", "stop"}, cmd.Action) {
			c.Status(400)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
		defer cancel()
		state := operateRuntime(client, ctx, cmd)
		if state == "unknown" {
			c.Status(503)
			return
		}
		c.JSON(200, struct {
			runtimeCommand
			State string `json:"state"`
		}{cmd, state})
	}
}
