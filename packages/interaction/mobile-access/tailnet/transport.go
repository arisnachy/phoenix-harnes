package tailnet

// The PHOENIX envelope is signed by Android's existing Keystore identity. This
// transport only changes how the TLS connection reaches the private peer.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

const port = "29443"
const maxEnvelope = 4 * 1024 * 1024

var overlay = netip.MustParsePrefix("100.64.0.0/10")

type Transport struct {
	base string
	http *http.Client
	conn *http.Transport
}

func validPeer(peer string) bool {
	ip, err := netip.ParseAddr(peer)
	return err == nil && ip.Is4() && ip.String() == peer && overlay.Contains(ip)
}

// NewTransport accepts only the exact private IPv4 PHOENIX gateway, the
// existing certificate fingerprint, and the embedded tailnet's Dial function.
// There is no OS-network fallback, proxy, public endpoint or generic tunnel.
func NewTransport(peer, fingerprint string, dial func(context.Context, string, string) (net.Conn, error)) (*Transport, error) {
	pin, err := hex.DecodeString(fingerprint)
	if !validPeer(peer) || err != nil || len(pin) != sha256.Size || fingerprint != strings.ToLower(fingerprint) || dial == nil {
		return nil, errors.New("invalid PHOENIX private peer")
	}
	address := net.JoinHostPort(peer, port)
	conn := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, dest string) (net.Conn, error) {
			if network != "tcp" || dest != address {
				return nil, errors.New("unexpected private destination")
			}
			return dial(ctx, network, dest)
		},
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS13,
			ServerName: peer,
			// The gateway certificate is deliberately self-signed. Verify the
			// pinned leaf, exact IP SAN and validity before sending any bytes,
			// rather than delegating trust to public certificate authorities.
			InsecureSkipVerify: true,
			VerifyConnection: func(state tls.ConnectionState) error {
				if len(state.PeerCertificates) == 0 {
					return errors.New("no gateway certificate")
				}
				cert := state.PeerCertificates[0]
				sum := sha256.Sum256(cert.Raw)
				now := time.Now()
				if subtle.ConstantTimeCompare(sum[:], pin) != 1 || now.Before(cert.NotBefore) || !now.Before(cert.NotAfter) {
					return errors.New("gateway certificate not verified")
				}
				return cert.VerifyHostname(peer)
			},
		},
		TLSHandshakeTimeout: 8 * time.Second,
		IdleConnTimeout:     30 * time.Second,
		MaxIdleConns:        2,
		MaxIdleConnsPerHost: 2,
		MaxConnsPerHost:     2,
	}
	return &Transport{base: "https://" + address, conn: conn, http: &http.Client{
		Transport: conn, Timeout: 95 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

// Post sends only PHOENIX pairing and command envelopes. The caller supplies an
// already-signed envelope; the native network layer never stores private keys.
func (c *Transport) Post(ctx context.Context, path, signature string, body []byte, limit int64) ([]byte, error) {
	if c == nil || (path != "/pair" && path != "/command") || signature == "" || len(signature) > 2048 || len(body) > maxEnvelope || limit < 1 || limit > maxEnvelope {
		return nil, errors.New("invalid PHOENIX request")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Phoenix-Signature", signature)
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("private gateway rejected request")
	}
	result, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(result)) > limit {
		return nil, errors.New("private gateway response too large")
	}
	return result, nil
}

func (c *Transport) Close() {
	if c != nil {
		c.conn.CloseIdleConnections()
	}
}
