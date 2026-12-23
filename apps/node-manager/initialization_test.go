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

func TestApprovedMaintenance(t *testing.T) {
	id := strings.Repeat("a", 64)
	target := "977aec51-b5bb-4189-8efa-65e26f128c41"
	label := "nmt.disposable-target." + target + "=3304f18096940685a5a3ff20e7cf6d3ed3b8fedae92956791d175781e2c1e6b1"
	remaining := true
	incomplete := true
	labels := gin.H{"nmt.artifact": "runtime", "nmt.app-id": "3", "nmt.deployment-id": "31"}
	docker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send := func(value any) { json.NewEncoder(w).Encode(value) }
		switch r.Method + " " + r.URL.Path {
		case "GET /info":
			send(gin.H{"ID": "test-host", "Labels": []string{label}})
		case "GET /volumes":
			if incomplete {
				send(gin.H{})
				return
			}
			send(gin.H{"Volumes": []gin.H{{"Name": "retained"}}})
		case "GET /images/json":
			send([]gin.H{})
		case "GET /containers/json":
			items := []gin.H{{"Id": strings.Repeat("e", 64), "Names": []string{"/sibling"}, "Labels": gin.H{}}}
			if remaining {
				items = append(items, gin.H{"Id": id, "Names": []string{"/deployment-31"}, "Labels": labels})
			}
			send(items)
		case "GET /containers/" + id + "/json":
			send(gin.H{"Id": id, "Config": gin.H{"Labels": labels}})
		case "DELETE /containers/" + id:
			if r.URL.Query().Get("v") != "false" {
				t.Error("volumes must survive")
			}
			remaining = false
			w.WriteHeader(204)
		default:
			t.Error("unexpected host access", r.URL.Path)
		}
	}))
	defer docker.Close()
	client := docker.Client()
	client.Transport = &retirementTransport{base: docker.URL, inner: http.DefaultTransport}
	router := nodeManager(config{verificationKey: testKey()}, client)
	send := func(action, runtime string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(gin.H{
			"targetId": target,
			"hostId":   "test-host",
			"apps":     []gin.H{{"id": 3, "deployments": []int{31}}},
			"artifacts": []gin.H{
				{"kind": "runtime", "id": runtime, "deploymentId": 31},
				{"kind": "builder", "id": strings.Repeat("c", 64), "deploymentId": 31},
				{"kind": "image", "id": "sha256:" + strings.Repeat("d", 64), "deploymentId": 31},
			},
		})
		req := httptest.NewRequest("POST", "/api/v1/initialization/"+action, bytes.NewReader(body))
		authorize(router, req)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	if send("remove", id).Code != 409 || !remaining {
		t.Fatal("incomplete volume inventory allowed removal")
	}
	incomplete = false
	if send("remove", strings.Repeat("e", 64)).Code != 409 || send("inspect", id).Code != 200 || !remaining {
		t.Fatal("inventory approval failed")
	}
	for i := 0; i < 2; i++ {
		res := send("remove", id)
		if res.Code != 200 || remaining ||
			!strings.Contains(res.Body.String(), `"retainedVolumes":1`) ||
			!strings.Contains(res.Body.String(), `"remaining":[]`) {
			t.Fatal("maintenance did not reconcile", res.Code, res.Body)
		}
	}
}
