//go:build linux && amd64

package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestHostCheckRequiresReviewedKernel(t *testing.T) {
	host := preflightEvidence{Ubuntu: "26.04.1", Kernel: "7.0.0-48-generic"}
	if !approvedBaseline(host) {
		t.Fatal("reviewed baseline rejected")
	}
	for _, other := range []string{"7.0.0-43-generic", "7.0.0-49-generic", ""} {
		host.Kernel = other
		if approvedBaseline(host) {
			t.Fatal("unexpected kernel accepted", other)
		}
	}
}

func TestHostCheckReportsIncompleteBundle(t *testing.T) {
	root := t.TempDir()
	for _, path := range bundlePaths() {
		target := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if missing := missingBundleFiles(root); len(missing) != 0 {
		t.Fatal(missing)
	}
	if err := os.Truncate(filepath.Join(root, guestKernel), 0); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, guestImage)); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(missingBundleFiles(root), []string{guestKernel, guestImage}) {
		t.Fatal("missing or empty payload was not reported")
	}
}
