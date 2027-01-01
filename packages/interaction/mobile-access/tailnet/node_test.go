package tailnet

import (
	"bytes"
	"errors"
	"os"
	"testing"

	"tailscale.com/ipn"
)

type testState map[string][]byte

func (s testState) Read(key string) ([]byte, error) { return s[key], nil }
func (s testState) Write(key string, b []byte) error {
	if b == nil {
		delete(s, key)
	} else {
		s[key] = append([]byte{}, b...)
	}
	return nil
}

func TestSecureStateAdapter(t *testing.T) {
	s := stateAdapter{storage: testState{}}
	if _, err := s.ReadState(ipn.StateKey("node")); !errors.Is(err, ipn.ErrStateNotExist) {
		t.Fatalf("missing state: %v", err)
	}
	want := []byte("opaque fixture")
	if err := s.WriteState("node", want); err != nil {
		t.Fatal(err)
	}
	got, err := s.ReadState("node")
	if err != nil || !bytes.Equal(got, want) {
		t.Fatal("state mismatch")
	}
	if err = s.WriteState("node", nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReadState("node"); !errors.Is(err, ipn.ErrStateNotExist) {
		t.Fatal("not deleted")
	}
}

func TestOfficialLoginURLOnly(t *testing.T) {
	if !officialLoginURL("https://login.tailscale.com/a/example") {
		t.Fatal("official login refused")
	}
	for _, u := range []string{"", "http://login.tailscale.com/a/x", "https://login.tailscale.com.evil.example/a/x", "https://x@login.tailscale.com/a/x", "https://login.tailscale.com:443/a/x", "https://login.tailscale.com/", "javascript:alert(1)", "https://login.tailscale.com/a/x#y"} {
		if officialLoginURL(u) {
			t.Errorf("accepted %s", u)
		}
	}
}

func TestNodeIsOptInAndDoesNotInheritCredentials(t *testing.T) {
	dir := t.TempDir()
	for _, k := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE", "TS_CONTROL_URL"} {
		t.Setenv(k, "")
	}
	n, err := NewNode(dir, "phoenix-mobile-test", testState{})
	if err != nil {
		t.Fatal(err)
	}
	defer n.Close()
	if n.Started() {
		t.Fatal("constructor started network")
	}
	if _, err = n.Status(); err == nil {
		t.Fatal("status implicitly started node")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatal("constructor wrote identity")
	}
	t.Setenv("TS_AUTHKEY", "fixture-never-used")
	if err = n.Start(); err == nil {
		t.Fatal("accepted inherited connection credential")
	}
	if n.Started() {
		t.Fatal("started despite disallowed environment")
	}
}
