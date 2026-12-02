package main

import (
	"bytes"
	"errors"
	"io"
	"strings"
	"sync"
	"time"
)

// fakePort simulates a Portrait 4 closely enough to run a full job (used with --fake-device).
type fakePort struct {
	name   string
	mu     sync.Mutex
	out    bytes.Buffer
	in     []byte
	busy   time.Time
	closed bool
}

func newFakePort(name string) *fakePort { return &fakePort{name: name} }

func (f *fakePort) reply(s string) { f.out.WriteString(s + "\x03") }

func (f *fakePort) Read(p []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return 0, errors.New("closed")
	}
	if f.out.Len() == 0 {
		return 0, io.EOF
	}
	return f.out.Read(p)
}

func (f *fakePort) Write(p []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return 0, errors.New("closed")
	}
	f.in = append(f.in, p...)
	for len(f.in) > 0 {
		if f.in[0] == 0x1b {
			if len(f.in) < 2 {
				break
			}
			switch f.in[1] {
			case 0x04:
				f.busy = time.Now().Add(1200 * time.Millisecond)
			case 0x05:
				if time.Now().Before(f.busy) {
					f.reply("1")
				} else {
					f.reply("0")
				}
			case 0x11:
				f.reply("PORTRAIT 4 V1.05")
			case 0x15:
				f.reply("2,0")
			case 0x16:
				f.reply("8")
			}
			f.in = f.in[2:]
			continue
		}
		i := bytes.IndexByte(f.in, 0x03)
		if i < 0 {
			break
		}
		cmd := string(f.in[:i])
		f.in = f.in[i+1:]
		switch {
		case cmd == "FG":
			f.reply("Portrait 4 V1.05    ")
		case strings.HasPrefix(cmd, "TB123"):
			f.reply("    0")
			f.busy = time.Now().Add(800 * time.Millisecond)
		case strings.HasPrefix(cmd, "AF"), strings.HasPrefix(cmd, "AH"):
			f.busy = time.Now().Add(1500 * time.Millisecond)
		case strings.HasPrefix(cmd, "D"):
			f.busy = time.Now().Add(5 * time.Millisecond)
		}
	}
	return len(p), nil
}

func (f *fakePort) Cancel() {}
func (f *fakePort) Close() error {
	f.mu.Lock()
	f.closed = true
	f.mu.Unlock()
	return nil
}
