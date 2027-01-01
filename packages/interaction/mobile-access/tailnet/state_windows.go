//go:build windows

package tailnet

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

const maxStateBytes = 4 * 1024 * 1024

// WindowsState stores only encrypted Tailscale library state, protected by
// Windows DPAPI for the current user (not machine-wide). It is not a key export.
type WindowsState struct {
	mu  sync.Mutex
	dir string
}

func NewWindowsState(dir string) (*WindowsState, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("invalid private state directory")
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("private state directory unavailable")
	}
	return &WindowsState{dir: dir}, nil
}

func (s *WindowsState) location(key string) (string, []byte, error) {
	if key == "" || len(key) > 1024 {
		return "", nil, errors.New("invalid private state key")
	}
	sum := sha256.Sum256([]byte("PHOENIX-Tailnet-Windows-v1:" + key))
	return filepath.Join(s.dir, hex.EncodeToString(sum[:])+".dpapi"), sum[:], nil
}

func dataBlob(b []byte) windows.DataBlob {
	if len(b) == 0 {
		return windows.DataBlob{}
	}
	return windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}
func dpapi(protect bool, value, entropy []byte) ([]byte, error) {
	in, ent := dataBlob(value), dataBlob(entropy)
	var out windows.DataBlob
	var err error
	if protect {
		err = windows.CryptProtectData(&in, nil, &ent, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, &ent, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	if err != nil {
		return nil, errors.New("private identity protection failed")
	}
	if out.Data == nil {
		return nil, errors.New("protected identity unavailable")
	}
	defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(out.Data))))
	return append([]byte{}, unsafe.Slice(out.Data, int(out.Size))...), nil
}

func (s *WindowsState) Read(key string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	path, entropy, err := s.location(key)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxStateBytes+65536 {
		return nil, errors.New("private identity file unavailable")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	plain, err := dpapi(false, data, entropy)
	if err != nil || len(plain) > maxStateBytes {
		return nil, errors.New("private identity invalid")
	}
	return plain, nil
}
func (s *WindowsState) Write(key string, value []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	path, entropy, err := s.location(key)
	if err != nil {
		return err
	}
	if value == nil {
		err = os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if len(value) > maxStateBytes {
		return errors.New("private identity too large")
	}
	data, err := dpapi(true, value, entropy)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.dir, "state-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err = tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	from, err := windows.UTF16PtrFromString(tmp.Name())
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	return windows.MoveFileEx(from, to, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH)
}
