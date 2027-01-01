package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
)

type privateNode interface {
	Start() error
	Status() (string, error)
	BeginLogin() error
	AttachGateway(int, string) error
	StopGateway()
	Close() error
}
type request struct {
	ID     string
	Action string
	Port   int
	Secret string
}
type response struct {
	ID     string
	OK     bool
	Status json.RawMessage
	Error  string
}

var validID = regexp.MustCompile("^[A-Za-z0-9_-]{1,64}$")
var validToken = regexp.MustCompile("^[a-f0-9]{64}$")

// Only the PHOENIX parent process has this stdio control channel. It is not
// an HTTP endpoint; no shell, network forwarding or credentials are accepted.
func serve(in io.Reader, out io.Writer, node privateNode) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 1024), 4096)
	enc := json.NewEncoder(out)
	quit := false
	defer func() {
		if !quit {
			_ = node.Close()
		}
	}()
	for scanner.Scan() {
		var req request
		r := response{}
		dec := json.NewDecoder(bytes.NewReader(scanner.Bytes()))
		dec.DisallowUnknownFields()
		var extra any
		if err := dec.Decode(&req); err != nil || dec.Decode(&extra) != io.EOF || !validID.MatchString(req.ID) || (req.Action != "attach-gateway" && (req.Port != 0 || req.Secret != "")) {
			r.Error = "invalid private control command"
		} else {
			r.ID = req.ID
			var err error
			switch req.Action {
			case "start":
				err = node.Start()
			case "status":
				var status string
				status, err = node.Status()
				if err == nil {
					if len(status) > 4096 || !json.Valid([]byte(status)) {
						err = errors.New("invalid status")
					} else {
						r.Status = json.RawMessage(status)
					}
				}
			case "login":
				err = node.BeginLogin()
			case "attach-gateway":
				if req.Port < 1024 || req.Port > 65535 || req.Port == 3080 || req.Port == 29443 || !validToken.MatchString(req.Secret) {
					err = errors.New("invalid gateway")
				} else {
					err = node.AttachGateway(req.Port, req.Secret)
				}
			case "stop-gateway":
				node.StopGateway()
			case "close":
				err = node.Close()
			case "quit":
				err = node.Close()
				quit = true
			default:
				err = errors.New("unsupported control")
			}
			r.OK = err == nil
			if err != nil {
				r.Error = "private control unavailable"
			}
		}
		if err := enc.Encode(r); err != nil {
			return err
		}
		if quit {
			return nil
		}
	}
	return scanner.Err()
}
