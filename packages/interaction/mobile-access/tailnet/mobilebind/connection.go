// Package mobilebind is the small gomobile ABI for PHOENIX's native APK.
// It deliberately exposes no raw sockets, forwarding, arbitrary URLs or keys.
package mobilebind

import tailnet "phoenix.local/embedded-tailnet"

// State is implemented by the Java Android Keystore-backed state adapter.
// A nil buffer is the engine's explicit deletion operation.
type State interface {
	Read(key string) ([]byte, error)
	Write(key string, value []byte) error
}

type Connection struct{ node *tailnet.Node }

func NewConnection(dir, hostname string, state State) (*Connection, error) {
	n, err := tailnet.NewNode(dir, hostname, state)
	if err != nil {
		return nil, err
	}
	return &Connection{node: n}, nil
}
func (c *Connection) Start() error            { return c.node.Start() }
func (c *Connection) Status() (string, error) { return c.node.Status() }
func (c *Connection) BeginLogin() error       { return c.node.BeginLogin() }
func (c *Connection) Post(peer, pin, path, signature string, body []byte, timeoutMillis, maxBytes int64) ([]byte, error) {
	return c.node.Post(peer, pin, path, signature, body, timeoutMillis, maxBytes)
}
func (c *Connection) Close() error { return c.node.Close() }
