package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const queuePrefix = "bull:deployment-queue:"

var errDeploymentEnqueueConflict = errors.New("Deployment is already queued with a different payload.")

type config struct{ port, verificationKey, redisHost, redisPort, redisPassword string }
type queuePayload struct {
	UserID       string  `json:"userId"`
	DeploymentID float64 `json:"deploymentId"`
	Operation    string  `json:"operation,omitempty"`
}
type apiResponse struct {
	Status     string `json:"status"`
	StatusCode int    `json:"statusCode"`
	Message    string `json:"message"`
	Data       any    `json:"data"`
	Errors     any    `json:"errors"`
}

func response(status, code int, message string, data, errs any) apiResponse {
	state := "success"
	if status >= 400 {
		state = "error"
	}
	return apiResponse{Status: state, StatusCode: code, Message: message, Data: data, Errors: errs}
}

func managerMain() {
	if len(os.Args) == 2 && os.Args[1] == "check-workload-tunnel" {
		if err := checkWorkloadTunnel(); err != nil {
			fmt.Fprintln(os.Stderr, "Workload tunnel rehearsal failed")
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "production" {
		// The public workload listener has no Docker or legacy queue routes.
		router := productionManager(os.Getenv("NODE_VERIFICATION_KEY"))
		go superviseExecutions()
		if err := router.Run("127.0.0.1:18082"); err != nil {
			panic(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "check-host" {
		// Local diagnostics must never start the listener or load a deployment key.
		if !checkHost(os.Stdout) {
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "release-broker" {
		if runReleaseBroker() != nil {
			os.Exit(1)
		}
		return
	}
	loadDotEnv(".env")
	cfg, err := loadConfig()
	if err != nil {
		panic(err)
	}
	router := nodeManager(cfg, dockerHTTPClient())
	go superviseExecutions()
	if err := router.Run("127.0.0.1:" + cfg.port); err != nil {
		panic(err)
	}
}

func productionManager(verificationKey string) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	router.Use(gin.Recovery())
	router.RedirectTrailingSlash = false
	router.GET("/api/v1/health", health)
	api := router.Group("/api/v1", requireAPIAuth(verificationKey))
	api.HEAD("/*path", func(c *gin.Context) { c.Status(204) })
	workloadRoutes(api)
	return router
}

func workloadRoutes(api *gin.RouterGroup) {
	api.POST("/node/preflight", installedPreflight())
	api.POST("/node/bootstrap", bootstrapHandler("/"))
	api.POST("/node/executions", installedExecution())
	api.POST("/node/tasks", installedTaskChannel())
}

func nodeManager(cfg config, client *http.Client) *gin.Engine {
	router := gin.New()
	router.Use(gin.Recovery())
	router.RedirectTrailingSlash = false
	router.GET("/api/v1/health/", health)
	router.GET("/api/v1/health", health)
	authenticated := router.Group("/api/v1")
	auth := requireAPIAuth(cfg.verificationKey)
	authenticated.Use(auth)
	authenticated.HEAD("/*path", func(c *gin.Context) { c.Status(204) })
	authenticated.POST("/deployments/queue", queueDeployment(cfg))
	authenticated.POST("/deployments/publication", queuePublication(cfg))
	authenticated.POST("/apps/:appId/retire", appRetirementHandler(client))
	authenticated.GET("/logs/stream/:appId/:deploymentId", runtimeLogsHandler(client, 15*time.Second))
	authenticated.GET("/node/capabilities", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"version":         1,
			"operations":      []string{"inspect", "start", "stop", "logs", "maintenance"},
			"publicWorkloads": false,
		})
	})
	authenticated.POST("/node/operations", nodeOperationHandler(client))
	workloadRoutes(authenticated)
	authenticated.POST("/initialization/inspect", initializationHandler(client, false))
	authenticated.POST("/initialization/remove", initializationHandler(client, true))
	return router
}

func loadConfig() (config, error) {
	get := func(name string) (string, error) {
		value := os.Getenv(name)
		if value == "" {
			return "", fmt.Errorf("%s is required.", name)
		}
		return value, nil
	}
	port, err := get("API_APP_PORT")
	if err != nil {
		return config{}, err
	}
	key, err := get("NODE_VERIFICATION_KEY")
	if err != nil {
		return config{}, err
	}
	host, err := get("REDIS_HOST")
	if err != nil {
		return config{}, err
	}
	redisPort, err := get("REDIS_PORT")
	if err != nil {
		return config{}, err
	}
	password, err := get("REDIS_PASSWORD")
	if err != nil {
		return config{}, err
	}
	return config{port, key, host, redisPort, password}, nil
}

func loadDotEnv(path string) {
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 || os.Getenv(strings.TrimSpace(parts[0])) != "" {
			continue
		}
		key, value := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
		if len(value) >= 2 && value[0] == value[len(value)-1] && strings.ContainsRune("\"'`", rune(value[0])) {
			value = value[1 : len(value)-1]
		}
		_ = os.Setenv(key, value)
	}
	_ = scanner.Err()
}

func health(c *gin.Context) { c.JSON(200, response(200, 200, "System is healthy.", "OK", nil)) }

func queueDeployment(cfg config) gin.HandlerFunc { return queueHandler(cfg, false) }

func queuePublication(cfg config) gin.HandlerFunc { return queueHandler(cfg, true) }

// Keep legacy metadata out of the job and reject explicit host options,
// just like the Express queue and publication routes.
var hostOption = regexp.MustCompile("(?i)^(runtime|mounts?|binds?|volumes?|devices?|devicerequests?|docker|hostconfig|privileged|shell|command|entrypoint|maas|filesystem|networkmode)$")

func queueHandler(cfg config, publication bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Match the authenticated Express parser. An absent body is undefined,
		// whitespace is invalid JSON, and {} has missing fields.
		reader := bufio.NewReader(c.Request.Body)
		if _, err := reader.Peek(1); err == io.EOF {
			validationError(c, []string{"Invalid input: expected object, received undefined"}, nil)
			return
		}
		var raw json.RawMessage
		decoder := json.NewDecoder(reader)
		if err := decoder.Decode(&raw); err != nil {
			validationError(c, []string{"Invalid input: expected object, received invalid"}, nil)
			return
		}
		var trailing any
		if decoder.Decode(&trailing) != io.EOF {
			validationError(c, []string{"Invalid input: expected object, received invalid"}, nil)
			return
		}
		var body map[string]json.RawMessage
		if json.Unmarshal(raw, &body) != nil || body == nil {
			validationError(c, []string{"Invalid input: expected object, received " + jsonType(raw)}, nil)
			return
		}

		for key := range body {
			if hostOption.MatchString(key) {
				validationError(c, []string{"Host options are not allowed."}, nil)
				return
			}
		}

		fields := map[string][]string{}
		var userID string
		userRaw, hasUserID := body["userId"]
		if !hasUserID {
			fields["userId"] = []string{"Invalid input: expected string, received undefined"}
		} else if jsonType(userRaw) != "string" || json.Unmarshal(userRaw, &userID) != nil {
			fields["userId"] = []string{"Invalid input: expected string, received " + jsonType(userRaw)}
		} else if userID == "" {
			fields["userId"] = []string{"User id is required."}
		}

		var deploymentID float64
		deploymentRaw, hasDeploymentID := body["deploymentId"]
		if !hasDeploymentID || jsonType(deploymentRaw) != "number" || json.Unmarshal(deploymentRaw, &deploymentID) != nil || math.IsNaN(deploymentID) || math.IsInf(deploymentID, 0) {
			fields["deploymentId"] = []string{"Deployment id must be a number."}
		} else if deploymentID < 0 {
			fields["deploymentId"] = []string{"Deployment id must be a +ve int."}
		}
		if len(fields) > 0 {
			validationError(c, []string{}, fields)
			return
		}
		payload := queuePayload{UserID: userID, DeploymentID: deploymentID}
		// Match Express's numeric identity without changing the accepted schema.
		if deploymentID == 0 {
			deploymentID = 0 // Normalize negative zero.
		}
		jobID := fmt.Sprintf("deployment-%016x", math.Float64bits(deploymentID))
		message := "Deployment Queued"
		if publication {
			payload.Operation = "publish"
			identity := make([]byte, 16)
			if _, err := rand.Read(identity); err != nil {
				c.JSON(503, response(503, 503, "Deployment queue is unavailable.", nil, nil))
				return
			}
			jobID = fmt.Sprintf("publication-%x", identity)
			message = "Publication Queued"
		}
		data, _ := json.Marshal(payload)
		if err := addBullMQJob(c.Request.Context(), cfg, jobID, string(data)); err != nil {
			if errors.Is(err, errDeploymentEnqueueConflict) {
				c.JSON(409, response(409, 409, err.Error(), nil, nil))
				return
			}
			c.JSON(503, response(503, 503, "Deployment queue is unavailable.", nil, nil))
			return
		}
		c.JSON(201, response(201, 201, message, true, nil))
	}
}

func jsonType(raw json.RawMessage) string {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return "undefined"
	}
	switch value.(type) {
	case nil:
		return "null"
	case string:
		return "string"
	case bool:
		return "boolean"
	case float64:
		return "number"
	case []any:
		return "array"
	default:
		return "object"
	}
}

func validationError(c *gin.Context, formErrors []string, fields map[string][]string) {
	if fields == nil {
		fields = map[string][]string{}
	}
	c.JSON(400, response(400, 400, "Validation Errors", nil, struct {
		FormErrors  []string            `json:"formErrors"`
		FieldErrors map[string][]string `json:"fieldErrors"`
	}{formErrors, fields}))
}

// This writes BullMQ's Queue.add job representation so apps/worker can consume it unchanged.
func addBullMQJob(ctx context.Context, cfg config, jobID, data string) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(cfg.redisHost, cfg.redisPort))
	if err != nil {
		return err
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	reader := bufio.NewReader(conn)
	if err := writeRedisCommand(conn, "AUTH", cfg.redisPassword); err != nil {
		return err
	}
	if _, err := readRedisReply(reader); err != nil {
		return err
	}
	options := `{"attempts":3,"backoff":{"type":"exponential","delay":2000},"removeOnComplete":100,"removeOnFail":1000}`
	script := `
local id = ARGV[5]
local key = KEYS[2] .. id
if redis.call('EXISTS', key) == 1 then
  local existing = cjson.decode(redis.call('HGET', key, 'data'))
  local incoming = cjson.decode(ARGV[2])
  if redis.call('HGET', key, 'name') ~= ARGV[1]
    or existing.userId ~= incoming.userId
    or existing.deploymentId ~= incoming.deploymentId then
    return -1
  end
  return 0
end
redis.call('INCR', KEYS[1])
local max = redis.call('HGET', KEYS[3], 'opts.maxLenEvents')
if not max then
  max = 10000
  redis.call('HSET', KEYS[3], 'opts.maxLenEvents', max)
end
local target = KEYS[4]
local paused = redis.call('HGET', KEYS[3], 'paused')
if paused then target = KEYS[5] end
redis.call('HMSET', key, 'name', ARGV[1], 'data', ARGV[2], 'opts', ARGV[3], 'timestamp', ARGV[4], 'delay', 0, 'priority', 0)
redis.call('XADD', KEYS[6], '*', 'event', 'added', 'jobId', id, 'name', ARGV[1])
redis.call('LPUSH', target, id)
if not paused then redis.call('ZADD', KEYS[7], 0, '0') end
redis.call('XADD', KEYS[6], 'MAXLEN', '~', max, '*', 'event', 'waiting', 'jobId', id)
return 1`
	args := []string{"EVAL", script, "7", queuePrefix + "id", queuePrefix, queuePrefix + "meta", queuePrefix + "wait", queuePrefix + "paused", queuePrefix + "events", queuePrefix + "marker", "deployment-queue", data, options, strconv.FormatInt(time.Now().UnixMilli(), 10), jobID}
	if err := writeRedisCommand(conn, args...); err != nil {
		return err
	}
	result, err := readRedisReply(reader)
	if err == nil && result == "-1" {
		return errDeploymentEnqueueConflict
	}
	return err
}

func writeRedisCommand(w io.Writer, args ...string) error {
	if _, err := fmt.Fprintf(w, "*%d\r\n", len(args)); err != nil {
		return err
	}
	for _, arg := range args {
		if _, err := fmt.Fprintf(w, "$%d\r\n%s\r\n", len(arg), arg); err != nil {
			return err
		}
	}
	return nil
}

func readRedisReply(r *bufio.Reader) (string, error) {
	prefix, err := r.ReadByte()
	if err != nil {
		return "", err
	}
	line, err := r.ReadString('\n')
	if err != nil {
		return "", err
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if prefix == '-' {
		return "", errors.New(line)
	}
	return line, nil
}

func dockerHTTPClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", "/var/run/docker.sock")
			},
		},
	}
}

func dockerRequestWithClient(client *http.Client, ctx context.Context, method, path string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, "http://docker"+path, nil)
	if err != nil {
		return nil, err
	}
	result, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if result.StatusCode < 300 {
		return result, nil
	}
	defer result.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(result.Body, 4096))
	var payload struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &payload) == nil && payload.Message != "" {
		return nil, errors.New(payload.Message)
	}
	return nil, fmt.Errorf("Docker API returned %s", result.Status)
}

func runtimeLogsHandler(client *http.Client, heartbeatInterval time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		defer client.CloseIdleConnections()
		value, err := strconv.ParseInt(c.Param("deploymentId"), 10, 32)
		appID, appErr := strconv.ParseInt(c.Param("appId"), 10, 32)
		if err != nil || appErr != nil || value <= 0 || appID <= 0 {
			c.JSON(400, response(400, 400, "Invalid deployment ID.", nil, nil))
			return
		}
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache, no-transform")
		c.Header("Connection", "keep-alive")
		c.Header("X-Accel-Buffering", "no")
		c.Status(200)
		c.Writer.Flush()
		var lock sync.Mutex
		write := func(message string) {
			lock.Lock()
			defer lock.Unlock()
			_, _ = c.Writer.WriteString(message)
			c.Writer.Flush()
		}
		write(": connected\n\n")
		write(fmt.Sprintf("event: runtime\ndata: {\"deploymentId\":%d}\n\n", int64(value)))
		finish := func(err error) {
			if c.Request.Context().Err() != nil {
				return
			}
			reason := "eof"
			if err != nil {
				write("event: error\ndata: {\"message\":\"Failed to read deployment logs.\"}\n\n")
				reason = "error"
			}
			write("event: end\ndata: {\"reason\":\"" + reason + "\"}\n\n")
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Minute)
		defer cancel()
		name := fmt.Sprintf("/containers/deployment-%d/json", value)
		var item containerDetails
		err = dockerRead(client, ctx, name, &item)
		labels := item.Config.Labels
		role, present := labels["nmt.artifact"]
		if err != nil || !containerID.MatchString(item.ID) ||
			item.Name != fmt.Sprintf("/deployment-%d", value) ||
			labels["nmt.app-id"] != strconv.FormatInt(appID, 10) ||
			labels["nmt.deployment-id"] != strconv.FormatInt(value, 10) ||
			present && role != "runtime" {
			finish(errors.New("unverified runtime"))
			return
		}
		logs, err := dockerRequestWithClient(client, ctx, "GET", "/containers/"+item.ID+"/logs?follow=true&stdout=true&stderr=true&timestamps=true&tail=100")
		if err != nil {
			finish(err)
			return
		}
		defer logs.Body.Close()
		heartbeat := time.NewTicker(heartbeatInterval)
		stopHeartbeat := make(chan struct{})
		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				select {
				case <-heartbeat.C:
					write(": heartbeat\n\n")
				case <-stopHeartbeat:
					return
				case <-c.Request.Context().Done():
					return
				}
			}
		}()
		defer func() {
			heartbeat.Stop()
			close(stopHeartbeat)
			<-done
		}()
		err = streamDockerLogs(logs.Body, func(line string) {
			encoded, _ := json.Marshal(line)
			write("data: " + string(encoded) + "\n\n")
		})
		finish(err)
	}
}

func streamDockerLogs(reader io.Reader, onLine func(string)) error {
	pending := map[byte][]byte{}
	remaining := uint32(1 << 20)
	for {
		header := make([]byte, 8)
		if _, err := io.ReadFull(reader, header); err != nil {
			if err == io.EOF {
				for _, stream := range []byte{1, 2} {
					if len(pending[stream]) > 0 {
						onLine(string(pending[stream]))
					}
				}
				return nil
			}
			return err
		}
		size := binary.BigEndian.Uint32(header[4:])
		if remaining < 8 || size > remaining-8 || header[0] != 1 && header[0] != 2 {
			return errors.New("invalid or oversized log stream")
		}
		remaining -= size + 8
		payload := make([]byte, size)
		if _, err := io.ReadFull(reader, payload); err != nil {
			return err
		}
		stream := header[0]
		pending[stream] = append(pending[stream], payload...)
		for {
			newline := bytes.IndexByte(pending[stream], '\n')
			if newline < 0 {
				break
			}
			onLine(string(pending[stream][:newline]))
			pending[stream] = pending[stream][newline+1:]
		}
	}
}
