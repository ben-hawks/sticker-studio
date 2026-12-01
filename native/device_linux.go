//go:build linux

package main

// Direct access through the kernel's own USB printer driver (usblp): /dev/usb/lpN.
// Nothing is unbound or reconfigured; `sticker-studio --install` (or the .deb) only adds a udev rule
// that lets the logged-in user open Silhouette devices.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const directSupported = true
const driverName = "Linux USB printer driver (usblp)"

func readHex(path string) uint16 {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	v, _ := strconv.ParseUint(strings.TrimSpace(string(b)), 16, 16)
	return uint16(v)
}

func listDevices() ([]DeviceInfo, error) {
	nodes, _ := filepath.Glob("/sys/class/usbmisc/lp*")
	var out []DeviceInfo
	for _, n := range nodes {
		intf, err := filepath.EvalSymlinks(filepath.Join(n, "device"))
		if err != nil {
			continue
		}
		dev := filepath.Dir(intf) // usb device directory holds idVendor/idProduct
		vid, pid := readHex(filepath.Join(dev, "idVendor")), readHex(filepath.Join(dev, "idProduct"))
		if !cutterVendors[vid] {
			continue
		}
		out = append(out, DeviceInfo{ID: "/dev/usb/" + filepath.Base(n), Name: modelName(vid, pid), VID: vid, PID: pid})
	}
	return out, nil
}

type lpPort struct{ f *os.File }

func openDevice(path string) (Port, error) {
	if !strings.HasPrefix(path, "/dev/usb/lp") {
		return nil, errors.New("not a printer device")
	}
	f, err := os.OpenFile(path, os.O_RDWR|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			return nil, fmt.Errorf("no permission to open %s. Run `sticker-studio --install` once (or install the .deb), then replug the cutter", path)
		}
		if errors.Is(err, syscall.EBUSY) {
			return nil, errors.New("the cutter is in use by another program")
		}
		return nil, err
	}
	return &lpPort{f: f}, nil
}

func (p *lpPort) Read(b []byte) (int, error) {
	n, err := p.f.Read(b)
	if n == 0 && (err == nil || errors.Is(err, io.EOF) || errors.Is(err, syscall.EAGAIN)) {
		return 0, io.EOF
	}
	return n, err
}

func (p *lpPort) Write(b []byte) (int, error) {
	// usblp may accept partial writes or return EAGAIN while the cutter's buffer is full
	total := 0
	deadline := time.Now().Add(5 * time.Minute)
	for total < len(b) {
		n, err := p.f.Write(b[total:])
		total += n
		if err != nil {
			if errors.Is(err, syscall.EAGAIN) && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
				continue
			}
			return total, err
		}
	}
	return total, nil
}

func (p *lpPort) Cancel()      {}
func (p *lpPort) Close() error { return p.f.Close() }
