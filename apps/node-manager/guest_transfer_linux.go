//go:build linux && amd64

package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

const (
	guestManifestType = "application/vnd.oci.image.manifest.v1+json"
	guestConfigType   = "application/vnd.oci.image.config.v1+json"
	guestLayerType    = "application/vnd.oci.image.layer.v1.tar"
)

type guestDescriptor struct {
	MediaType string          `json:"mediaType"`
	Digest    string          `json:"digest"`
	Size      int64           `json:"size"`
	URLs      json.RawMessage `json:"urls,omitempty"`
	Data      json.RawMessage `json:"data,omitempty"`
}

type guestManifest struct {
	Version   int               `json:"schemaVersion"`
	MediaType string            `json:"mediaType"`
	Config    guestDescriptor   `json:"config"`
	Layers    []guestDescriptor `json:"layers"`
	Subject   json.RawMessage   `json:"subject,omitempty"`
}

type guestImageHeader struct {
	ExecutionID string `json:"executionId"`
	Image       string `json:"image"`
	Size        int64  `json:"size"`
}

// Stage only an OCI layout. All paths are local, derived from verified SHA-256
// names. Never interpret a layer's tar paths, commands or links on the host.
func receiveGuestImage(in io.Reader, fs string, cmd executionCommand) error {
	var header guestImageHeader
	if cmd.Release == nil || readBridgeFrame(in, &header) != nil ||
		header.ExecutionID != cmd.ExecutionID || header.Image != cmd.Release.Image ||
		!imagePattern.MatchString(header.Image) || header.Size < 1 || header.Size > 4<<20 || header.Size > cmd.Release.ArchiveLimit {
		return errUnconfirmed
	}
	raw := make([]byte, header.Size)
	if _, err := io.ReadFull(in, raw); err != nil || fmt.Sprintf("sha256:%x", sha256.Sum256(raw)) != header.Image {
		return errUnconfirmed
	}
	var manifest guestManifest
	if json.Unmarshal(raw, &manifest) != nil || manifest.Version != 2 || manifest.MediaType != guestManifestType ||
		manifest.Subject != nil || manifest.Config.MediaType != guestConfigType || len(manifest.Layers) < 1 || len(manifest.Layers) > 128 {
		return errUnconfirmed
	}
	layout := fs + "/image"
	blobs := layout + "/blobs/sha256"
	if os.Mkdir(layout, 0700) != nil || os.MkdirAll(blobs, 0700) != nil ||
		durableFile(blobs+"/"+header.Image[7:], raw) != nil {
		return errUnconfirmed
	}
	remaining := cmd.Release.ArchiveLimit - header.Size
	seen := map[string]int64{}
	for i, item := range append([]guestDescriptor{manifest.Config}, manifest.Layers...) {
		if i > 0 && item.MediaType != guestLayerType && item.MediaType != guestLayerType+"+gzip" {
			return errUnconfirmed
		}
		if !imagePattern.MatchString(item.Digest) || item.Size <= 0 || item.URLs != nil || item.Data != nil {
			return errUnconfirmed
		}
		if size, ok := seen[item.Digest]; ok {
			if size != item.Size {
				return errUnconfirmed
			}
			continue
		}
		if item.Size > remaining || receiveGuestBlob(in, blobs, item) != nil {
			return errUnconfirmed
		}
		remaining -= item.Size
		seen[item.Digest] = item.Size
	}
	descriptor := guestDescriptor{MediaType: guestManifestType, Digest: header.Image, Size: header.Size}
	index, err := json.Marshal(map[string]any{"schemaVersion": 2, "manifests": []guestDescriptor{descriptor}})
	if err != nil || durableFile(layout+"/oci-layout", []byte(`{"imageLayoutVersion":"1.0.0"}`)) != nil {
		return errUnconfirmed
	}
	// Publish the index last. A partial transfer requires a new directory.
	return durableFile(layout+"/index.json", index)
}

func receiveGuestBlob(in io.Reader, blobs string, item guestDescriptor) error {
	file, err := os.OpenFile(blobs+"/"+item.Digest[7:], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	_, copyErr := io.CopyN(io.MultiWriter(file, hash), in, item.Size)
	if file.Close() != nil || copyErr != nil || fmt.Sprintf("sha256:%x", hash.Sum(nil)) != item.Digest {
		return errUnconfirmed
	}
	return nil
}

func receiveGuestInputs(in io.Reader, fs string) error {
	remaining := int64(4 << 20)
	for count := 0; count <= 256; count++ {
		var item struct {
			Name string `json:"name,omitempty"`
			Size *int64 `json:"size,omitempty"`
			Done bool   `json:"done,omitempty"`
		}
		if readBridgeFrame(in, &item) != nil {
			return errUnconfirmed
		}
		if item.Done {
			if item.Name != "" || item.Size != nil {
				return errUnconfirmed
			}
			return nil
		}
		if count == 256 || !buildSecretName.MatchString(item.Name) || item.Size == nil ||
			*item.Size < 1 || *item.Size > 65536 || *item.Size > remaining {
			return errUnconfirmed
		}
		remaining -= *item.Size
		executable := false
		input := buildInput{Name: "inputs/" + item.Name, Size: item.Size, Executable: &executable}
		if writeBuildInput(in, fs, input) != nil {
			return errUnconfirmed
		}
	}
	return errUnconfirmed
}

// The caller owns a fresh execution filesystem and must detach its mounts
// on failure as well as stop. An uncertain delivery can never be retried.
func fetchGuest(ctx context.Context, fs string, cmd executionCommand) error {
	if cmd.Action != "start" || cmd.Release == nil || !uuid.MatchString(cmd.ExecutionID) ||
		(cmd.Workload != "frontend" && cmd.Workload != "backend" && !cmd.taskWorkload()) {
		return errUnconfirmed
	}
	ctx, cancel := context.WithDeadline(ctx, time.UnixMilli(cmd.deadline()))
	defer cancel()
	ssh := bridgeCommand(ctx)
	out, err := ssh.StdinPipe()
	if err != nil {
		return err
	}
	defer out.Close()
	in, err := ssh.StdoutPipe()
	if err != nil {
		return err
	}
	if err = ssh.Start(); err != nil {
		return err
	}
	if exchangeGuest(in, out, fs, cmd) != nil {
		cancel()
		ssh.Wait()
		return errUnconfirmed
	}
	out.Close()
	if ssh.Wait() != nil || ctx.Err() != nil {
		return errUnconfirmed
	}
	return nil
}

func exchangeGuest(in io.Reader, out io.Writer, fs string, cmd executionCommand) error {
	if writeBridgeFrame(out, cmd) != nil || receiveGuestImage(in, fs, cmd) != nil {
		return errUnconfirmed
	}
	path := fs + "/inputs"
	// Secrets never enter the execution disk. The guest UID can traverse
	// this root-owned mount and read only its own mode-0400 files.
	if os.Mkdir(path, 0700) != nil ||
		unix.Mount("nmt-"+cmd.ExecutionID+"-inputs", path, "tmpfs", inputFlags, "mode=0511,uid=0,gid=0,size=4m,noswap") != nil {
		return errUnconfirmed
	}
	image := map[string]string{"executionId": cmd.ExecutionID, "image": cmd.Release.Image}
	if writeBridgeFrame(out, image) != nil || receiveGuestInputs(in, fs) != nil ||
		sealBuildMount(path) != nil || !sealedInputs(path) {
		return errUnconfirmed
	}
	sealed := map[string]any{"executionId": cmd.ExecutionID, "sealed": true}
	var reply struct {
		Ready bool `json:"ready"`
	}
	if writeBridgeFrame(out, sealed) != nil || readBridgeFrame(in, &reply) != nil || !reply.Ready {
		return errUnconfirmed
	}
	return nil
}
