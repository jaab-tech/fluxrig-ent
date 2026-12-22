// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1
//
// This file is part of fluxrig Enterprise Gears.
// Licensed under the Business Source License 1.1 (BSL-1.1).
// See https://mariadb.com/bsl11/ for the full license text.
//
// Additional Use Grant: none. Production use requires a commercial licence.
// Change Date: Four years after release.
// Change License: Apache-2.0.

// studio-load opens many browsers on one Mixer and measures what the Mixer
// gives them. Each browser signs in, asks for the Racks and the entity counts
// every poll interval, as the canvas does, and some of them hold the event
// stream of the traffic view or of the log tail. The number of browsers rises
// in steps. After each step the tool prints the latency of the polls, the
// refusals, the streams, and the CPU and memory of the Mixer when its process
// ID is given.
//
// The browsers sign in with the API token, so their sessions write. A write
// session that watches traffic opens and renews the taps, which a read session
// does not: the load is at least that of the same number of readers.
//
//	FLUXRIG_API_TOKEN=... go run ./test/load/studio -url http://127.0.0.1:8090 \
//	  -steps 10,25,50,100 -hold 1m -traffic rack-1:decode-request.out,decode-reply.out \
//	  -traffic-share 0.5 -logs-share 0.2 -pid $(pgrep -f fluxrig-mixer-ent)
package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type options struct {
	base         string
	token        string
	steps        []int
	hold         time.Duration
	poll         time.Duration
	timeout      time.Duration
	rack         string
	ports        []string
	trafficShare float64
	logsShare    float64
	pid          int
}

func main() {
	opts, err := parse(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, "studio-load:", err)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, opts, os.Stdout); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, "studio-load:", err)
		os.Exit(1)
	}
}

func parse(args []string) (options, error) {
	fs := flag.NewFlagSet("studio-load", flag.ContinueOnError)
	o := options{}
	var steps, traffic string
	fs.StringVar(&o.base, "url", "http://127.0.0.1:8090", "address of the Mixer API")
	fs.StringVar(&steps, "steps", "10,25,50,100", "browsers open at each step, rising")
	fs.DurationVar(&o.hold, "hold", time.Minute, "how long each step lasts")
	fs.DurationVar(&o.poll, "poll", 5*time.Second, "poll interval of a browser (the canvas polls every 5s)")
	fs.DurationVar(&o.timeout, "timeout", 10*time.Second, "bound of one poll")
	fs.StringVar(&traffic, "traffic", "", "rack:gear.port,gear.port that a browser follows in the traffic view")
	fs.Float64Var(&o.trafficShare, "traffic-share", 0, "share of the browsers that hold the traffic stream (0 to 1)")
	fs.Float64Var(&o.logsShare, "logs-share", 0, "share of the browsers that hold the log tail (0 to 1)")
	fs.IntVar(&o.pid, "pid", 0, "process ID of the Mixer, to read its CPU and memory (Linux)")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	o.token = os.Getenv("FLUXRIG_API_TOKEN")
	if o.token == "" {
		return o, errors.New("set FLUXRIG_API_TOKEN: the token is not taken as a flag, so it stays out of the shell history")
	}
	o.base = strings.TrimSuffix(o.base, "/")
	prev := 0
	for _, s := range strings.Split(steps, ",") {
		n, err := strconv.Atoi(strings.TrimSpace(s))
		if err != nil || n <= prev {
			return o, fmt.Errorf("steps must be rising numbers of browsers, such as 10,25,50: %q", steps)
		}
		o.steps = append(o.steps, n)
		prev = n
	}
	if traffic != "" {
		rack, ports, ok := strings.Cut(traffic, ":")
		if !ok || rack == "" || ports == "" {
			return o, fmt.Errorf("traffic is rack:gear.port,gear.port: %q", traffic)
		}
		o.rack, o.ports = rack, strings.Split(ports, ",")
		for _, p := range o.ports {
			if g, port, ok := strings.Cut(p, "."); !ok || g == "" || port == "" {
				return o, fmt.Errorf("traffic names each port as gear.port: %q", p)
			}
		}
	}
	if o.trafficShare > 0 && o.rack == "" {
		return o, errors.New("traffic-share needs -traffic")
	}
	if o.trafficShare < 0 || o.logsShare < 0 || o.trafficShare+o.logsShare > 1 {
		return o, errors.New("the shares are between 0 and 1, and together at most 1: a browser holds one stream at most")
	}
	return o, nil
}

// stats collects what the browsers saw during one step.
type stats struct {
	mu        sync.Mutex
	latencies []time.Duration
	statuses  map[string]int

	streamsFailed atomic.Int64
	events        atomic.Int64
}

// streamsOpen counts the streams open now, over every step.
var streamsOpen atomic.Int64

func newStats() *stats { return &stats{statuses: map[string]int{}} }

func (s *stats) poll(d time.Duration, status string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if status == "200" {
		s.latencies = append(s.latencies, d)
	}
	s.statuses[status]++
}

// current is the stats of the step in progress. The browsers of every step
// write into it.
type current struct{ p atomic.Pointer[stats] }

func (c *current) get() *stats { return c.p.Load() }

func run(ctx context.Context, o options, out io.Writer) error {
	var cur current
	cur.p.Store(newStats())
	var browsers []*browser
	defer func() {
		for _, c := range browsers {
			c.close()
		}
	}()
	fmt.Fprintf(out, rowFormat, "browsers", "polls ok", "p50", "p95", "max", "streams open", "stream fails", "events/s", "cpu % core", "rss MiB", "refused")
	for _, n := range o.steps {
		for len(browsers) < n {
			c, err := openBrowser(ctx, o, &cur, len(browsers))
			if err != nil {
				return fmt.Errorf("browser %d: %w", len(browsers)+1, err)
			}
			browsers = append(browsers, c)
		}
		st := newStats()
		cur.p.Store(st)
		cpu0, _ := readCPU(o.pid)
		start := time.Now()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(o.hold):
		}
		elapsed := time.Since(start)
		cpu1, _ := readCPU(o.pid)
		printStep(out, n, st, elapsed, o.pid, cpu1-cpu0)
	}
	return nil
}

func printStep(tw io.Writer, n int, st *stats, elapsed time.Duration, pid int, cpuTicks float64) {
	st.mu.Lock()
	lat := append([]time.Duration(nil), st.latencies...)
	refused := 0
	var codes []string
	for code, c := range st.statuses {
		if code != "200" {
			refused += c
			codes = append(codes, fmt.Sprintf("%s:%d", code, c))
		}
	}
	st.mu.Unlock()
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	sort.Strings(codes)
	q := func(p float64) string {
		if len(lat) == 0 {
			return "-"
		}
		return lat[int(p*float64(len(lat)-1))].Round(time.Millisecond).String()
	}
	ref := strconv.Itoa(refused)
	if len(codes) > 0 {
		ref += " (" + strings.Join(codes, " ") + ")"
	}
	cpu, rss := "-", "-"
	if pid > 0 {
		cpu = fmt.Sprintf("%.0f", 100*cpuTicks/clockTicks/elapsed.Seconds())
		if kb, err := readRSS(pid); err == nil {
			rss = strconv.Itoa(kb / 1024)
		}
	}
	fmt.Fprintf(tw, rowFormat, strconv.Itoa(n), strconv.Itoa(len(lat)), q(0.5), q(0.95), q(1),
		strconv.FormatInt(streamsOpen.Load(), 10), strconv.FormatInt(st.streamsFailed.Load(), 10),
		fmt.Sprintf("%.0f", float64(st.events.Load())/elapsed.Seconds()), cpu, rss, ref)
}

// rowFormat lays out one line of the report. The refusals come last: they
// name each status and may be long.
const rowFormat = "%8s %9s %7s %7s %7s %12s %12s %9s %10s %8s  %s\n"

// httpJar sends a cookie back over the scheme it came by. A Mixer with
// api.session_cookie_secure = "always" marks its session cookie Secure, as
// one behind a TLS edge does, and the standard jar keeps a Secure cookie off
// http to any address but a loopback. The tool talks to such a Mixer over
// http, by its name in a container network, so every request after the
// sign-in would go without its session. The cookie came over this same
// connection, so sending it back over it shows it to no one new.
type httpJar struct{ http.CookieJar }

func (j httpJar) SetCookies(u *url.URL, cookies []*http.Cookie) {
	if u.Scheme == "http" {
		plain := make([]*http.Cookie, len(cookies))
		for i, c := range cookies {
			cc := *c
			cc.Secure = false
			plain[i] = &cc
		}
		cookies = plain
	}
	j.CookieJar.SetCookies(u, cookies)
}

// browser is one browser: a session, the polls of the canvas, and maybe a
// stream.
type browser struct {
	o      options
	client *http.Client
	cancel context.CancelFunc
	done   sync.WaitGroup
}

func openBrowser(parent context.Context, o options, cur *current, i int) (*browser, error) {
	jar, _ := cookiejar.New(nil)
	ctx, cancel := context.WithCancel(parent)
	c := &browser{o: o, client: &http.Client{Jar: httpJar{jar}}, cancel: cancel}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, o.base+"/api/v1/session", bytes.NewReader(jsonToken(o.token)))
	if err != nil {
		cancel()
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		cancel()
		return nil, err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		cancel()
		return nil, fmt.Errorf("sign-in answered %s", resp.Status)
	}
	// A browser starts at a random point of the interval, as browsers opened
	// at different times do.
	offset := time.Duration(rand.Int64N(int64(o.poll)))
	c.done.Add(1)
	go c.polls(ctx, cur, offset)
	// The shares hold from the first browsers on, so each step keeps them.
	switch f := spread(i); {
	case f < o.trafficShare:
		q := url.Values{"rack": {o.rack}, "port": o.ports}
		c.done.Add(1)
		go c.stream(ctx, cur, "/studio/api/traffic/live?"+q.Encode())
	case f < o.trafficShare+o.logsShare:
		c.done.Add(1)
		go c.stream(ctx, cur, "/studio/api/logs/live")
	}
	return c, nil
}

// spread places browser i in [0, 1) so that the first n browsers cover the
// interval evenly for every n: a share s of them falls below s.
func spread(i int) float64 {
	const golden = 0.6180339887498949
	x := float64(i+1) * golden
	return x - float64(int(x))
}

func jsonToken(token string) []byte {
	return []byte(`{"token":` + strconv.Quote(token) + `}`)
}

func (c *browser) polls(ctx context.Context, cur *current, offset time.Duration) {
	defer c.done.Done()
	select {
	case <-ctx.Done():
		return
	case <-time.After(offset):
	}
	tick := time.NewTicker(c.o.poll)
	defer tick.Stop()
	for {
		for _, path := range []string{"/api/v1/racks", "/api/v1/entities/stats"} {
			c.get(ctx, cur, path)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (c *browser) get(ctx context.Context, cur *current, path string) {
	ctx, cancel := context.WithTimeout(ctx, c.o.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.o.base+path, nil)
	if err != nil {
		return
	}
	start := time.Now()
	resp, err := c.client.Do(req)
	if err != nil {
		if ctx.Err() != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
			cur.get().poll(0, "timeout")
		} else if !errors.Is(err, context.Canceled) {
			cur.get().poll(0, "error")
		}
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	cur.get().poll(time.Since(start), strconv.Itoa(resp.StatusCode))
}

// stream holds an event stream and counts its events. It connects again when
// the stream breaks, as a browser does.
func (c *browser) stream(ctx context.Context, cur *current, path string) {
	defer c.done.Done()
	for ctx.Err() == nil {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.o.base+path, nil)
		if err != nil {
			return
		}
		req.Header.Set("Accept", "text/event-stream")
		resp, err := c.client.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			if ctx.Err() != nil {
				return
			}
			cur.get().streamsFailed.Add(1)
			if resp != nil {
				_ = resp.Body.Close()
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(c.o.poll):
			}
			continue
		}
		streamsOpen.Add(1)
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			if strings.HasPrefix(sc.Text(), "event: ") {
				cur.get().events.Add(1)
			}
		}
		_ = resp.Body.Close()
		streamsOpen.Add(-1)
	}
}

// close ends Studio's session and stops it.
func (c *browser) close() {
	ctx, cancel := context.WithTimeout(context.Background(), c.o.timeout)
	defer cancel()
	if req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.o.base+"/api/v1/session", nil); err == nil {
		req.Header.Set("X-Fluxrig-Browser", "1")
		if resp, err := c.client.Do(req); err == nil {
			_ = resp.Body.Close()
		}
	}
	c.cancel()
	c.done.Wait()
}

// clockTicks is the kernel's USER_HZ, the unit of the CPU times in /proc.
// Linux fixes it at 100 for user space.
const clockTicks = 100.0

// readCPU gives the user and system CPU ticks of pid.
func readCPU(pid int) (float64, error) {
	if pid <= 0 {
		return 0, nil
	}
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return 0, err
	}
	// The command name is in parentheses and may hold spaces: the fields
	// count from after it. utime and stime are fields 14 and 15.
	s := string(b)
	f := strings.Fields(s[strings.LastIndexByte(s, ')')+1:])
	if len(f) < 13 {
		return 0, errors.New("unexpected /proc stat")
	}
	u, _ := strconv.ParseFloat(f[11], 64)
	k, _ := strconv.ParseFloat(f[12], 64)
	return u + k, nil
}

// readRSS gives the resident memory of pid in KiB.
func readRSS(pid int) (int, error) {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "VmRSS:") {
			f := strings.Fields(line)
			if len(f) >= 2 {
				return strconv.Atoi(f[1])
			}
		}
	}
	return 0, errors.New("no VmRSS")
}
