//go:build linux && amd64

package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"unicode/utf8"
)

func writeBridgeFrame(out io.Writer, v any) error {
	raw, err := json.Marshal(v)
	if err != nil || len(raw) > 8192 {
		return errUnconfirmed
	}
	if err = binary.Write(out, binary.BigEndian, uint32(len(raw))); err != nil {
		return err
	}
	_, err = out.Write(raw)
	return err
}

func readBridgeFrame(in io.Reader, v any) error {
	var size uint32
	if binary.Read(in, binary.BigEndian, &size) != nil || size == 0 || size > 8192 {
		return errUnconfirmed
	}
	raw := make([]byte, size)
	if _, err := io.ReadFull(in, raw); err != nil || !utf8.Valid(raw) || !strictJSON(bytes.NewReader(raw), v) {
		return errUnconfirmed
	}
	return nil
}

var buildSecretName = regexp.MustCompile("^[A-Za-z_][A-Za-z0-9_]{0,127}$")
var cacheComponent = regexp.MustCompile("^[A-Za-z0-9._-]{1,255}$")

func safeBuildInput(name string, size int64, executable bool) bool {
	parts := strings.Split(name, "/")
	if len(parts) < 2 || len(parts) > 130 || size < 0 {
		return false
	}
	for _, part := range parts {
		if part == "" || part == "." || part == ".." || len(part) > 255 || strings.ContainsRune(part, 0) {
			return false
		}
	}
	if parts[0] == "secrets" {
		return len(parts) == 2 && buildSecretName.MatchString(parts[1]) && !executable && size > 0 && size <= 65536
	}
	return parts[0] == "context"
}

type buildInput struct {
	Name       string `json:"name,omitempty"`
	Size       *int64 `json:"size,omitempty"`
	Executable *bool  `json:"executable,omitempty"`
	Done       bool   `json:"done,omitempty"`
}

// Destination mounts are fresh and private until the complete transfer seals.
// Neither a remote directory entry nor a link is ever created from metadata.
func receiveBuildInputs(in io.Reader, fs string) error {
	remaining := int64(260 << 20)
	var recipe, canary bool
	for range 100100 {
		var entry buildInput
		if readBridgeFrame(in, &entry) != nil {
			return errUnconfirmed
		}
		if entry.Done {
			if entry.Name != "" || entry.Size != nil || entry.Executable != nil || !recipe || !canary {
				return errUnconfirmed
			}
			return nil
		}
		if entry.Size == nil || entry.Executable == nil || *entry.Size > remaining || !safeBuildInput(entry.Name, *entry.Size, *entry.Executable) {
			return errUnconfirmed
		}
		remaining -= *entry.Size
		if err := writeBuildInput(in, fs, entry); err != nil {
			return err
		}
		recipe = recipe || entry.Name == "context/Dockerfile" && *entry.Size > 0
		canary = canary || entry.Name == "secrets/NMT_CANARY"
	}
	return errUnconfirmed
}

func writeBuildInput(in io.Reader, fs string, item buildInput) error {
	parts := strings.Split(item.Name, "/")
	dir := fs + "/" + parts[0]
	for _, part := range parts[1 : len(parts)-1] {
		dir += "/" + part
		err := os.Mkdir(dir, 0755)
		if err == nil {
			if os.Chmod(dir, 0755) != nil {
				return errUnconfirmed
			}
		} else if info, statErr := os.Lstat(dir); !os.IsExist(err) || statErr != nil || !info.IsDir() {
			return errUnconfirmed
		}
	}
	f, err := os.OpenFile(fs+"/"+item.Name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errUnconfirmed
	}
	defer f.Close()
	mode := os.FileMode(0400)
	if *item.Executable {
		mode = 0500
	}
	if _, err = io.CopyN(f, in, *item.Size); err != nil || f.Chown(1000, 1000) != nil || f.Chmod(mode) != nil {
		return errUnconfirmed
	}
	return nil
}

// Called only after the entire dedicated filesystem has been remounted
// read-only. The bridge verifies the same limits before accepting publication.
func sendBuildFiles(out io.Writer, root string, release *releaseScope) error {
	remaining := min(release.UnpackedLimit, 160<<20)
	count := 0
	cache := false
	send := func(path string, entry os.DirEntry, err error) error {
		if err != nil || !cacheComponent.MatchString(entry.Name()) {
			return errUnconfirmed
		}
		name, err := filepath.Rel(root, path)
		if err != nil || strings.Count(name, "/") > 128 {
			return errUnconfirmed
		}
		if entry.IsDir() {
			if name == "export.oci" {
				return errUnconfirmed
			}
			return nil
		}
		info, err := entry.Info()
		count++
		if err != nil || !info.Mode().IsRegular() || info.Sys().(*syscall.Stat_t).Nlink != 1 || count > 100000 {
			return errUnconfirmed
		}
		if name == "export.oci" {
			if info.Size() == 0 || info.Size() > min(release.ArchiveLimit, 120<<20) {
				return errUnconfirmed
			}
		} else {
			if !strings.HasPrefix(name, "cache/") || info.Size() > remaining {
				return errUnconfirmed
			}
			remaining -= info.Size()
			cache = cache || info.Size() > 0
		}
		file, err := os.Open(path)
		if err != nil {
			return errUnconfirmed
		}
		defer file.Close()
		if writeBridgeFrame(out, map[string]any{"name": name, "size": info.Size()}) != nil {
			return errUnconfirmed
		}
		_, err = io.CopyN(out, file, info.Size())
		return err
	}
	if filepath.WalkDir(root+"/export.oci", send) != nil || filepath.WalkDir(root+"/cache", send) != nil || !cache {
		return errUnconfirmed
	}
	return writeBridgeFrame(out, map[string]bool{"done": true})
}
