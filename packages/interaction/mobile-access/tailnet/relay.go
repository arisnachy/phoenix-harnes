package tailnet

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

type gatewayRelay struct {
	mu        sync.Mutex
	listener  net.Listener
	localPort int
	token     [32]byte
	closed    bool
	active    map[net.Conn]struct{}
	slots     chan struct{}
}

// AttachGateway opens only PHOENIX's app-scoped tailnet port, forwarding
// encrypted TLS bytes to the parent's authenticated ephemeral loopback ingress.
// The token is per parent process; it is never a Tailscale credential.
func (n *Node) AttachGateway(localPort int, secretHex string) error {
	token, err := hex.DecodeString(secretHex)
	if err != nil || len(token) != 32 || secretHex != strings.ToLower(secretHex) || localPort < 1024 || localPort > 65535 || localPort == 3080 || localPort == 29443 {
		return errors.New("invalid private gateway")
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.server == nil || n.relay != nil {
		return errors.New("private gateway unavailable")
	}
	lc, err := n.server.LocalClient()
	if err != nil {
		return errors.New("private gateway backend unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status, err := lc.StatusWithoutPeers(ctx)
	if err != nil || status.BackendState != "Running" {
		return errors.New("private gateway not connected")
	}
	var peer string
	for _, ip := range status.TailscaleIPs {
		if validPeer(ip.String()) {
			peer = ip.String()
			break
		}
	}
	if peer == "" {
		return errors.New("private gateway address unavailable")
	}
	listener, err := n.server.Listen("tcp", net.JoinHostPort(peer, port))
	if err != nil {
		return errors.New("private gateway listener unavailable")
	}
	r := &gatewayRelay{listener: listener, localPort: localPort, active: map[net.Conn]struct{}{}, slots: make(chan struct{}, 16)}
	copy(r.token[:], token)
	n.relay = r
	go r.accept()
	return nil
}
func (n *Node) StopGateway() { n.mu.Lock(); defer n.mu.Unlock(); n.stopGatewayLocked() }
func (n *Node) stopGatewayLocked() {
	if n.relay != nil {
		n.relay.close()
		n.relay = nil
	}
}

func (r *gatewayRelay) accept() {
	for {
		socket, err := r.listener.Accept()
		if err != nil {
			return
		}
		select {
		case r.slots <- struct{}{}:
			go func() { defer func() { <-r.slots }(); r.forward(socket) }()
		default:
			socket.Close()
		}
	}
}
func (r *gatewayRelay) track(conn net.Conn) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return false
	}
	r.active[conn] = struct{}{}
	return true
}
func (r *gatewayRelay) untrack(conn net.Conn) { r.mu.Lock(); delete(r.active, conn); r.mu.Unlock() }
func (r *gatewayRelay) forward(remote net.Conn) {
	defer remote.Close()
	peer, err := netip.ParseAddrPort(remote.RemoteAddr().String())
	if err != nil || !validPeer(peer.Addr().String()) || !r.track(remote) {
		return
	}
	defer r.untrack(remote)
	local, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(r.localPort)), 5*time.Second)
	if err != nil {
		return
	}
	defer local.Close()
	if !r.track(local) {
		return
	}
	defer r.untrack(local)
	var prefix [40]byte
	copy(prefix[:4], []byte("PHX1"))
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	copy(prefix[4:36], r.token[:])
	r.mu.Unlock()
	ip := peer.Addr().As4()
	copy(prefix[36:], ip[:])
	local.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err = io.Copy(local, bytes.NewReader(prefix[:])); err != nil {
		return
	}
	local.SetWriteDeadline(time.Time{})
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(local, remote); done <- struct{}{} }()
	go func() { _, _ = io.Copy(remote, local); done <- struct{}{} }()
	<-done
	remote.Close()
	local.Close()
	<-done
}
func (r *gatewayRelay) close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	r.closed = true
	r.listener.Close()
	for conn := range r.active {
		conn.Close()
	}
	for i := range r.token {
		r.token[i] = 0
	}
}
