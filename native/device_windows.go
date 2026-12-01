//go:build windows

package main

// Direct access through Windows' built-in USB printer driver (usbprint.sys): enumerate the USBPRINT
// device interface class and open the interface path with CreateFile. No WinUSB / Zadig needed.
// Silhouette Studio must not have the cutter open at the same time (exclusive access).

import (
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/windows"
)

const directSupported = true
const driverName = "Windows USB printer driver (usbprint)"

// GUID_DEVINTERFACE_USBPRINT {28d78fad-5a12-11d1-ae5b-0000f803a8c2}
var guidUSBPrint = windows.GUID{Data1: 0x28d78fad, Data2: 0x5a12, Data3: 0x11d1,
	Data4: [8]byte{0xae, 0x5b, 0x00, 0x00, 0xf8, 0x03, 0xa8, 0xc2}}

var vidPid = regexp.MustCompile(`vid_([0-9a-f]{4})&pid_([0-9a-f]{4})`)

func listDevices() ([]DeviceInfo, error) {
	paths, err := windows.CM_Get_Device_Interface_List("", &guidUSBPrint, windows.CM_GET_DEVICE_INTERFACE_LIST_PRESENT)
	if err != nil {
		return nil, fmt.Errorf("listing USB printers: %w", err)
	}
	var out []DeviceInfo
	for _, p := range paths {
		m := vidPid.FindStringSubmatch(strings.ToLower(p))
		if m == nil {
			continue
		}
		v, _ := strconv.ParseUint(m[1], 16, 16)
		d, _ := strconv.ParseUint(m[2], 16, 16)
		if !cutterVendors[uint16(v)] {
			continue
		}
		out = append(out, DeviceInfo{ID: p, Name: modelName(uint16(v), uint16(d)), VID: uint16(v), PID: uint16(d)})
	}
	return out, nil
}

// winPort uses overlapped I/O so a read can stay pending while writes go out.
// Buffers and OVERLAPPED structs live on the heap (struct fields) because the kernel
// writes to them asynchronously; Go never moves heap objects.
type winPort struct {
	h          windows.Handle
	rov, wov   *windows.Overlapped
	rbuf, wbuf []byte
	wmu        sync.Mutex
	closeOnce  sync.Once
}

func openDevice(path string) (Port, error) {
	if !strings.Contains(strings.ToLower(path), "vid_") {
		return nil, errors.New("not a USB device path")
	}
	h, err := windows.CreateFile(windows.StringToUTF16Ptr(path),
		windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		if errors.Is(err, windows.ERROR_ACCESS_DENIED) || errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			return nil, errors.New("the cutter is in use by another program. Close Silhouette Studio and try again")
		}
		return nil, err
	}
	rev, err1 := windows.CreateEvent(nil, 1, 0, nil)
	wev, err2 := windows.CreateEvent(nil, 1, 0, nil)
	if err1 != nil || err2 != nil {
		windows.CloseHandle(h)
		return nil, errors.New("CreateEvent failed")
	}
	return &winPort{h: h, rov: &windows.Overlapped{HEvent: rev}, wov: &windows.Overlapped{HEvent: wev},
		rbuf: make([]byte, 512)}, nil
}

func (p *winPort) Read(b []byte) (int, error) {
	windows.ResetEvent(p.rov.HEvent)
	var n uint32
	err := windows.ReadFile(p.h, p.rbuf, &n, p.rov)
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		err = windows.GetOverlappedResult(p.h, p.rov, &n, true)
	}
	if err != nil {
		return 0, err
	}
	if n == 0 {
		return 0, io.EOF
	}
	return copy(b, p.rbuf[:n]), nil
}

func (p *winPort) Write(b []byte) (int, error) {
	p.wmu.Lock()
	defer p.wmu.Unlock()
	p.wbuf = append(p.wbuf[:0], b...)
	windows.ResetEvent(p.wov.HEvent)
	var n uint32
	err := windows.WriteFile(p.h, p.wbuf, &n, p.wov)
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		err = windows.GetOverlappedResult(p.h, p.wov, &n, true)
	}
	return int(n), err
}

func (p *winPort) Cancel() { windows.CancelIoEx(p.h, nil) }

func (p *winPort) Close() error {
	p.closeOnce.Do(func() {
		windows.CancelIoEx(p.h, nil)
		windows.CloseHandle(p.h)
		windows.CloseHandle(p.rov.HEvent)
		windows.CloseHandle(p.wov.HEvent)
	})
	return nil
}
