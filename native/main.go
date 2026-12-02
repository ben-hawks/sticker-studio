// Sticker Studio desktop helper.
//
// Serves the bundled Sticker Studio web app on http://127.0.0.1:47816 and opens it in an app-style
// Chrome / Edge window. It also exposes a direct connection to the cutter through the operating
// system's own printer driver (Windows USBPRINT, Linux usblp), so no driver changes are needed.
//
//	/api/info     GET  app + platform info
//	/api/devices  GET  connected Silhouette cutters
//	/api/port     WS   binary byte stream to one cutter (?id=...)
//	/api/alive    WS   held open by the UI; the helper quits a while after the last window closes
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const port = 47816

var version = "dev"

//go:embed all:web
var webFS embed.FS

var (
	fakeDevice = flag.Bool("fake-device", false, "expose a simulated cutter (for testing)")
	fakeFeeder = flag.Bool("fake-feeder", false, "expose a simulated cutter behind an Auto Sheet Feeder (for testing)")
	noBrowser  = flag.Bool("no-browser", false, "don't open a browser window; keep running until killed")
	addrFlag   = flag.String("addr", fmt.Sprintf("127.0.0.1:%d", port), "listen address (loopback only)")
)

func main() {
	if handled := platformCommand(os.Args[1:]); handled {
		return
	}
	flag.Parse()
	setupLog()
	log.Printf("Sticker Studio %s (%s/%s)", version, runtime.GOOS, runtime.GOARCH)

	host, _, _ := net.SplitHostPort(*addrFlag)
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		fatal("refusing to listen on a non-loopback address: " + *addrFlag)
	}
	url := "http://" + *addrFlag + "/"

	ln, err := net.Listen("tcp", *addrFlag)
	if err != nil {
		if alreadyRunning(url) {
			log.Printf("already running; opening a window")
			if !*noBrowser {
				openApp(url)
			}
			return
		}
		fatal(fmt.Sprintf("Sticker Studio couldn't start: port %d is in use by another program.\n\n%v", port, err))
	}

	site, _ := fs.Sub(webFS, "web")
	mux := http.NewServeMux()
	mux.Handle("/", noCache(http.FileServer(http.FS(site))))
	mux.HandleFunc("/api/info", handleInfo)
	mux.HandleFunc("/api/devices", handleDevices)
	mux.HandleFunc("/api/port", handlePort)
	mux.HandleFunc("/api/alive", handleAlive)

	srv := &http.Server{Handler: guard(mux), ReadHeaderTimeout: 10 * time.Second}
	if !*noBrowser {
		go idleExit()
		go openApp(url)
	}
	log.Printf("serving %s", url)
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal(err.Error())
	}
}

// guard rejects requests whose Host isn't our loopback address (DNS-rebinding protection).
// WebSockets are additionally same-origin checked by the websocket library.
func guard(h http.Handler) http.Handler {
	_, p, _ := net.SplitHostPort(*addrFlag)
	ok := map[string]bool{"127.0.0.1:" + p: true, "localhost:" + p: true, "[::1]:" + p: true}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok[strings.ToLower(r.Host)] {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		h.ServeHTTP(w, r)
	})
}

func noCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func handleInfo(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{
		"app": "sticker-studio", "version": version, "platform": runtime.GOOS,
		"direct": directSupported || *fakeDevice || *fakeFeeder, "driver": driverName,
	})
}

func listAll() ([]DeviceInfo, error) {
	devs, err := listDevices()
	if *fakeDevice {
		devs = append(devs, DeviceInfo{ID: "fake:portrait4", Name: "Simulated Portrait 4", VID: 0x0b4d, PID: 0x113f})
	}
	if *fakeFeeder {
		devs = append(devs, DeviceInfo{ID: "fake:feeder", Name: "Simulated Auto Sheet Feeder", VID: 0x0b4d, PID: 0x113b})
	}
	return devs, err
}

func handleDevices(w http.ResponseWriter, r *http.Request) {
	devs, err := listAll()
	resp := map[string]any{"devices": devs}
	if err != nil {
		resp["error"] = err.Error()
	}
	if devs == nil {
		resp["devices"] = []DeviceInfo{}
	}
	writeJSON(w, resp)
}

// one open cutter at a time
var portMu sync.Mutex

func handlePort(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	devs, _ := listAll()
	var dev *DeviceInfo
	for i := range devs {
		if devs[i].ID == id {
			dev = &devs[i]
		}
	}
	if dev == nil {
		http.Error(w, "device not found", http.StatusNotFound)
		return
	}
	if !portMu.TryLock() {
		http.Error(w, "the cutter is already open in another window", http.StatusConflict)
		return
	}
	defer portMu.Unlock()

	var p Port
	var err error
	if strings.HasPrefix(id, "fake:") {
		p = newFakePort(dev.Name)
	} else {
		p, err = openDevice(id)
	}
	if err != nil {
		log.Printf("open %s: %v", dev.Name, err)
		http.Error(w, "couldn't open the cutter: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	conn, err := websocket.Accept(w, r, nil) // same-origin only
	if err != nil {
		p.Close()
		return
	}
	conn.SetReadLimit(1 << 20)
	log.Printf("opened %s", dev.Name)
	ctx, cancel := context.WithCancel(r.Context())

	// device -> browser
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		buf := make([]byte, 512)
		for ctx.Err() == nil {
			n, err := p.Read(buf)
			if n > 0 {
				if werr := conn.Write(ctx, websocket.MessageBinary, buf[:n]); werr != nil {
					break
				}
			}
			if err != nil {
				if errors.Is(err, io.EOF) { // no data waiting
					time.Sleep(10 * time.Millisecond)
					continue
				}
				if ctx.Err() == nil {
					log.Printf("read: %v", err)
					conn.Close(websocket.StatusInternalError, "cutter disconnected")
				}
				break
			}
		}
		cancel()
	}()

	// browser -> device
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if err := writeAll(p, data); err != nil {
			log.Printf("write: %v", err)
			conn.Close(websocket.StatusInternalError, "write failed: "+err.Error())
			break
		}
	}
	cancel()
	p.Cancel()
	<-readerDone
	p.Close()
	conn.CloseNow()
	log.Printf("closed %s", dev.Name)
}

func writeAll(p Port, b []byte) error {
	for len(b) > 0 {
		n, err := p.Write(b)
		if err != nil {
			return err
		}
		if n == 0 {
			return errors.New("short write")
		}
		b = b[n:]
	}
	return nil
}

// ---- lifetime: quit shortly after the last app window closes -------------------------------
var (
	alive     atomic.Int32
	everAlive atomic.Bool
)

func handleAlive(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	alive.Add(1)
	everAlive.Store(true)
	defer alive.Add(-1)
	ctx := conn.CloseRead(r.Context())
	<-ctx.Done()
}

func idleExit() {
	start := time.Now()
	var idleSince time.Time
	for range time.Tick(2 * time.Second) {
		if alive.Load() > 0 {
			idleSince = time.Time{}
			continue
		}
		if !everAlive.Load() {
			if time.Since(start) > 3*time.Minute {
				log.Printf("no window ever connected; exiting")
				os.Exit(0)
			}
			continue
		}
		if idleSince.IsZero() {
			idleSince = time.Now()
		} else if time.Since(idleSince) > 20*time.Second && portIdle() {
			log.Printf("all windows closed; exiting")
			os.Exit(0)
		}
	}
}

func portIdle() bool {
	if portMu.TryLock() {
		portMu.Unlock()
		return true
	}
	return false
}

func alreadyRunning(url string) bool {
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Get(url + "api/info")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var v map[string]any
	return json.NewDecoder(resp.Body).Decode(&v) == nil && v["app"] == "sticker-studio"
}

func setupLog() {
	dir := dataDir()
	if dir == "" {
		return
	}
	_ = os.MkdirAll(dir, 0o755)
	f, err := os.OpenFile(filepath.Join(dir, "sticker-studio.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err == nil {
		log.SetOutput(io.MultiWriter(f, os.Stderr))
	}
}

func dataDir() string {
	if d, err := os.UserCacheDir(); err == nil {
		return filepath.Join(d, "StickerStudio")
	}
	return ""
}

func fatal(msg string) {
	log.Print(msg)
	showError(msg)
	os.Exit(1)
}
