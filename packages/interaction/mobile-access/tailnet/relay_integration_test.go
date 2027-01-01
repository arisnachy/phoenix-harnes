//go:build windows

package tailnet

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
	"testing"
	"time"
)

type fixtureIngress struct {
	net.Listener
	secret []byte
	seen   chan string
}

func (f *fixtureIngress) Accept() (net.Conn, error) {
	c, err := f.Listener.Accept()
	if err != nil {
		return nil, err
	}
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	header := make([]byte, 40)
	_, err = io.ReadFull(c, header)
	if err != nil || string(header[:4]) != "PHX1" || !bytes.Equal(header[4:36], f.secret) || !validPeer(net.IP(header[36:]).String()) {
		c.Close()
		return nil, &net.OpError{Op: "accept", Net: "tcp", Err: io.ErrUnexpectedEOF}
	}
	f.seen <- net.IP(header[36:]).String()
	c.SetReadDeadline(time.Time{})
	return c, nil
}

func TestRealEmbeddedPrivateRelay(t *testing.T) {
	if testing.Short() {
		t.Skip("local fixture")
	}
	netns.SetEnabled(false)
	defer netns.SetEnabled(true)
	derp := integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1")
	control := &testcontrol.Server{DERPMap: derp, DNSConfig: &tailcfg.DNSConfig{Proxied: true}, MagicDNSDomain: "phoenix-fixture.ts.net", Logf: logger.Discard}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	defer control.HTTPTestServer.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	create := func(host string) *tsnet.Server {
		dir := t.TempDir()
		state, err := NewWindowsState(dir)
		if err != nil {
			t.Fatal(err)
		}
		return &tsnet.Server{Dir: dir, Hostname: host, Store: stateAdapter{storage: state}, ControlURL: control.HTTPTestServer.URL, UserLogf: logger.Discard, Logf: logger.Discard}
	}
	desktop := create("phoenix-desktop-relay")
	server := &Node{server: desktop}
	defer server.Close()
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
		t.Fatal("desktop peer not assigned")
	}
	fixture, pin := tlsFixture(t, peer, false, func(http.ResponseWriter, *http.Request) {})
	cert := fixture.TLS.Certificates[0]
	fixture.Close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	secret := bytes.Repeat([]byte{0x7a}, 32)
	seen := make(chan string, 1)
	ingress := &fixtureIngress{Listener: listener, secret: secret, seen: seen}
	if err = server.AttachGateway(listener.Addr().(*net.TCPAddr).Port, hex.EncodeToString(secret)); err != nil {
		t.Fatal(err)
	}
	httpServer := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/command" || r.Header.Get("X-Phoenix-Signature") != "fixture-signature" {
			t.Error("wrong signed envelope")
			w.WriteHeader(403)
			return
		}
		w.Write([]byte("{\"ok\":true}"))
	}), ReadHeaderTimeout: 5 * time.Second}
	defer httpServer.Close()
	go httpServer.Serve(tls.NewListener(ingress, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13}))
	mobile := create("phoenix-mobile-relay")
	node := &Node{server: mobile}
	defer node.Close()
	ms, err := mobile.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var source string
	for _, ip := range ms.TailscaleIPs {
		if validPeer(ip.String()) {
			source = ip.String()
			break
		}
	}
	got, err := node.Post(peer, pin, "/command", "fixture-signature", []byte("{}"), 15000, 4096)
	if err != nil || string(got) != "{\"ok\":true}" {
		t.Fatalf("relay result %q %v", got, err)
	}
	select {
	case received := <-seen:
		if received != source {
			t.Fatalf("source %s vs %s", received, source)
		}
	case <-ctx.Done():
		t.Fatal("no authenticated relay")
	}
	server.StopGateway()
}
