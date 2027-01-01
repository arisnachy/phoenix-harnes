package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

type fakeNode struct{ started, login, closed, relayCalls, stopCalls int }

func (f *fakeNode) Start() error { f.started++; return nil }
func (f *fakeNode) Status() (string, error) {
	return "{\"State\":\"Running\",\"Address\":\"100.64.1.1\",\"LoginURL\":\"\"}", nil
}
func (f *fakeNode) BeginLogin() error { f.login++; return nil }
func (f *fakeNode) Close() error      { f.closed++; return nil }

func TestParentOnlyFixedCommands(t *testing.T) {
	f := &fakeNode{}
	in := strings.NewReader("{\"id\":\"1\",\"action\":\"status\"}\n" +
		"{\"id\":\"2\",\"action\":\"start\"}\n" +
		"{\"id\":\"3\",\"action\":\"login\"}\n" +
		"{\"id\":\"4\",\"action\":\"connect\",\"url\":\"https://outside.example\"}\n" +
		"{\"id\":\"5\",\"action\":\"close\"}\n" +
		"{\"id\":\"6\",\"action\":\"quit\"}\n")
	var b bytes.Buffer
	if err := serve(in, &b, f); err != nil {
		t.Fatal(err)
	}
	if f.started != 1 || f.login != 1 || f.closed != 2 {
		t.Fatalf("unexpected effects: %+v", f)
	}
	lines := strings.Split(strings.TrimSpace(b.String()), "\n")
	if len(lines) != 6 {
		t.Fatalf("responses %q", b.String())
	}
	for i, line := range lines {
		var r struct {
			ID     string
			OK     bool
			Status json.RawMessage
		}
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			t.Fatal(err)
		}
		if r.OK != (i != 3) {
			t.Fatalf("wrong command result %d", i)
		}
		if i == 0 && len(r.Status) == 0 {
			t.Fatal("missing status")
		}
	}
}

// Gateway startup is narrowly scoped to an ephemeral loopback port; the token
// must not be echoed into status or error replies.
func TestGatewayOnlyExplicit(t *testing.T) {
	f := &fakeNode{}
	token := strings.Repeat("a", 64)
	input := strings.NewReader("{\"id\":\"1\",\"action\":\"attach-gateway\",\"port\":43210,\"secret\":\"" + token + "\"}\n" +
		"{\"id\":\"2\",\"action\":\"attach-gateway\",\"port\":3080,\"secret\":\"" + token + "\"}\n" +
		"{\"id\":\"3\",\"action\":\"start\",\"port\":43210,\"secret\":\"" + token + "\"}\n" +
		"{\"id\":\"4\",\"action\":\"stop-gateway\"}\n")
	var b bytes.Buffer
	if err := serve(input, &b, f); err != nil {
		t.Fatal(err)
	}
	if f.relayCalls != 1 || f.stopCalls != 1 || f.started != 0 {
		t.Fatalf("unexpected gateway effects: %+v", f)
	}
	if strings.Contains(b.String(), token) {
		t.Fatal("control response exposes private token")
	}
}
func (f *fakeNode) AttachGateway(port int, secret string) error { f.relayCalls++; return nil }
func (f *fakeNode) StopGateway()                                { f.stopCalls++ }
