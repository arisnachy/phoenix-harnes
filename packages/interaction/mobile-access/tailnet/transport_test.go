package tailnet

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testPeer = "100.64.5.1"

func tlsFixture(t *testing.T, ip string, expired bool, h http.HandlerFunc) (*httptest.Server, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	until := now.Add(time.Hour)
	if expired {
		until = now.Add(-time.Minute)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: now.Add(-time.Hour), NotAfter: until,
		IPAddresses: []net.IP{net.ParseIP(ip)}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewUnstartedServer(h)
	s.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, MinVersion: tls.VersionTLS13}
	s.StartTLS()
	t.Cleanup(s.Close)
	sum := sha256.Sum256(der)
	return s, hex.EncodeToString(sum[:])
}

func fixtureDial(t *testing.T, s *httptest.Server) func(context.Context, string, string) (net.Conn, error) {
	t.Helper()
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if network != "tcp" || address != testPeer+":29443" {
			t.Errorf("unexpected destination %s %s", network, address)
		}
		return (&net.Dialer{}).DialContext(ctx, "tcp", s.Listener.Addr().String())
	}
}

func TestOnlyExactPrivatePHOENIXPeer(t *testing.T) {
	pin := strings.Repeat("a", 64)
	for _, ip := range []string{"127.0.0.1", "192.168.1.7", "100.63.255.255", "100.128.0.0", "8.8.8.8", "100.064.5.1", "localhost", "100.64.5.1:29443", "::1"} {
		if _, err := NewTransport(ip, pin, nil); err == nil {
			t.Errorf("accepted %s", ip)
		}
	}
	for _, p := range []string{"", strings.Repeat("g", 64), strings.Repeat("a", 63)} {
		if _, err := NewTransport(testPeer, p, nil); err == nil {
			t.Errorf("accepted invalid fingerprint")
		}
	}
	if _, err := NewTransport(testPeer, pin, func(context.Context, string, string) (net.Conn, error) { return nil, context.Canceled }); err != nil {
		t.Fatal(err)
	}
}

func TestPinnedTLSAndSignedEnvelope(t *testing.T) {
	s, pin := tlsFixture(t, testPeer, false, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/command" || r.Method != "POST" || r.Header.Get("X-Phoenix-Signature") != "signed-envelope" {
			t.Errorf("wrong envelope")
		}
		if r.TLS.Version != tls.VersionTLS13 {
			t.Error("not TLS1.3")
		}
		w.Write([]byte("{\"ok\":true}"))
	})
	c, err := NewTransport(testPeer, pin, fixtureDial(t, s))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	got, err := c.Post(context.Background(), "/command", "signed-envelope", []byte("{}"), 4096)
	if err != nil || string(got) != "{\"ok\":true}" {
		t.Fatalf("result %q %v", got, err)
	}
}

func TestPinValidityAndHostnameAreAllRequired(t *testing.T) {
	for _, scenario := range []struct {
		name, ip          string
		expired, wrongPin bool
	}{
		{"wrong fingerprint", testPeer, false, true},
		{"wrong IP SAN", "100.64.5.2", false, false},
		{"expired", testPeer, true, false},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			s, pin := tlsFixture(t, scenario.ip, scenario.expired, func(w http.ResponseWriter, r *http.Request) { t.Error("unverified request reached server") })
			if scenario.wrongPin {
				pin = strings.Repeat("0", 64)
			}
			c, err := NewTransport(testPeer, pin, fixtureDial(t, s))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			if _, err = c.Post(context.Background(), "/command", "sig", []byte("{}"), 4096); err == nil {
				t.Fatal("accepted unverified peer")
			}
		})
	}
}

func TestNoRedirectOrOversizedResponse(t *testing.T) {
	s, pin := tlsFixture(t, testPeer, false, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/pair" {
			http.Redirect(w, r, "https://example.com/", http.StatusTemporaryRedirect)
			return
		}
		w.Write([]byte(strings.Repeat("x", 4097)))
	})
	c, err := NewTransport(testPeer, pin, fixtureDial(t, s))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	for _, path := range []string{"/pair", "/command", "/admin", "//example.com", "/command?other=1"} {
		if _, err = c.Post(context.Background(), path, "sig", []byte("{}"), 4096); err == nil {
			t.Errorf("accepted %s", path)
		}
	}
}
