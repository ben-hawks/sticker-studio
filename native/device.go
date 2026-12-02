package main

// DeviceInfo describes one connected cutter.
type DeviceInfo struct {
	ID   string `json:"id"`   // opaque handle (device path)
	Name string `json:"name"` // human readable
	VID  uint16 `json:"vid"`
	PID  uint16 `json:"pid"`
}

// Port is an open cutter. Read returns io.EOF when no data is waiting (caller polls).
// Cancel aborts a blocked Read/Write so Close can follow safely.
type Port interface {
	Read(p []byte) (int, error)
	Write(p []byte) (int, error)
	Cancel()
	Close() error
}

var cutterVendors = map[uint16]bool{0x0b4d: true, 0x3844: true}

var modelNames = map[[2]uint16]string{
	{0x0b4d, 0x113f}: "Portrait 4", {0x0b4d, 0x113a}: "Portrait 3", {0x0b4d, 0x1132}: "Portrait 2",
	{0x0b4d, 0x1140}: "Cameo 5", {0x0b4d, 0x1141}: "Cameo 5 Plus", {0x0b4d, 0x1146}: "Cameo Pro Mk II",
	{0x0b4d, 0x1137}: "Cameo 4", {0x0b4d, 0x1138}: "Cameo 4 Plus", {0x0b4d, 0x1139}: "Cameo 4 Pro",
	{0x0b4d, 0x112f}: "Cameo 3", {0x3844, 0x0001}: "Cameo 5 Alpha", {0x3844, 0x0002}: "Cameo 5 Alpha Plus",
	{0x0b4d, 0x113b}: "Auto Sheet Feeder (Letter/A4)", {0x0b4d, 0x113c}: "Auto Sheet Feeder (A3 Plus)",
}

func modelName(vid, pid uint16) string {
	if n, ok := modelNames[[2]uint16{vid, pid}]; ok {
		return n
	}
	return "Silhouette cutter"
}
