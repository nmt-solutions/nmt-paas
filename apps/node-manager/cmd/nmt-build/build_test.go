package main

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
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

func TestSolverUsesOnlyFileMountsOutsideContextAndScratch(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"NMT_CANARY", "INSTALL_TOKEN"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("synthetic-value"), 0400); err != nil {
			t.Fatal(err)
		}
	}
	cmd, err := buildCommand(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(append(cmd.Args, cmd.Env...), " "), "synthetic-value") {
		t.Fatal("secret in command or environment")
	}
	for _, name := range []string{"NMT_CANARY", "INSTALL_TOKEN"} {
		if !slices.Contains(cmd.Args, "id="+name+",src="+filepath.Join(dir, name)) {
			t.Fatal("missing file mount")
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "not-a-file"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := buildCommand(t.Context(), dir); err == nil {
		t.Fatal("accepted unsafe secret source")
	}
}
