//go:build linux

package main

import (
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const udevRuleName = "70-sticker-studio.rules"

// Grants the logged-in user access to Silhouette cutters only. Nothing is unbound; the kernel's
// printer driver keeps the device (that's what the direct connection uses).
const udevRule = `# Sticker Studio: let the logged-in user talk to Silhouette cutters (vendor 0b4d, 3844).
SUBSYSTEM=="usbmisc", KERNEL=="lp[0-9]*", ATTRS{idVendor}=="0b4d", TAG+="uaccess"
SUBSYSTEM=="usbmisc", KERNEL=="lp[0-9]*", ATTRS{idVendor}=="3844", TAG+="uaccess"
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="0b4d", TAG+="uaccess"
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="3844", TAG+="uaccess"
`

func platformCommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "--install":
		check(install())
	case "--uninstall":
		check(uninstall())
	case "--udev-rule":
		fmt.Print(udevRule)
	default:
		return false
	}
	return true
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func home(p ...string) string { h, _ := os.UserHomeDir(); return filepath.Join(append([]string{h}, p...)...) }

func install() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	self, _ = filepath.EvalSymlinks(self)
	bin := home(".local", "bin", "sticker-studio")
	if self != bin && !strings.HasPrefix(self, "/usr/") && !strings.HasPrefix(self, "/opt/") {
		if err := copyFile(self, bin, 0o755); err != nil {
			return err
		}
		fmt.Println("installed", bin)
	} else {
		bin = self
	}
	icon, _ := fs.ReadFile(webFS, "web/assets/icon-512.png")
	iconPath := home(".local", "share", "icons", "hicolor", "512x512", "apps", "sticker-studio.png")
	_ = os.MkdirAll(filepath.Dir(iconPath), 0o755)
	_ = os.WriteFile(iconPath, icon, 0o644)
	desktop := home(".local", "share", "applications", "sticker-studio.desktop")
	_ = os.MkdirAll(filepath.Dir(desktop), 0o755)
	if err := os.WriteFile(desktop, []byte(desktopEntry(bin)), 0o644); err != nil {
		return err
	}
	fmt.Println("added menu entry", desktop)

	if _, err := os.Stat("/usr/lib/udev/rules.d/" + udevRuleName); err == nil {
		fmt.Println("USB access rule already installed (by the .deb package)")
	} else if err := installRule(); err != nil {
		fmt.Println("Skipped the USB access rule:", err)
		fmt.Println("Bluetooth still works. To enable USB later, run: sticker-studio --install")
	} else {
		fmt.Println("installed /etc/udev/rules.d/" + udevRuleName + ". Unplug and replug the cutter.")
	}
	fmt.Println("Done. Launch Sticker Studio from your app menu.")
	return nil
}

func installRule() error {
	tmp, err := os.CreateTemp("", "sticker-studio-*.rules")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	tmp.WriteString(udevRule)
	tmp.Close()
	os.Chmod(tmp.Name(), 0o644)
	script := fmt.Sprintf("install -m 0644 %q /etc/udev/rules.d/%s && udevadm control --reload-rules && udevadm trigger --subsystem-match=usb --subsystem-match=usbmisc",
		tmp.Name(), udevRuleName)
	fmt.Println("Installing the USB access rule for Silhouette cutters (asks for your password)…")
	return runRoot(script)
}

func uninstall() error {
	for _, p := range []string{home(".local", "share", "applications", "sticker-studio.desktop"),
		home(".local", "share", "icons", "hicolor", "512x512", "apps", "sticker-studio.png"), home(".local", "bin", "sticker-studio")} {
		if os.Remove(p) == nil {
			fmt.Println("removed", p)
		}
	}
	if _, err := os.Stat("/etc/udev/rules.d/" + udevRuleName); err == nil {
		if err := runRoot("rm -f /etc/udev/rules.d/" + udevRuleName + " && udevadm control --reload-rules"); err != nil {
			return err
		}
		fmt.Println("removed /etc/udev/rules.d/" + udevRuleName)
	}
	return nil
}

func runRoot(script string) error {
	var cmd *exec.Cmd
	if os.Geteuid() == 0 {
		cmd = exec.Command("sh", "-c", script)
	} else if _, err := exec.LookPath("pkexec"); err == nil && os.Getenv("DISPLAY")+os.Getenv("WAYLAND_DISPLAY") != "" {
		cmd = exec.Command("pkexec", "sh", "-c", script)
	} else if _, err := exec.LookPath("sudo"); err == nil {
		cmd = exec.Command("sudo", "sh", "-c", script)
	} else {
		return fmt.Errorf("needs root; run as root: sticker-studio --install")
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

func desktopEntry(bin string) string {
	return fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=Sticker Studio
Comment=Print-and-cut stickers with Silhouette cutters
Exec=%s
Icon=sticker-studio
Terminal=false
Categories=Graphics;
`, bin)
}

func copyFile(src, dst string, mode os.FileMode) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp := dst + ".new"
	if err := os.WriteFile(tmp, b, mode); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

func openApp(url string) {
	launch([]string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
		"microsoft-edge-stable", "brave-browser", "vivaldi"}, url, func() { exec.Command("xdg-open", url).Start() })
}

func showError(msg string) {
	for _, c := range [][]string{{"zenity", "--error", "--title=Sticker Studio", "--text=" + msg},
		{"kdialog", "--error", msg, "--title", "Sticker Studio"}, {"notify-send", "Sticker Studio", msg}} {
		if _, err := exec.LookPath(c[0]); err == nil {
			exec.Command(c[0], c[1:]...).Run()
			return
		}
	}
}
