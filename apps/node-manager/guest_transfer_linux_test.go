//go:build linux && amd64

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func guestTransferFixture(t *testing.T, change string) (*bytes.Buffer, executionCommand) {
	t.Helper()
	digest := func(data []byte) string {
		return fmt.Sprintf("sha256:%x", sha256.Sum256(data))
	}
	config := []byte("config")
	layer := []byte("private layer")
	descriptor := guestDescriptor{MediaType: guestLayerType + "+gzip", Digest: digest(layer), Size: int64(len(layer))}
	repeated := descriptor
	switch change {
	case "size":
		repeated.Size++
	case "path":
		descriptor.Digest = "../not-a-digest"
	case "format":
		descriptor.MediaType = "text/plain"
	case "url":
		descriptor.URLs = json.RawMessage(`["https://example.invalid"]`)
	}
	manifest, err := json.Marshal(guestManifest{
		Version:   2,
		MediaType: guestManifestType,
		Config:    guestDescriptor{MediaType: guestConfigType, Digest: digest(config), Size: int64(len(config))},
		Layers:    []guestDescriptor{descriptor, repeated},
	})
	if err != nil {
		t.Fatal(err)
	}
	cmd := executionCommand{
		ExecutionID: "ff70aaeb-59e5-4b51-8778-763b523fef58",
		Release:     &releaseScope{Image: digest(manifest), ArchiveLimit: int64(len(manifest) + len(config) + len(layer))},
	}
	header := guestImageHeader{ExecutionID: cmd.ExecutionID, Image: cmd.Release.Image, Size: int64(len(manifest))}
	switch change {
	case "execution":
		header.ExecutionID = "other"
	case "image":
		header.Image = digest(config)
	case "manifest":
		manifest[0] ^= 1
	case "layer":
		layer[0] ^= 1
	case "truncated":
		layer = layer[:len(layer)-1]
	case "limit":
		cmd.Release.ArchiveLimit--
	case "oversized":
		header.Size = 4<<20 + 1
	}
	buf := new(bytes.Buffer)
	if writeBridgeFrame(buf, header) != nil {
		t.Fatal("header")
	}
	buf.Write(manifest)
	buf.Write(config)
	buf.Write(layer)
	return buf, cmd
}

func TestGuestImageTransfer(t *testing.T) {
	fs := t.TempDir()
	stream, cmd := guestTransferFixture(t, "")
	if err := receiveGuestImage(stream, fs, cmd); err != nil || stream.Len() != 0 {
		t.Fatal("image unavailable", err)
	}
	files, err := os.ReadDir(filepath.Join(fs, "image/blobs/sha256"))
	if err != nil || len(files) != 3 {
		t.Fatal("expected manifest, config and one unique layer", err)
	}
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(fs, "image/blobs/sha256", file.Name()))
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != file.Name() {
			t.Fatal("blob changed")
		}
	}
	stream, cmd = guestTransferFixture(t, "")
	if receiveGuestImage(stream, fs, cmd) == nil {
		t.Fatal("reused image directory")
	}
}

func TestGuestImageRefusesUntrustedBytes(t *testing.T) {
	for _, change := range []string{"execution", "image", "manifest", "layer", "truncated", "limit", "oversized", "size", "path", "format", "url"} {
		t.Run(change, func(t *testing.T) {
			fs := t.TempDir()
			stream, cmd := guestTransferFixture(t, change)
			if receiveGuestImage(stream, fs, cmd) == nil {
				t.Fatal("accepted invalid image")
			}
			if _, err := os.Lstat(filepath.Join(fs, "image/index.json")); !os.IsNotExist(err) {
				t.Fatal("published incomplete layout")
			}
		})
	}
}

func TestGuestInputFrames(t *testing.T) {
	for _, frame := range []any{
		map[string]any{"name": "../escape", "size": 1},
		map[string]any{"name": "KEY", "size": 65537},
		map[string]any{"name": "KEY", "size": -1},
		map[string]any{"name": "KEY", "size": 1, "done": true},
		map[string]any{"name": "KEY", "size": 1, "executable": true},
	} {
		buf := new(bytes.Buffer)
		if writeBridgeFrame(buf, frame) != nil || receiveGuestInputs(buf, t.TempDir()) == nil {
			t.Fatal("accepted malformed guest input")
		}
	}
	buf := new(bytes.Buffer)
	if writeBridgeFrame(buf, map[string]bool{"done": true}) != nil || receiveGuestInputs(buf, t.TempDir()) != nil {
		t.Fatal("empty input set should still be sealed")
	}
}
