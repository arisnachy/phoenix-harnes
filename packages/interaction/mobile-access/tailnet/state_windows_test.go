//go:build windows

package tailnet

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsDPAPIStateReal(t *testing.T) {
	dir := t.TempDir()
	store, err := NewWindowsState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := store.Read("node-a"); err != nil || got != nil {
		t.Fatal("missing state not recognized")
	}
	plain := []byte("synthetic private node identity, not a real credential")
	if err = store.Write("node-a", plain); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 {
		t.Fatal("unexpected identity storage files")
	}
	path := filepath.Join(dir, files[0].Name())
	encrypted, err := os.ReadFile(path)
	if err != nil || bytes.Contains(encrypted, plain) {
		t.Fatal("identity was not protected")
	}
	second, err := NewWindowsState(dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := second.Read("node-a")
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("cold identity restore failed: %v", err)
	}
	if err = second.Write("node-a", []byte("new fixture")); err != nil {
		t.Fatal(err)
	}
	got, err = store.Read("node-a")
	if err != nil || string(got) != "new fixture" {
		t.Fatal("atomic replacement failed")
	}
	if err = store.Write("node-a", nil); err != nil {
		t.Fatal(err)
	}
	if got, err = store.Read("node-a"); err != nil || got != nil {
		t.Fatal("identity not removed by explicit store operation")
	}
}
