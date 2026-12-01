package main

import (
	"log"
	"os"
	"os/exec"
)

// launch starts the first browser that exists, in app mode (its own window, no tabs/address bar).
func launch(candidates []string, url string, fallback func()) {
	for _, c := range candidates {
		path := c
		if _, err := os.Stat(c); err != nil {
			if p, err := exec.LookPath(c); err == nil {
				path = p
			} else {
				continue
			}
		}
		cmd := exec.Command(path, "--app="+url, "--new-window")
		if err := cmd.Start(); err == nil {
			log.Printf("opened app window with %s", path)
			go cmd.Wait()
			return
		}
	}
	log.Printf("no Chromium-based browser found; using the default browser")
	fallback()
}
