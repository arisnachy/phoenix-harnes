//go:build windows

package main

import (
	"flag"
	"fmt"
	"os"

	tailnet "phoenix.local/embedded-tailnet"
)

func main() {
	dir := flag.String("state-dir", "", "PHOENIX private state directory")
	hostname := flag.String("hostname", "", "PHOENIX private node hostname")
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "Invalid private link options")
		os.Exit(2)
	}
	state, err := tailnet.NewWindowsState(*dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Private identity storage unavailable")
		os.Exit(2)
	}
	node, err := tailnet.NewNode(*dir, *hostname, state)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Private connection configuration invalid")
		os.Exit(2)
	}
	if err = serve(os.Stdin, os.Stdout, node); err != nil {
		fmt.Fprintln(os.Stderr, "Private control channel stopped")
		os.Exit(1)
	}
}
