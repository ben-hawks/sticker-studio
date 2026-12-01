//go:build darwin

package main

import "errors"

// macOS doesn't bind a driver to the cutter, so the browser's WebUSB connects directly.
// The helper just hosts the app; there is no native transport.
const directSupported = false
const driverName = ""

func listDevices() ([]DeviceInfo, error) { return nil, nil }
func openDevice(string) (Port, error)    { return nil, errors.New("not supported on macOS; use Connect USB") }
