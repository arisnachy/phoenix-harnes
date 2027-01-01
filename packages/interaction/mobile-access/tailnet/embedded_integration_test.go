//go:build windows

package tailnet

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

// Two genuine tsnet servers, a local-only fake control plane and DERP/STUN.
// No registration with an external account, no Tailscale daemon, no VPN and
// no PHOENIX production pairing or port. The node and TLS identities survive a
// cold recreation of the embedded mobile client.
func TestRealEmbeddedPrivateTransport(t *testing.T) {
	if testing.Short() {
		t.Skip("local test overlay integration")
	}
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	derp := integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1")
	control := &testcontrol.Server{DERPMap: derp, DNSConfig: &tailcfg.DNSConfig{Proxied: true}, MagicDNSDomain: "phoenix-fixture.ts.net", Logf: logger.Discard}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	newServer := func(dir, host string, store SecureState) *tsnet.Server {
		return &tsnet.Server{
			Dir: dir, Hostname: host, Store: stateAdapter{storage: store}, ControlURL: control.HTTPTestServer.URL,
			UserLogf: logger.Discard, Logf: logger.Discard,
		}
	}
	desktopDir := t.TempDir()
	desktopState, err := NewWindowsState(desktopDir)
	if err != nil {
		t.Fatal(err)
	}
	desktop := newServer(desktopDir, "phoenix-desktop-test", desktopState)
	defer desktop.Close()
	ds, err := desktop.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var peer string
	for _, ip := range ds.TailscaleIPs {
		if validPeer(ip.String()) {
			peer = ip.String()
			break
		}
	}
	if peer == "" {
		t.Fatal("no private desktop address")
	}
	fixture, pin := tlsFixture(t, peer, false, func(http.ResponseWriter, *http.Request) {})
	cert := fixture.TLS.Certificates[0]
	fixture.Close()
	listener, err := desktop.Listen("tcp", net.JoinHostPort(peer, port))
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	httpServer := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/command" || r.Header.Get("X-Phoenix-Signature") != "fixture-signature" {
			t.Error("wrong PHOENIX envelope")
			w.WriteHeader(403)
			return
		}
		w.Write([]byte("{\"ok\":true}"))
	}), ReadHeaderTimeout: 5 * time.Second}
	defer httpServer.Close()
	go httpServer.Serve(tls.NewListener(listener, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13}))

	dir := t.TempDir()
	var previous string
	for cycle := 0; cycle < 2; cycle++ {
		state, err := NewWindowsState(dir)
		if err != nil {
			t.Fatal(err)
		}
		s := newServer(dir, "phoenix-mobile-test", state)
		n := &Node{server: s}
		st, err := s.Up(ctx)
		if err != nil {
			n.Close()
			t.Fatal(err)
		}
		var address string
		for _, ip := range st.TailscaleIPs {
			if validPeer(ip.String()) {
				address = ip.String()
				break
			}
		}
		if address == "" || cycle > 0 && address != previous {
			n.Close()
			t.Fatal("mobile node address changed")
		}
		previous = address
		got, err := n.Post(peer, pin, "/command", "fixture-signature", []byte("{}"), 15000, 4096)
		closeErr := n.Close()
		if err != nil || string(got) != "{\"ok\":true}" || closeErr != nil {
			t.Fatalf("cycle %d: %q, %v, close %v", cycle, got, err, closeErr)
		}
	}
}
