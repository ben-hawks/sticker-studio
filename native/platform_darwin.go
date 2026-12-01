//go:build darwin

package main

import (
	"os"
	"os/exec"
	"strings"
)

func platformCommand([]string) bool { return false }

func openApp(url string) {
	for _, app := range []string{"Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser", "Arc"} {
		for _, dir := range []string{"/Applications", os.Getenv("HOME") + "/Applications"} {
			if _, err := os.Stat(dir + "/" + app + ".app"); err == nil {
				if exec.Command("open", "-na", dir+"/"+app+".app", "--args", "--app="+url, "--new-window").Start() == nil {
					return
				}
			}
		}
	}
	// Safari has no WebUSB / Web Bluetooth; still open something so the user sees a message
	exec.Command("open", url).Start()
}

func showError(msg string) {
	esc := strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(msg)
	exec.Command("osascript", "-e", `display alert "Sticker Studio" message "`+esc+`" as critical`).Run()
}
