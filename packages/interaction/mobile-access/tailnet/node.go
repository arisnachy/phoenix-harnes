package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"tailscale.com/feature/buildfeatures"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// SecureState is implemented by the platform's protected local storage.
// Android uses a Keystore-backed encrypted store; Windows uses DPAPI.
// The network engine does not persist account passwords or export its state.
type SecureState interface {
	Read(key string) ([]byte, error)
	Write(key string, value []byte) error
}

type stateAdapter struct{ storage SecureState }

func (s stateAdapter) ReadState(key ipn.StateKey) ([]byte, error) {
	b, err := s.storage.Read(string(key))
	if err != nil {
		return nil, err
	}
	if b == nil {
		return nil, ipn.ErrStateNotExist
	}
	return append([]byte{}, b...), nil
}
func (s stateAdapter) WriteState(key ipn.StateKey, value []byte) error {
	if value == nil {
		return s.storage.Write(string(key), nil)
	}
	return s.storage.Write(string(key), append([]byte{}, value...))
}

var hostnamePattern = regexp.MustCompile("^(phoenix-mobile|phoenix-desktop)-[a-z0-9]{1,24}$")

// Node is an app-scoped private overlay endpoint, not an Android VPN or a
// system-wide proxy. Construction has no network or filesystem side effects.
type Node struct {
	mu            sync.Mutex
	dir, hostname string
	storage       SecureState
	server        *tsnet.Server
	relay         *gatewayRelay
}

func NewNode(dir, hostname string, storage SecureState) (*Node, error) {
	if !filepath.IsAbs(dir) || !hostnamePattern.MatchString(hostname) || storage == nil {
		return nil, errors.New("invalid private node configuration")
	}
	return &Node{dir: dir, hostname: hostname, storage: storage}, nil
}

func officialLoginURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && u.Scheme == "https" && u.Host == "login.tailscale.com" && u.User == nil && u.Fragment == "" &&
		strings.HasPrefix(u.EscapedPath(), "/a/") && len(u.EscapedPath()) > 3
}

func (n *Node) Started() bool { n.mu.Lock(); defer n.mu.Unlock(); return n.server != nil }

// Start is called only after the platform setup has been explicitly enabled,
// or on recovery of that durable opt-in. Never accept ambient Tailscale keys.
func (n *Node) Start() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.server != nil {
		return nil
	}
	for _, name := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE", "TS_CONTROL_URL"} {
		if os.Getenv(name) != "" {
			return errors.New("ambient Tailscale credentials or configuration not allowed")
		}
	}
	if buildfeatures.HasLogTail {
		return errors.New("private network build must omit diagnostic upload")
	}
	s := &tsnet.Server{
		Dir: n.dir, Hostname: n.hostname, Store: stateAdapter{storage: n.storage},
		ControlURL: ipn.DefaultControlURL,
		UserLogf:   func(string, ...any) {},
		Logf:       func(string, ...any) {},
	}
	if err := s.Start(); err != nil {
		_ = s.Close()
		return errors.New("private network start failed")
	}
	n.server = s
	return nil
}

func (n *Node) current() (*tsnet.Server, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.server == nil {
		return nil, errors.New("private network not enabled")
	}
	return n.server, nil
}

// Status includes only this endpoint's state, its private address and a
// validated official login URL, never other devices, identity data or keys.
func (n *Node) Status() (string, error) {
	s, err := n.current()
	if err != nil {
		return "", err
	}
	lc, err := s.LocalClient()
	if err != nil {
		return "", errors.New("private network backend unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status, err := lc.StatusWithoutPeers(ctx)
	if err != nil {
		return "", errors.New("private network status unavailable")
	}
	result := struct {
		State    string
		Address  string
		LoginURL string
	}{
		State: status.BackendState,
	}
	for _, ip := range status.TailscaleIPs {
		if validPeer(ip.String()) {
			result.Address = ip.String()
			break
		}
	}
	if officialLoginURL(status.AuthURL) {
		result.LoginURL = status.AuthURL
	}
	b, err := json.Marshal(result)
	return string(b), err
}

// BeginLogin initiates official interactive authentication. The returned
// Status login URL is opened by the user's browser, not a custom form.
func (n *Node) BeginLogin() error {
	s, err := n.current()
	if err != nil {
		return err
	}
	lc, err := s.LocalClient()
	if err != nil {
		return errors.New("private network backend unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err = lc.StartLoginInteractive(ctx); err != nil {
		return errors.New("official login unavailable")
	}
	return nil
}

// Post is suitable for binding via gomobile. It performs the already-signed
// PHOENIX wire request over tsnet and validates the existing TLS pin.
func (n *Node) Post(peer, pin, path, signature string, body []byte, timeoutMillis, maxBytes int64) ([]byte, error) {
	if timeoutMillis < 1 || timeoutMillis > 95000 {
		return nil, errors.New("invalid private request timeout")
	}
	s, err := n.current()
	if err != nil {
		return nil, err
	}
	transport, err := NewTransport(peer, pin, s.Dial)
	if err != nil {
		return nil, err
	}
	defer transport.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMillis)*time.Millisecond)
	defer cancel()
	return transport.Post(ctx, path, signature, body, maxBytes)
}

// Close does not erase the encrypted platform identity, revoke a device, log
// out of the account or alter other VPNs. Explicit unpairing is separate.
func (n *Node) Close() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.server == nil {
		return nil
	}
	n.stopGatewayLocked()
	err := n.server.Close()
	n.server = nil
	return err
}
