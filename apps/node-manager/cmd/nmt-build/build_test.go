package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestExportRejectsOverflowWithoutCommittingPartialImage(t *testing.T) {
	archive := filepath.Join(t.TempDir(), "build.oci")
	if err := export(archive, bytes.NewReader([]byte("123456789")), 8); err == nil {
		t.Fatal("accepted excess OCI output")
	}
	if _, err := os.Stat(archive); !os.IsNotExist(err) {
		t.Fatal("partial image survived")
	}
	if err := export(archive, bytes.NewReader([]byte("12345678")), 8); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(archive)
	if err != nil || string(data) != "12345678" {
		t.Fatal("wrong bytes")
	}
}
