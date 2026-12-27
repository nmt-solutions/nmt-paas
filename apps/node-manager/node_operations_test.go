package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestOwnedTestRuntime(t *testing.T) {
	id := strings.Repeat("a", 64)
	target := "977aec51-b5bb-4189-8efa-65e26f128c41"
	running := true
	incomplete := false
	loseResponse := false
	docker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /info":
			json.NewEncoder(w).Encode(gin.H{"ID": "test-host", "Labels": []string{"nmt.test-runtime." + target + "=" + id}})
		case "GET /containers/" + id + "/json":
			status := "exited"
			if running {
				status = "running"
			}

			labels := gin.H{
				"nmt.owner-id":      "user_owner",
				"nmt.app-id":        "7",
				"nmt.deployment-id": "41",
				"nmt.artifact":      "runtime",
			}
			host := gin.H{
				"Runtime":        "io.containerd.kata.v2",
				"NetworkMode":    "none",
				"Privileged":     false,
				"Devices":        nil,
				"DeviceRequests": []string{},
			}
			if incomplete {
				delete(host, "Devices")
			}
			json.NewEncoder(w).Encode(gin.H{
				"Id":         id,
				"State":      gin.H{"Running": running, "Status": status},
				"Config":     gin.H{"Labels": labels},
				"Mounts":     []string{},
				"HostConfig": host,
			})
		case "POST /containers/" + id + "/stop":
			running = false
			if loseResponse {
				w.WriteHeader(503)
				return
			}
			w.WriteHeader(204)
		case "POST /containers/" + id + "/start":
			running = true
			w.WriteHeader(204)
		default:
			t.Errorf("unapproved operation %s", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer docker.Close()
	client := docker.Client()
	client.Transport = &retirementTransport{base: docker.URL, inner: http.DefaultTransport}
	router := nodeManager(config{verificationKey: testKey()}, client)
	send := func(action, owner, extra string, want int, state string) {
		body := gin.H{
			"operationId":  "66859116-8ef6-4231-b410-270e94940c5d",
			"action":       action,
			"runtimeId":    id,
			"targetId":     target,
			"hostId":       "test-host",
			"ownerId":      owner,
			"appId":        7,
			"deploymentId": 41,
		}
		if extra != "" {
			body[extra] = "untrusted"
		}
		encoded, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/api/v1/node/operations", bytes.NewReader(encoded))
		authorize(router, req)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != want || state != "" && !strings.Contains(res.Body.String(), `"state":"`+state+`"`) {
			t.Errorf("got %d: %s", res.Code, res.Body)
		}
	}
	send("inspect", "user_owner", "", 200, "running")
	send("stop", "foreign", "", 200, "denied")
	for _, override := range []string{"runtime", "mounts", "devices", "shell", "maas"} {
		send("stop", "user_owner", override, 400, "")
	}
	incomplete = true
	send("stop", "user_owner", "", 503, "")
	incomplete = false
	if !running {
		t.Fatal("unapproved stop")
	}
	send("stop", "user_owner", "", 200, "stopped")
	if running {
		t.Fatal("runtime still running")
	}
	send("start", "user_owner", "", 200, "running")
	loseResponse = true
	send("stop", "user_owner", "", 503, "")
	if running {
		t.Fatal("expected a changed runtime after the lost reply")
	}
	send("inspect", "user_owner", "", 200, "stopped")

	for _, path := range []string{"/admin/host", "/admin/docker/containers", "/admin/docker/images/anything"} {
		req := httptest.NewRequest("GET", "/api/v1"+path, nil)
		authorize(router, req)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != 404 {
			t.Error("legacy route accessible")
		}
	}
}
